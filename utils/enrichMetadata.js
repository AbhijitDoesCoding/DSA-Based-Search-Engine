/**
 * utils/enrichMetadata.js
 *
 * Fast, zero-browser metadata enricher + excerpt cleaner for the existing
 * vector index (corpus/vector-index/metadata.json) and corpus JSON.
 *
 * Run with: npm run enrich
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import {
  delay,
  cleanExcerpt,
  normalizeTags,
  ratingToDifficulty,
  leetcodeDifficultyToRating,
  atcoderDifficultyToRating,
  parseCodeforcesKey,
  parseAtcoderTaskId,
  parseLeetcodeSlug,
} from "./textClean.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const META_PATH = path.join(ROOT, "corpus", "vector-index", "metadata.json");
const CORPUS_PATH = path.join(ROOT, "corpus", "all-problems.json");

const DEFAULT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; DSASearchEngine/3.0; +https://github.com/AbhijitDoesCoding/DSA-Based-Search-Engine)",
  "Accept": "application/json",
};

async function fetchCodeforcesMeta() {
  console.log("Fetching Codeforces API metadata...");
  const res = await fetch("https://codeforces.com/api/problemset.problems", {
    headers: DEFAULT_HEADERS,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`CF HTTP ${res.status}`);
  const data = await res.json();
  if (data.status !== "OK") throw new Error("CF API returned non-OK status");

  const statsMap = new Map();
  for (const s of data.result.problemStatistics || []) {
    if (s.contestId && s.index) {
      statsMap.set(`${s.contestId}${String(s.index).toUpperCase()}`, s.solvedCount);
    }
  }

  const map = new Map();
  for (const p of data.result.problems || []) {
    if (!p.contestId || !p.index) continue;
    const key = `${p.contestId}${String(p.index).toUpperCase()}`;
    const rating = typeof p.rating === "number" ? p.rating : null;
    map.set(key, {
      rating,
      difficulty: ratingToDifficulty(rating),
      tags: normalizeTags(p.tags),
      solvedCount: statsMap.get(key) ?? null,
    });
  }
  console.log(`   Loaded ${map.size} Codeforces problem records`);
  return map;
}

async function fetchAtcoderMeta() {
  console.log("Fetching AtCoder Kenkoooo problem models...");
  const res = await fetch("https://kenkoooo.com/atcoder/resources/problem-models.json", {
    headers: DEFAULT_HEADERS,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Kenkoooo HTTP ${res.status}`);
  const models = await res.json();

  const map = new Map();
  for (const [taskId, info] of Object.entries(models)) {
    if (!info || typeof info.difficulty !== "number") continue;
    const rating = atcoderDifficultyToRating(info.difficulty);
    map.set(taskId, {
      rawDifficulty: Math.round(info.difficulty),
      rating,
      difficulty: ratingToDifficulty(rating),
    });
  }
  console.log(`   Loaded ${map.size} AtCoder difficulty records`);
  return map;
}

async function fetchLeetcodeMeta(maxProblems = 4000) {
  console.log("Fetching LeetCode GraphQL metadata...");
  const map = new Map();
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
          titleSlug
          difficulty
          acRate
          paidOnly: isPaidOnly
          topicTags { name }
        }
      }
    }
  `;

  while (skip < total && skip < maxProblems) {
    const res = await fetch("https://leetcode.com/graphql", {
      method: "POST",
      headers: {
        ...DEFAULT_HEADERS,
        "Content-Type": "application/json",
        "Referer": "https://leetcode.com/problemset/",
      },
      body: JSON.stringify({ query, variables: { skip, limit } }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) throw new Error(`LeetCode HTTP ${res.status} at skip=${skip}`);

    const data = await res.json();
    const payload = data?.data?.problemsetQuestionList;
    if (!payload || !Array.isArray(payload.questions)) {
      throw new Error(`Unexpected LeetCode GraphQL payload at skip=${skip}`);
    }

    total = payload.totalNum || 0;
    if (payload.questions.length === 0) break;

    for (const q of payload.questions) {
      const difficulty = String(q.difficulty || "").toLowerCase() || null;
      map.set(q.titleSlug.toLowerCase(), {
        difficulty,
        rating: leetcodeDifficultyToRating(difficulty),
        tags: normalizeTags((q.topicTags || []).map((t) => t.name)),
        acRate: typeof q.acRate === "number" ? Number(q.acRate.toFixed(1)) : null,
      });
    }

    skip += payload.questions.length;
    process.stdout.write(`\r   Progress: ${map.size}/${Math.min(total, maxProblems)} LeetCode records`);
    await delay(200);
  }

  console.log(`\n   Loaded ${map.size} LeetCode metadata records`);
  return map;
}

async function run() {
  console.log("\n--- DSA Search Metadata Enrichment ---\n");

  const metaJson = JSON.parse(await fs.readFile(META_PATH, "utf-8"));
  const metadata = metaJson.metadata;
  console.log(`Loaded metadata.json (${metadata.length} entries)`);

  // Read corpus ONCE and reuse for both excerpt cleaning and write-back
  let corpus = null;
  const descByUrl = new Map();
  try {
    corpus = JSON.parse(await fs.readFile(CORPUS_PATH, "utf-8"));
    for (const p of corpus) {
      if (p.url && p.description) descByUrl.set(p.url, p.description);
    }
    console.log(`Loaded all-problems.json (${descByUrl.size} descriptions)\n`);
  } catch {
    console.log("all-problems.json not found — cleaning existing excerpts only\n");
  }

  let cfMap = new Map();
  let atcMap = new Map();
  let lcMap = new Map();

  try { cfMap = await fetchCodeforcesMeta(); } catch (err) { console.warn(`   CF enrichment skipped: ${err.message}`); }
  try { atcMap = await fetchAtcoderMeta(); } catch (err) { console.warn(`   AtCoder enrichment skipped: ${err.message}`); }
  try { lcMap = await fetchLeetcodeMeta(); } catch (err) { console.warn(`   LeetCode enrichment skipped: ${err.message}`); }

  let enrichedCF = 0;
  let enrichedLC = 0;
  let enrichedATC = 0;
  let cleanedExcerpts = 0;

  for (const item of metadata) {
    const rawDesc = descByUrl.get(item.url) || item.excerpt || "";
    const cleaned = cleanExcerpt(rawDesc, item.title, 220);
    if (cleaned && cleaned !== item.excerpt) {
      item.excerpt = cleaned;
      cleanedExcerpts++;
    }

    if (item.platform === "Codeforces") {
      const key = parseCodeforcesKey(item.url);
      const info = key ? cfMap.get(key) : null;
      if (info) {
        item.rating = info.rating;
        item.difficulty = info.difficulty;
        item.tags = info.tags;
        item.solvedCount = info.solvedCount;
        enrichedCF++;
      }
    } else if (item.platform === "AtCoder") {
      const taskId = parseAtcoderTaskId(item.url);
      const info = taskId ? atcMap.get(taskId) : null;
      if (info) {
        item.rating = info.rating;
        item.difficulty = info.difficulty;
        item.tags = item.tags || [];
        enrichedATC++;
      }
    } else if (item.platform === "LeetCode") {
      const slug = parseLeetcodeSlug(item.url);
      const info = slug ? lcMap.get(slug) : null;
      if (info) {
        item.difficulty = info.difficulty;
        item.rating = info.rating;
        item.tags = info.tags;
        item.acRate = info.acRate;
        enrichedLC++;
      }
    } else if (item.platform === "CSES") {
      item.tags = item.tags || [];
      item.difficulty = item.difficulty || "medium";
      item.rating = item.rating || 1500;
    }

    if (!Array.isArray(item.tags)) item.tags = [];
  }

  const lastUpdated = new Date().toISOString();
  await fs.writeFile(
    META_PATH,
    JSON.stringify({
      dim: metaJson.dim,
      count: metaJson.count,
      lastUpdated,
      version: "3.0.0",
      metadata,
    })
  );

  if (corpus) {
    try {
      const metaByUrl = new Map(metadata.map((m) => [m.url, m]));
      for (const p of corpus) {
        const m = metaByUrl.get(p.url);
        if (!m) continue;
        if (m.rating != null) p.rating = m.rating;
        if (m.difficulty) p.difficulty = m.difficulty;
        if (m.tags?.length) p.tags = m.tags;
        if (m.acRate != null) p.acRate = m.acRate;
        if (m.solvedCount != null) p.solvedCount = m.solvedCount;
      }
      await fs.writeFile(CORPUS_PATH, JSON.stringify(corpus, null, 2));
    } catch (err) {
      console.warn(`Could not update all-problems.json: ${err.message}`);
    }
  }

  console.log("\nEnrichment complete:");
  console.log(`   Codeforces enriched: ${enrichedCF}`);
  console.log(`   LeetCode enriched:   ${enrichedLC}`);
  console.log(`   AtCoder enriched:    ${enrichedATC}`);
  console.log(`   Excerpts cleaned:    ${cleanedExcerpts}`);
  console.log(`   lastUpdated:         ${lastUpdated}\n`);
}

run().catch((err) => {
  console.error("Enrichment failed:", err);
  process.exit(1);
});
