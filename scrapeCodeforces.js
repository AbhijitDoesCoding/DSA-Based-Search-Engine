/**
 * scrapeCodeforces.js
 * Removes contestId cap, saves rating/tags/solvedCount, supports --max-new,
 * and stops early after consecutive failures (e.g. cloud IP 403s).
 */

import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { delay, getArgInt, normalizeTags, ratingToDifficulty, safeHttpUrl, isEnglishProblem, cleanTitle } from "./utils/textClean.js";

const MAX_NEW = getArgInt("--max-new", Infinity, 500);
const MAX_CONSECUTIVE_FAILS = 8;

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

async function scrape() {
  console.log(`Fetching Codeforces API metadata (max-new: ${MAX_NEW === Infinity ? "all" : MAX_NEW})...`);

  const apiRes = await fetch("https://codeforces.com/api/problemset.problems", {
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
  let added = 0;
  let consecutiveFails = 0;

  for (const problem of problemsMeta) {
    if (added >= MAX_NEW) break;
    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      console.log(`Stopping early after ${consecutiveFails} consecutive failures (likely IP block/403).`);
      break;
    }

    const url = safeHttpUrl(
      `https://codeforces.com/problemset/problem/${problem.contestId}/${problem.index}?locale=en`
    );
    if (!url || scraped.has(url)) continue;

    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!res.ok) {
        consecutiveFails++;
        console.log(`Skip (${res.status}) [${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}]: ${url}`);
        await delay(2000);
        continue;
      }

      const html = await res.text();
      const $ = cheerio.load(html);
      const statement = $(".problem-statement");
      if (!statement.length) {
        consecutiveFails++;
        continue;
      }

      const description = formatCFStatement(statement, $);
      const title = cleanTitle(problem.name);
      if (!isEnglishProblem(title, description)) {
        console.log(`Skip (non-English): ${url}`);
        await delay(800);
        continue;
      }

      consecutiveFails = 0;
      const rating = typeof problem.rating === "number" ? problem.rating : null;
      const key = `${problem.contestId}${String(problem.index).toUpperCase()}`;

      output.push({
        title,
        url,
        description,
        rating,
        difficulty: ratingToDifficulty(rating),
        tags: normalizeTags(problem.tags),
        solvedCount: statsMap.get(key) ?? null,
      });

      scraped.add(url);
      added++;
      console.log(`[${added}] ${problem.name} (${rating ?? "unrated"})`);

      if (added % 15 === 0) {
        fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
      }

      await delay(1400 + Math.random() * 800);
    } catch (err) {
      consecutiveFails++;
      console.log(`Error [${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}]: ${url} — ${err.message}`);
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(`Codeforces done! Added ${added} new problems (total: ${output.length}).`);
}

scrape().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
