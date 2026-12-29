/**
 * scrapeLeetcode.js
 *
 * Uses LeetCode's public GraphQL endpoint directly (zero Puppeteer/Chromium).
 * Fetches free problems only, saves difficulty/rating/tags/acRate/description,
 * supports --max-new=<n>, and stops early on consecutive failures.
 */

import fs from "fs";
import path from "path";
import {
  delay,
  getArgInt,
  isEnglishProblem,
  cleanTitle,
  normalizeTags,
  leetcodeDifficultyToRating,
  safeHttpUrl,
} from "./utils/textClean.js";

const MAX_NEW = getArgInt("--max-new", Infinity, 500);
const MAX_CONSECUTIVE_FAILS = 8;

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; CinderSearch/3.0)",
  "Content-Type": "application/json",
  "Referer": "https://leetcode.com/problemset/",
};

async function fetchProblemList(maxScan = 4500) {
  console.log("Fetching LeetCode problem list via GraphQL...");
  const items = [];
  const limit = 100;
  let skip = 0;
  let total = Infinity;

  const query = `
    query problemsetQuestionList($skip: Int, $limit: Int) {
      problemsetQuestionList: questionList(
        categorySlug: ""
        limit: $limit
        skip: $skip
        filters: {}
      ) {
        totalNum
        questions: data {
          title
          titleSlug
          difficulty
          acRate
          paidOnly: isPaidOnly
          topicTags { name }
        }
      }
    }
  `;

  while (skip < total && skip < maxScan) {
    const res = await fetch("https://leetcode.com/graphql", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ query, variables: { skip, limit } }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`LeetCode list HTTP ${res.status} at skip=${skip}`);

    const data = await res.json();
    const payload = data?.data?.problemsetQuestionList;
    if (!payload || !Array.isArray(payload.questions)) {
      throw new Error(`Unexpected LeetCode list payload at skip=${skip}`);
    }

    total = payload.totalNum || 0;
    if (payload.questions.length === 0) break;

    for (const q of payload.questions) {
      if (q.paidOnly || !/^[a-z0-9-]+$/.test(q.titleSlug || "")) continue;
      items.push(q);
    }

    skip += payload.questions.length;
    await delay(200);
  }

  console.log(`Found ${items.length} free LeetCode problems`);
  return items;
}

async function fetchQuestionContent(slug) {
  const query = `
    query getQuestion($titleSlug: String!) {
      question(titleSlug: $titleSlug) {
        content
      }
    }
  `;

  const res = await fetch("https://leetcode.com/graphql", {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ query, variables: { titleSlug: slug } }),
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return data?.data?.question?.content || "";
}

async function scrapeLeetcode() {
  const folderPath = path.join(process.cwd(), "problem-set");
  if (!fs.existsSync(folderPath)) fs.mkdirSync(folderPath, { recursive: true });
  const filePath = path.join(folderPath, "leetcode-problems.json");

  let existing = [];
  if (fs.existsSync(filePath)) {
    existing = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    console.log(`Loaded ${existing.length} existing LeetCode problems`);
  }

  const scrapedUrls = new Set(existing.map((p) => p.url));
  const output = [...existing];
  const list = await fetchProblemList();

  let added = 0;
  let consecutiveFails = 0;

  for (const q of list) {
    if (added >= MAX_NEW) break;
    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      console.log(`Stopping early after ${consecutiveFails} consecutive failures.`);
      break;
    }

    const url = safeHttpUrl(`https://leetcode.com/problems/${q.titleSlug}/`);
    if (!url || scrapedUrls.has(url)) continue;

    try {
      const content = await fetchQuestionContent(q.titleSlug);
      const title = cleanTitle(q.title);
      if (!content || !isEnglishProblem(title, content)) {
        await delay(250);
        continue;
      }

      consecutiveFails = 0;
      const difficulty = String(q.difficulty || "").toLowerCase() || null;

      output.push({
        title,
        url,
        description: content,
        difficulty,
        rating: leetcodeDifficultyToRating(difficulty),
        tags: normalizeTags((q.topicTags || []).map((t) => t.name)),
        acRate: typeof q.acRate === "number" ? Number(q.acRate.toFixed(1)) : null,
      });

      scrapedUrls.add(url);
      added++;
      console.log(`[${added}] ${title} (${difficulty ?? "unrated"})`);

      if (added % 15 === 0) {
        fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
      }

      await delay(350);
    } catch (err) {
      consecutiveFails++;
      console.log(`Skip [${consecutiveFails}/${MAX_CONSECUTIVE_FAILS}]: ${q.titleSlug} — ${err.message}`);
      await delay(1000);
    }
  }

  fs.writeFileSync(filePath, JSON.stringify(output, null, 2));
  console.log(`LeetCode done! Added ${added} new problems (total: ${output.length}).`);
}

scrapeLeetcode().catch((err) => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
