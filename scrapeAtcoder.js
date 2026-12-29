/**
 * scrapeAtcoder.js
 * Uses Kenkoooo public JSON APIs for ABC/ARC/AGC tasks + difficulty ratings.
 * Supports --max-new=<n> and stops early on consecutive failures.
 */

import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { delay, getArgInt, atcoderDifficultyToRating, ratingToDifficulty, safeHttpUrl, isEnglishProblem, cleanTitle } from "./utils/textClean.js";

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; DSASearchEngine/3.0)",
  "Accept-Language": "en-US,en;q=0.9",
};

const MAX_NEW = getArgInt("--max-new", Infinity, 500);
const MAX_CONSECUTIVE_FAILS = 8;
const CONTEST_RE = /^(abc|arc|agc)\d+$/;
const TASK_ID_RE = /^[a-z0-9_]+$/;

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
  console.log(`Fetching AtCoder list via Kenkoooo API (max-new: ${MAX_NEW === Infinity ? "all" : MAX_NEW})...`);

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
  const models = modelsRes.ok ? await modelsRes.json() : Object.create(null);

  const candidates = allProbs
    .filter((p) => CONTEST_RE.test(p.contest_id || "") && TASK_ID_RE.test(p.id || ""))
    .sort((a, b) => (b.contest_id || "").localeCompare(a.contest_id || ""));

  console.log(`Discovered ${candidates.length} ABC/ARC/AGC tasks`);

  const folder = path.join(process.cwd(), "problem-set");
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, "atcoder-problems.json");

  let existing = [];
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    console.log(`Loaded ${existing.length} existing AtCoder problems`);
  }

  const scraped = new Set(existing.map((p) => p.url));
  const output = [...existing];
  let added = 0;
  let consecutiveFails = 0;

  for (const prob of candidates) {
    if (added >= MAX_NEW) break;
    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      console.log(`Stopping early after ${consecutiveFails} consecutive failures.`);
      break;
    }

    const url = safeHttpUrl(`https://atcoder.jp/contests/${prob.contest_id}/tasks/${prob.id}`);
    if (!url || scraped.has(url)) continue;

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
      const title = cleanTitle(prob.title || $("span.h2").first().text().trim());
      if (!description || !isEnglishProblem(title, description)) continue;

      consecutiveFails = 0;
      const rawDiff = Object.hasOwn(models, prob.id) ? models[prob.id]?.difficulty : null;
      const rating = typeof rawDiff === "number" ? atcoderDifficultyToRating(rawDiff) : null;

      output.push({
        title,
        url,
        description,
        rating,
        difficulty: ratingToDifficulty(rating),
        tags: [],
      });

      scraped.add(url);
      added++;
      console.log(`[${added}] ${prob.title} (${rating ?? "unrated"})`);

      if (added % 10 === 0) {
        fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
      }

      await delay(900);
    } catch (err) {
      consecutiveFails++;
      console.log(`Failed [${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}]: ${url} — ${err.message}`);
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(`AtCoder done! Added ${added} new problems (total: ${output.length}).`);
}

scrapeAtCoder().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
