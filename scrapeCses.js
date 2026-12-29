/**
 * scrapeCses.js
 * Uses native Node fetch (no node-fetch dependency), timeouts, and origin validation.
 */

import fs from "fs";
import path from "path";
import * as cheerio from "cheerio";
import { delay, getArgInt } from "./utils/textClean.js";

const BASE = "https://cses.fi";
const MAX_NEW = getArgInt("--max-new", Infinity, 500);
const MAX_CONSECUTIVE_FAILS = 8;

async function getProblemList() {
  console.log("Fetching CSES problem list...");
  const res = await fetch(`${BASE}/problemset/`, { signal: AbortSignal.timeout(15000) });
  const html = await res.text();
  const $ = cheerio.load(html);

  const problems = [];
  $(".task a").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    let parsed;
    try {
      parsed = new URL(href, BASE);
    } catch {
      return;
    }
    if (parsed.origin !== BASE || !/^\/problemset\/task\/\d+/.test(parsed.pathname)) return;
    problems.push({ title: $(el).text().trim(), url: parsed.href });
  });

  console.log(`Found ${problems.length} CSES problems`);
  return problems;
}

function formatStatement($) {
  const content = $(".content");
  content.find("script, style").remove();

  let output = "";
  content.find("h1, h2, h3, p, li, pre").each((_, el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === "p") output += $(el).text().trim() + "\n\n";
    else if (tag === "li") output += "- " + $(el).text().trim() + "\n";
    else if (tag === "pre") output += "```\n" + $(el).text().trim() + "\n```\n\n";
    else output += "\n" + $(el).text().trim().toUpperCase() + "\n\n";
  });

  return output.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function scrapeCSES() {
  const problems = await getProblemList();
  const folder = path.join(process.cwd(), "problem-set");
  if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, "cses-problems.json");

  let existing = [];
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    console.log(`Loaded ${existing.length} existing CSES problems`);
  }

  const scraped = new Set(existing.map((p) => p.url));
  const output = [...existing];
  let added = 0;
  let consecutiveFails = 0;

  for (const problem of problems) {
    if (added >= MAX_NEW || consecutiveFails >= MAX_CONSECUTIVE_FAILS) break;
    if (scraped.has(problem.url)) continue;

    try {
      const res = await fetch(problem.url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) {
        consecutiveFails++;
        continue;
      }
      const html = await res.text();
      const $ = cheerio.load(html);
      consecutiveFails = 0;

      output.push({
        title: problem.title,
        url: problem.url,
        description: formatStatement($),
      });

      scraped.add(problem.url);
      added++;
      console.log(`[${added}] ${problem.title}`);

      if (added % 10 === 0) {
        fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
      }
      await delay(1000);
    } catch (err) {
      consecutiveFails++;
      console.log(`Error [${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}]: ${problem.url} — ${err.message}`);
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(`CSES done! Added ${added} new problems (total: ${output.length}).`);
}

scrapeCSES().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
