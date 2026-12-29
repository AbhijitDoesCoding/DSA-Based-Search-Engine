/**
 * scrapeCodeforces.js
 *
 * Uses the official Codeforces API (`problemset.problems`) to discover all problems
 * with rating, difficulty, tags, and solvedCount.
 *
 * Statement strategy:
 *   - Attempts to fetch full English HTML statement unless blocked (403/Cloudflare).
 *   - With `--api-only` (or automatically after 5 consecutive 403s), indexes new
 *     English problems cleanly from API metadata (title, rating, tags, solvedCount)
 *     so Cinder Search stays current even when Cloudflare blocks cloud/CI IPs.
 */

import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import {
  delay,
  getArgInt,
  normalizeTags,
  ratingToDifficulty,
  safeHttpUrl,
  isEnglishProblem,
  cleanTitle,
} from "./utils/textClean.js";

const API_ONLY = process.argv.includes("--api-only");
const MAX_NEW = getArgInt("--max-new", Infinity, 15000);
const MAX_HTML_FAILS = 5;

function formatCFStatement(statement, $) {
  statement.find("script, style").remove();
  let output = "";

  statement.find("h1, h2, h3, p, li, pre").each((_, el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "p") output += $(el).text().trim() + "\n\n";
    else if (tag === "li") output += "- " + $(el).text().trim() + "\n";
    else if (tag === "pre") output += "```\n" + $(el).text().trim() + "\n```\n\n";
    else output += "\n" + $(el).text().trim().toUpperCase() + "\n\n";
  });

  return output.replace(/\$\$\$/g, "").replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function buildApiSummary(problem, rating, tags, solvedCount) {
  const parts = [`Codeforces ${problem.contestId}${problem.index}`];
  if (rating != null) parts.push(`rating ${rating}`);
  if (tags.length > 0) parts.push(`topics: ${tags.join(", ")}`);
  if (solvedCount != null) parts.push(`${solvedCount.toLocaleString()} solves`);
  return parts.join(" · ");
}

async function scrape() {
  console.log(`Fetching Codeforces API metadata (mode: ${API_ONLY ? "api-only" : "html+api-fallback"}, max-new: ${MAX_NEW === Infinity ? "all" : MAX_NEW})...`);

  const apiRes = await fetch("https://codeforces.com/api/problemset.problems", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  const apiData = await apiRes.json();
  if (apiData.status !== "OK") throw new Error("CF API returned non-OK status");

  const statsMap = new Map();
  for (const s of apiData.result.problemStatistics || []) {
    if (/^\d+$/.test(String(s.contestId)) && /^[A-Za-z0-9]+$/.test(String(s.index))) {
      statsMap.set(`${s.contestId}${String(s.index).toUpperCase()}`, s.solvedCount);
    }
  }

  const problemsMeta = (apiData.result.problems || [])
    .filter((p) => /^\d+$/.test(String(p.contestId)) && /^[A-Za-z0-9]+$/.test(String(p.index)))
    .sort((a, b) => b.contestId - a.contestId);

  const folder = path.join(process.cwd(), "problem-set");
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, "codeforces-problems.json");

  let existing = [];
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    console.log(`Loaded ${existing.length} existing Codeforces problems`);
  }

  const scraped = new Set(existing.map((p) => p.url));
  const output = [...existing];
  let addedHtml = 0;
  let addedApi = 0;
  let htmlBlocked = API_ONLY;
  let consecutiveHtmlFails = 0;

  for (const problem of problemsMeta) {
    if (addedHtml + addedApi >= MAX_NEW) break;

    const url = safeHttpUrl(
      `https://codeforces.com/problemset/problem/${problem.contestId}/${problem.index}?locale=en`
    );
    if (!url || scraped.has(url)) continue;

    const title = cleanTitle(problem.name);
    if (!isEnglishProblem(title, "")) continue;

    const rating = typeof problem.rating === "number" ? problem.rating : null;
    const tags = normalizeTags(problem.tags);
    const key = `${problem.contestId}${String(problem.index).toUpperCase()}`;
    const solvedCount = statsMap.get(key) ?? null;

    // Skip completely untagged & unrated entries when using API-only metadata
    if (htmlBlocked && rating == null && tags.length === 0) continue;

    let description = null;

    if (!htmlBlocked) {
      try {
        const res = await fetch(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
            "Accept-Language": "en-US,en;q=0.9",
          },
          signal: AbortSignal.timeout(10000),
        });

        if (res.ok) {
          const html = await res.text();
          const $ = cheerio.load(html);
          const statement = $(".problem-statement");
          if (statement.length) {
            const parsed = formatCFStatement(statement, $);
            if (!isEnglishProblem(title, parsed)) continue;
            description = parsed;
            consecutiveHtmlFails = 0;
          }
        } else {
          consecutiveHtmlFails++;
          if (consecutiveHtmlFails >= MAX_HTML_FAILS) {
            console.log(`CF HTML blocked (${res.status} x${consecutiveHtmlFails}) — switching to API metadata mode.`);
            htmlBlocked = true;
          }
        }
      } catch {
        consecutiveHtmlFails++;
        if (consecutiveHtmlFails >= MAX_HTML_FAILS) {
          console.log(`CF HTML unreachable x${consecutiveHtmlFails} — switching to API metadata mode.`);
          htmlBlocked = true;
        }
      }
    }

    if (description != null) {
      output.push({
        title,
        url,
        description,
        rating,
        difficulty: ratingToDifficulty(rating),
        tags,
        solvedCount,
      });
      addedHtml++;
      if (addedHtml % 15 === 0) fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
      await delay(1200 + Math.random() * 600);
    } else if (htmlBlocked && (rating != null || tags.length > 0)) {
      output.push({
        title,
        url,
        description: buildApiSummary(problem, rating, tags, solvedCount),
        rating,
        difficulty: ratingToDifficulty(rating),
        tags,
        solvedCount,
        apiOnly: true,
      });
      addedApi++;
    }

    scraped.add(url);
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(
    `Codeforces done! Added ${addedHtml} HTML + ${addedApi} API-only problems (total: ${output.length}).`
  );
}

scrape().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
