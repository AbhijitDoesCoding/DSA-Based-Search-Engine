/**
 * index.js (V3 — Hybrid Semantic Search & Cross-Platform Recommender)
 *
 * Upgrades over V2:
 *   - Hybrid Search: BM25 (exact keywords/tags) + Float32Array Dense Vector
 *     fused with Reciprocal Rank Fusion (RRF)
 *   - Metadata Filters: platform, difficulty, tag, mode (hybrid|semantic|keyword)
 *   - POST /similar: zero-cost "Find Similar Problems" via stored vectors
 *   - POST /recommend: multi-profile recommender (Codeforces + LeetCode + AtCoder)
 *   - GET /facets & enriched GET /stats (live counts, top tags, lastUpdated)
 */

import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { embed, EMBEDDING_DIM, MODEL_DISPLAY_NAME } from "./utils/embed.js";
import { loadIndex } from "./utils/vectorStore.js";
import { BM25Index, fuseRRF } from "./utils/bm25.js";
import { generateRecommendations } from "./utils/recommender.js";
import { normalizeTag } from "./utils/textClean.js";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────
// State
// ─────────────────────────────────────────────

let isReady = false;
let vectorIndex = null;
let bm25Index = null;
let statsCache = null;

const INDEX_DIR = path.join(__dirname, "corpus", "vector-index");

// ─────────────────────────────────────────────
// Global Error Handling
// ─────────────────────────────────────────────

process.on("unhandledRejection", (err) => { console.error("🔥 UNHANDLED REJECTION:", err); });
process.on("uncaughtException", (err) => { console.error("🔥 UNCAUGHT EXCEPTION:", err); });

// ─────────────────────────────────────────────
// Middleware
// ─────────────────────────────────────────────

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

app.use(express.json());
app.use(express.static("."));

const requireReady = (req, res, next) => {
  if (!isReady) {
    return res.status(503).json({
      error: "Server is initializing",
      message: "Loading vector & BM25 indexes... Please wait a few seconds.",
    });
  }
  next();
};

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

function formatHit(meta, extra = {}) {
  return {
    id: meta.id,
    title: meta.title,
    url: meta.url,
    platform: meta.platform,
    excerpt: meta.excerpt || "",
    rating: meta.rating ?? null,
    difficulty: meta.difficulty || null,
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    acRate: meta.acRate ?? null,
    solvedCount: meta.solvedCount ?? null,
    ...extra,
  };
}

function buildStatsCache() {
  const platforms = {};
  const difficulties = { easy: 0, medium: 0, hard: 0, unrated: 0 };
  const tagCounts = {};
  let enrichedCount = 0;

  for (const m of vectorIndex.metadata) {
    platforms[m.platform] = (platforms[m.platform] || 0) + 1;
    if (m.difficulty && difficulties[m.difficulty] !== undefined) {
      difficulties[m.difficulty]++;
    } else {
      difficulties.unrated++;
    }
    if (m.rating != null || (m.tags && m.tags.length > 0)) enrichedCount++;
    const seenDocTags = new Set();
    for (const rawTag of m.tags || []) {
      const tag = normalizeTag(rawTag);
      if (!tag || tag.startsWith("*") || seenDocTags.has(tag)) continue;
      seenDocTags.add(tag);
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    }
  }

  const topTags = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 35)
    .map(([tag, count]) => ({ tag, count }));

  statsCache = {
    totalProblems: vectorIndex.count,
    enrichedProblems: enrichedCount,
    model: MODEL_DISPLAY_NAME,
    dimensions: EMBEDDING_DIM,
    indexType: "Hybrid (BM25 + Flat Float32Array Vector, RRF)",
    lastUpdated: vectorIndex.lastUpdated,
    version: "3.0.0",
    platforms,
    difficulties,
    topTags,
  };
}

function matchesFilters(meta, { platform, difficulty, tag }) {
  if (platform && platform !== "all" && meta.platform !== platform) return false;
  if (difficulty && difficulty !== "all" && meta.difficulty !== difficulty) return false;
  if (tag && tag !== "all") {
    const target = normalizeTag(tag);
    if (!Array.isArray(meta.tags) || !meta.tags.some((t) => normalizeTag(t) === target)) {
      return false;
    }
  }
  return true;
}

// ─────────────────────────────────────────────
// Startup
// ─────────────────────────────────────────────

async function initServer() {
  console.log("\n--- Loading DSA Search V3 Indexes ---\n");
  try {
    vectorIndex = await loadIndex(INDEX_DIR);
    console.log(`   ✓ Loaded ${vectorIndex.count} vectors (${vectorIndex.dim}-dim)`);

    const bm25Start = Date.now();
    bm25Index = new BM25Index(vectorIndex.metadata);
    console.log(`   ✓ Built BM25 inverted index (${bm25Index.postings.size} terms) in ${Date.now() - bm25Start}ms`);

    buildStatsCache();

    console.log("🤖 Warming up embedding model...");
    await embed("warmup");

    isReady = true;
    console.log(`\n✅ Ready: ${vectorIndex.count} problems | Hybrid BM25 + Vector (RRF)`);
    console.log(`   Server: http://localhost:${PORT}\n`);
  } catch (error) {
    console.error("❌ Startup error:", error.message);
    process.exit(1);
  }
}

// ─────────────────────────────────────────────
// Routes
// ─────────────────────────────────────────────

app.get("/status", (req, res) => {
  res.json({
    ready: isReady,
    problemCount: isReady ? vectorIndex.count : 0,
    model: MODEL_DISPLAY_NAME,
    dimensions: EMBEDDING_DIM,
    indexType: "Hybrid (BM25 + Flat Float32Array Vector, RRF)",
    lastUpdated: isReady ? vectorIndex.lastUpdated : null,
    version: "3.0.0",
    timestamp: new Date().toISOString(),
  });
});

app.get("/stats", requireReady, (req, res) => {
  res.json(statsCache);
});

app.get("/facets", requireReady, (req, res) => {
  res.json({
    platforms: Object.keys(statsCache.platforms).sort(),
    difficulties: ["easy", "medium", "hard"],
    tags: statsCache.topTags,
  });
});

app.get("/search", (req, res) => {
  res.status(405).json({
    error: "Method Not Allowed",
    message: 'Use POST with { "query": "your search term" }',
  });
});

app.post("/search", requireReady, async (req, res) => {
  const queryStart = performance.now();

  try {
    const {
      query: rawQuery,
      k = 60,
      mode = "hybrid",
      platform = "all",
      difficulty = "all",
      tag = "all",
    } = req.body || {};

    if (!rawQuery || typeof rawQuery !== "string" || !rawQuery.trim()) {
      return res.status(400).json({ error: "Query must be a non-empty string" });
    }

    const query = rawQuery.trim().slice(0, 500);
    const filters = { platform, difficulty, tag };
    const candidateLimit = Math.min(250, vectorIndex.count);

    let embedMs = 0;
    let searchMs = 0;
    let results = [];

    if (mode === "keyword") {
      const s0 = performance.now();
      const bm25Hits = bm25Index.search(query, candidateLimit);
      const maxBm25 = bm25Hits[0]?.score || 1;
      results = bm25Hits
        .map((h) => ({ meta: vectorIndex.metadata[h.index], score: h.score / maxBm25, bm25Score: h.score, vectorScore: 0 }))
        .filter((item) => matchesFilters(item.meta, filters))
        .slice(0, k)
        .map((item) => formatHit(item.meta, {
          score: item.score.toFixed(4),
          semanticScore: (item.score * 100).toFixed(1),
          matchSource: "keyword",
        }));
      searchMs = performance.now() - s0;
    } else if (mode === "semantic") {
      const e0 = performance.now();
      const queryVector = await embed(query);
      embedMs = performance.now() - e0;

      const s0 = performance.now();
      const vecHits = vectorIndex.search(queryVector, candidateLimit);
      results = vecHits
        .filter((h) => matchesFilters(h.meta, filters))
        .slice(0, k)
        .map((h) => formatHit(h.meta, {
          score: h.score.toFixed(4),
          semanticScore: (h.score * 100).toFixed(1),
          matchSource: "semantic",
        }));
      searchMs = performance.now() - s0;
    } else {
      // Hybrid: Dense Vector + Sparse BM25 fused via RRF
      const e0 = performance.now();
      const queryVector = await embed(query);
      embedMs = performance.now() - e0;

      const s0 = performance.now();
      const vecHits = vectorIndex.search(queryVector, candidateLimit);
      const bm25Hits = bm25Index.search(query, candidateLimit);
      const fused = fuseRRF(vecHits, bm25Hits, { limit: candidateLimit });
      const maxRrf = fused[0]?.rrfScore || 1;

      results = fused
        .map((h) => ({ ...h, meta: vectorIndex.metadata[h.index] }))
        .filter((h) => matchesFilters(h.meta, filters))
        .slice(0, k)
        .map((h) => {
          // Display a meaningful normalized score combining RRF rank confidence
          const normScore = h.rrfScore / maxRrf;
          const matchSource = h.vectorScore > 0 && h.bm25Score > 0
            ? "both"
            : h.vectorScore > 0 ? "semantic" : "keyword";
          return formatHit(h.meta, {
            score: normScore.toFixed(4),
            semanticScore: (normScore * 100).toFixed(1),
            vectorScore: h.vectorScore > 0 ? (h.vectorScore * 100).toFixed(1) : null,
            matchSource,
          });
        });
      searchMs = performance.now() - s0;
    }

    const totalMs = performance.now() - queryStart;

    res.json({
      results,
      meta: {
        query,
        mode,
        count: results.length,
        latencyMs: Math.round(totalMs),
        embedMs: Math.round(embedMs),
        searchMs: Math.round(searchMs),
        model: MODEL_DISPLAY_NAME,
      },
    });
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json({ error: "Search failed", detail: err.message });
  }
});

// Zero-cost "Find Similar Problems" using stored embeddings
app.post("/similar", requireReady, (req, res) => {
  const start = performance.now();
  const { url, id, k = 12 } = req.body || {};

  let idx = -1;
  if (typeof id === "number" && id >= 0 && id < vectorIndex.count) {
    idx = id;
  } else if (typeof url === "string") {
    idx = vectorIndex.indexOfUrl(url);
  }

  if (idx === -1) {
    return res.status(404).json({ error: "Problem not found in index" });
  }

  const source = vectorIndex.metadata[idx];
  const hits = vectorIndex.searchSimilar(idx, Math.min(30, k));
  const latencyMs = Math.round(performance.now() - start);

  res.json({
    source: formatHit(source),
    results: hits.map((h) =>
      formatHit(h.meta, {
        score: h.score.toFixed(4),
        semanticScore: (h.score * 100).toFixed(1),
        matchSource: "semantic",
      })
    ),
    meta: { count: hits.length, latencyMs },
  });
});

// Cross-platform personalized recommender
app.post("/recommend", requireReady, async (req, res) => {
  const start = performance.now();
  try {
    const { codeforces = "", leetcode = "", atcoder = "", count = 5 } = req.body || {};
    const result = await generateRecommendations(
      { codeforces, leetcode, atcoder },
      vectorIndex,
      Math.min(10, Math.max(1, Number(count) || 5))
    );

    res.json({
      ...result,
      meta: { latencyMs: Math.round(performance.now() - start) },
    });
  } catch (err) {
    console.error("Recommend error:", err.message);
    res.status(err.statusCode || 400).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────
// Start Server
// ─────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n🚀 DSA Search V3 starting on http://localhost:${PORT}`);
  initServer().catch((err) => {
    console.error("Startup failure:", err);
  });
});
