/**
 * scrapeAtcoder.js (V3)
 *
 * Uses Kenkoooo's public JSON APIs instead of scraping only page 1 of
 * /contests/archive — discovers thousands of ABC/ARC/AGC tasks with ratings!
 * Supports --max-new=<n> for fast incremental GitHub Actions runs.
 */

import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { atcoderDifficultyToRating, ratingToDifficulty } from "./utils/textClean.js";

const delay = (ms) => new Promise((res) => setTimeout(res, ms));

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; DSASearchEngine/3.0)",
  "Accept-Language": "en-US,en;q=0.9",
};

function getArgInt(flag, fallback) {
  const arg = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (!arg) return fallback;
  const val = parseInt(arg.split("=")[1], 10);
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

const MAX_NEW = getArgInt("--max-new", Infinity);

function formatStatement($) {
  const statement = $("#task-statement .lang-en");
  if (!statement.length) return null;
  statement.find("script, style").remove();

  let output = "";
  statement.find("h1, h2, h3, p, li, pre").each((_, el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "p") output += $(el).text().trim() + "\n\n";
    else if (tag === "li") output += "- " + $(el).text().trim() + "\n";
    else if (tag === "pre") output += "```\n" + $(el).text().trim() + "\n```\n\n";
    else output += "\n" + $(el).text().trim().toUpperCase() + "\n\n";
  });

  return output.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function scrapeAtCoder() {
  console.log(`📡 Fetching AtCoder problem list via Kenkoooo API (max-new: ${MAX_NEW === Infinity ? "all" : MAX_NEW})...`);

  const [probsRes, modelsRes] = await Promise.all([
    fetch("https://kenkoooo.com/atcoder/resources/problems.json", {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    }),
    fetch("https://kenkoooo.com/atcoder/resources/problem-models.json", {
      headers: HEADERS,
      signal: AbortSignal.timeout(15000),
    }),
  ]);

  const allProbs = await probsRes.json();
  const models = modelsRes.ok ? await modelsRes.json() : {};

  // Focus on ABC/ARC/AGC contests (high-quality English statements), newest first
  const candidates = allProbs
    .filter((p) => /^(abc|arc|agc)\d+/.test(p.contest_id || ""))
    .sort((a, b) => (b.contest_id || "").localeCompare(a.contest_id || ""));

  console.log(`📚 Discovered ${candidates.length} ABC/ARC/AGC tasks`);

  const folder = path.join(process.cwd(), "problem-set");
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, "atcoder-problems.json");

  let existing = [];
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    console.log(`🔁 Loaded ${existing.length} existing AtCoder problems`);
  }

  const scraped = new Set(existing.map((p) => p.url));
  const output = [...existing];
  let added = 0;
  let consecutiveFails = 0;
  const MAX_CONSECUTIVE_FAILS = 8;

  for (const prob of candidates) {
    if (added >= MAX_NEW) break;
    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      console.log(`⚠️ Stopping early after ${consecutiveFails} consecutive failures.`);
      break;
    }

    const url = `https://atcoder.jp/contests/${prob.contest_id}/tasks/${prob.id}`;
    if (scraped.has(url)) continue;

    try {
      const res = await fetch(url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        consecutiveFails++;
        continue;
      }

      const html = await res.text();
      const $ = cheerio.load(html);
      const description = formatStatement($);
      if (!description) continue;

      consecutiveFails = 0;

      const rawDiff = models[prob.id]?.difficulty;
      const rating = typeof rawDiff === "number" ? atcoderDifficultyToRating(rawDiff) : null;

      output.push({
        title: prob.title || $("span.h2").first().text().trim(),
        url,
        description,
        rating,
        difficulty: ratingToDifficulty(rating),
        tags: [],
      });

      scraped.add(url);
      added++;
      console.log(`✅ [${added}] ${prob.title} (${rating ?? "unrated"})`);

      if (added % 10 === 0) {
        fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
        console.log("💾 Progress saved");
      }

      await delay(900);
    } catch {
      console.log(`❌ Failed: ${url}`);
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(`🎉 AtCoder done! Added ${added} new problems (total: ${output.length}).`);
}

scrapeAtCoder().catch((err) => {
  console.error("❌ Fatal error:", err.message);
  process.exit(1);
});
