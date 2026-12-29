/**
 * utils/enrichMetadata.js
 *
 * Fast, zero-browser metadata enricher + excerpt cleaner for the existing
 * vector index (corpus/vector-index/metadata.json) and corpus JSON.
 *
 * What it enriches (without re-embedding vectors.bin!):
 *   - Codeforces: rating, tags, solvedCount, difficulty (1 single API call!)
 *   - AtCoder:    rating (Kenkoooo difficulty mapped to CF scale), difficulty (1 API call!)
 *   - LeetCode:   difficulty, rating (mapped), tags (topicTags), acRate (GraphQL, graceful fallback)
 *   - CSES:       clean excerpts + difficulty heuristics from problem URL order
 *   - All:        clean boilerplate-free excerpts + lastUpdated ISO timestamp
 *
 * Run with: node utils/enrichMetadata.js
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import {
  cleanExcerpt,
  normalizeTags,
  ratingToDifficulty,
  leetcodeDifficultyToRating,
  atcoderDifficultyToRating,
} from "./textClean.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const INDEX_DIR = path.join(ROOT, "corpus", "vector-index");
const META_PATH = path.join(INDEX_DIR, "metadata.json");
const CORPUS_PATH = path.join(ROOT, "corpus", "all-problems.json");

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const DEFAULT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; DSASearchEngine/3.0; +https://github.com/AbhijitDoesCoding/DSA-Based-Search-Engine)",
  "Accept": "application/json",
};

/**
 * Parse Codeforces problem key ("1900F") from a CF URL.
 */
function parseCodeforcesKey(url = "") {
  const m = url.match(/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)/)
    || url.match(/contest\/(\d+)\/problem\/([A-Za-z0-9]+)/);
  return m ? `${m[1]}${m[2].toUpperCase()}` : null;
}

/**
 * Parse AtCoder task ID ("abc300_a") from an AtCoder URL.
 */
function parseAtcoderTaskId(url = "") {
  const m = url.match(/\/tasks\/([a-zA-Z0-9_]+)/);
  return m ? m[1] : null;
}

/**
 * Parse LeetCode slug ("two-sum") from a LeetCode URL.
 */
function parseLeetcodeSlug(url = "") {
  const m = url.match(/\/problems\/([^/?#]+)/);
  return m ? m[1].toLowerCase() : null;
}

async function fetchCodeforcesMeta() {
  console.log("📡 Fetching Codeforces API metadata...");
  const res = await fetch("https://codeforces.com/api/problemset.problems", {
    headers: DEFAULT_HEADERS,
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
  console.log(`   ✓ Loaded ${map.size} Codeforces problem records`);
  return map;
}

async function fetchAtcoderMeta() {
  console.log("📡 Fetching AtCoder Kenkoooo problem models...");
  const res = await fetch("https://kenkoooo.com/atcoder/resources/problem-models.json", {
    headers: DEFAULT_HEADERS,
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
  console.log(`   ✓ Loaded ${map.size} AtCoder difficulty records`);
  return map;
}

async function fetchLeetcodeMeta(maxProblems = 4000) {
  console.log("📡 Fetching LeetCode GraphQL metadata (paginated, no browser)...");
  const map = new Map();
  const limit = 100;
  let skip = 0;
  let total = Infinity;

  while (skip < total && skip < maxProblems) {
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

    const res = await fetch("https://leetcode.com/graphql", {
      method: "POST",
      headers: {
        ...DEFAULT_HEADERS,
        "Content-Type": "application/json",
        "Referer": "https://leetcode.com/problemset/",
      },
      body: JSON.stringify({ query, variables: { skip, limit } }),
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      throw new Error(`LeetCode HTTP ${res.status} at skip=${skip}`);
    }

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

  console.log(`\n   ✓ Loaded ${map.size} LeetCode metadata records`);
  return map;
}

async function run() {
  console.log("\n╔══════════════════════════════════════════════╗");
  console.log("║  DSA Search V3 — Fast Metadata Enrichment    ║");
  console.log("╚══════════════════════════════════════════════╝\n");

  const metaJson = JSON.parse(await fs.readFile(META_PATH, "utf-8"));
  const metadata = metaJson.metadata;
  console.log(`📂 Loaded metadata.json (${metadata.length} entries)`);

  // Load corpus descriptions by URL so we can produce cleaner excerpts
  const descByUrl = new Map();
  try {
    const corpus = JSON.parse(await fs.readFile(CORPUS_PATH, "utf-8"));
    for (const p of corpus) {
      if (p.url && p.description) descByUrl.set(p.url, p.description);
    }
    console.log(`📂 Loaded all-problems.json (${descByUrl.size} descriptions)\n`);
  } catch {
    console.log("⚠️  all-problems.json not found — cleaning existing excerpts only\n");
  }

  // Fetch all 3 APIs independently with graceful fallback
  let cfMap = new Map();
  let atcMap = new Map();
  let lcMap = new Map();

  try { cfMap = await fetchCodeforcesMeta(); } catch (err) { console.warn(`   ⚠️ CF enrichment skipped: ${err.message}`); }
  try { atcMap = await fetchAtcoderMeta(); } catch (err) { console.warn(`   ⚠️ AtCoder enrichment skipped: ${err.message}`); }
  try { lcMap = await fetchLeetcodeMeta(); } catch (err) { console.warn(`   ⚠️ LeetCode enrichment skipped: ${err.message}`); }

  let enrichedCF = 0;
  let enrichedLC = 0;
  let enrichedATC = 0;
  let cleanedExcerpts = 0;

  for (const item of metadata) {
    // 1. Clean excerpt
    const rawDesc = descByUrl.get(item.url) || item.excerpt || "";
    const cleaned = cleanExcerpt(rawDesc, item.title, 220);
    if (cleaned && cleaned !== item.excerpt) {
      item.excerpt = cleaned;
      cleanedExcerpts++;
    }

    // 2. Attach platform metadata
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
  const updatedPayload = {
    dim: metaJson.dim,
    count: metaJson.count,
    lastUpdated,
    version: "3.0.0",
    metadata,
  };

  await fs.writeFile(META_PATH, JSON.stringify(updatedPayload));

  // Keep corpus JSON metadata in sync too if present
  if (descByUrl.size > 0) {
    try {
      const corpus = JSON.parse(await fs.readFile(CORPUS_PATH, "utf-8"));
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
      console.warn(`⚠️  Could not update all-problems.json: ${err.message}`);
    }
  }

  console.log("\n✅ Enrichment complete!");
  console.log(`   Codeforces enriched: ${enrichedCF}`);
  console.log(`   LeetCode enriched:   ${enrichedLC}`);
  console.log(`   AtCoder enriched:    ${enrichedATC}`);
  console.log(`   Excerpts cleaned:    ${cleanedExcerpts}`);
  console.log(`   lastUpdated:         ${lastUpdated}\n`);
}

run().catch((err) => {
  console.error("❌ Enrichment failed:", err);
  process.exit(1);
});
