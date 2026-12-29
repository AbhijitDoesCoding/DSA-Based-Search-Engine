/**
 * scrapeCodeforces.js (V3)
 *
 * Improvements over V2:
 *   - Removes hardcoded contestId > 1900 cap
 *   - Saves rating, difficulty, tags, and solvedCount directly from CF API
 *   - Supports --max-new=<n> so scheduled GitHub Actions finish cleanly
 *   - Uses shared clean text helpers
 */

import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import https from "https";
import { normalizeTags, ratingToDifficulty } from "./utils/textClean.js";

const delay = (ms) => new Promise((res) => setTimeout(res, ms));
const agent = new https.Agent({ keepAlive: true });

function getArgInt(flag, fallback) {
  const arg = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (!arg) return fallback;
  const val = parseInt(arg.split("=")[1], 10);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

const MAX_NEW = getArgInt("--max-new", Infinity);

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

  return output
    .replace(/\$\$\$/g, "")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function scrape() {
  console.log(`📡 Fetching Codeforces API metadata (max-new: ${MAX_NEW === Infinity ? "all" : MAX_NEW})...`);

  const apiRes = await fetch("https://codeforces.com/api/problemset.problems", {
    signal: AbortSignal.timeout(15000),
  });
  const apiData = await apiRes.json();
  if (apiData.status !== "OK") throw new Error("CF API returned non-OK status");

  const statsMap = new Map();
  for (const s of apiData.result.problemStatistics || []) {
    if (s.contestId && s.index) {
      statsMap.set(`${s.contestId}${String(s.index).toUpperCase()}`, s.solvedCount);
    }
  }

  // Sort newest first so CI picks up the latest contests immediately
  const problemsMeta = (apiData.result.problems || [])
    .filter((p) => p.contestId && p.index)
    .sort((a, b) => b.contestId - a.contestId);

  const folder = path.join(process.cwd(), "problem-set");
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, "codeforces-problems.json");

  let existing = [];
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    console.log(`🔁 Loaded ${existing.length} existing Codeforces problems`);
  }

  const scraped = new Set(existing.map((p) => p.url));
  const output = [...existing];
  let added = 0;
  let consecutiveFails = 0;
  const MAX_CONSECUTIVE_FAILS = 8;

  for (const problem of problemsMeta) {
    if (added >= MAX_NEW) break;
    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      console.log(`⚠️ Stopping early after ${consecutiveFails} consecutive failures (likely IP block/403).`);
      break;
    }

    const url = `https://codeforces.com/problemset/problem/${problem.contestId}/${problem.index}?locale=en`;
    if (scraped.has(url)) continue;

    try {
      const res = await fetch(url, {
        agent,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(10000),
      });

      if (!res.ok) {
        consecutiveFails++;
        console.log(`❌ Skip (${res.status}) [${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}]: ${url}`);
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

      consecutiveFails = 0;
      const description = formatCFStatement(statement, $);
      const rating = typeof problem.rating === "number" ? problem.rating : null;
      const key = `${problem.contestId}${String(problem.index).toUpperCase()}`;

      output.push({
        title: problem.name,
        url,
        description,
        rating,
        difficulty: ratingToDifficulty(rating),
        tags: normalizeTags(problem.tags),
        solvedCount: statsMap.get(key) ?? null,
      });

      scraped.add(url);
      added++;
      console.log(`✅ [${added}] ${problem.name} (${rating ?? "unrated"})`);

      if (added % 15 === 0) {
        fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
        console.log("💾 Progress saved");
      }

      await delay(1400 + Math.random() * 800);
    } catch (err) {
      console.log(`❌ Error: ${url} — ${err.message}`);
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(`🎉 Codeforces done! Added ${added} new problems (total: ${output.length}).`);
}

scrape().catch((err) => {
  console.error("❌ Fatal error:", err.message);
  process.exit(1);
});
