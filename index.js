/**
 * index.js (V3 — Hardened Express Server)
 *
 * Serves:
 *   GET  /          -> Landing page (public/index.html)
 *   GET  /app       -> Hybrid Search & For You workspace (public/app.html)
 *   GET  /docs      -> Architecture docs (public/docs.html)
 *   POST /search    -> Hybrid BM25 + Vector (RRF) search with strict validation
 *   POST /similar   -> Zero-cost nearest-neighbor lookup via stored vectors
 *   POST /recommend -> Multi-profile cross-platform recommender
 *   GET  /stats     -> Live index stats
 *   GET  /facets    -> Filter facet options
 *   GET  /status    -> Health check
 */

import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { embed, EMBEDDING_DIM, MODEL_DISPLAY_NAME } from "./utils/embed.js";
import { loadIndex } from "./utils/vectorStore.js";
import { BM25Index, fuseRRF } from "./utils/bm25.js";
import { generateRecommendations } from "./utils/recommender.js";
import { normalizeTag, safeHttpUrl } from "./utils/textClean.js";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const INDEX_DIR = path.join(__dirname, "corpus", "vector-index");
const PORT = process.env.PORT || 3000;

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

// ─────────────────────────────────────────────
// State
// ─────────────────────────────────────────────

let isReady = false;
let vectorIndex = null;
let bm25Index = null;
let statsCache = null;

const VALID_MODES = new Set(["hybrid", "semantic", "keyword"]);
const VALID_DIFFICULTIES = new Set(["all", "easy", "medium", "hard"]);

// ─────────────────────────────────────────────
// Crash Safety
// ─────────────────────────────────────────────

process.on("unhandledRejection", (err) => {
  console.error("UNHANDLED REJECTION:", err);
});
process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION:", err);
  process.exit(1);
});

// ─────────────────────────────────────────────
// Lightweight In-Memory Rate Limiter (no extra deps)
// ─────────────────────────────────────────────

function createRateLimiter({ windowMs, max }) {
  const buckets = new Map();
  const MAX_KEYS = 5000;

  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || "unknown";
    let entry = buckets.get(key);

    if (!entry || now > entry.resetAt) {
      if (buckets.size >= MAX_KEYS) {
        const oldest = buckets.keys().next().value;
        buckets.delete(oldest);
      }
      entry = { count: 1, resetAt: now + windowMs };
      buckets.set(key, entry);
      return next();
    }

    entry.count++;
    if (entry.count > max) {
      res.setHeader("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({ error: "Too many requests. Please slow down." });
    }
    next();
  };
}

const searchLimiter = createRateLimiter({ windowMs: 60_000, max: 40 });
const similarLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
const recommendLimiter = createRateLimiter({ windowMs: 60_000, max: 15 });

// Bounded LRU cache for query embeddings (cuts repeat CPU load)
const queryVecCache = new Map();
async function embedCached(query) {
  const key = query.toLowerCase();
  if (queryVecCache.has(key)) {
    const vec = queryVecCache.get(key);
    queryVecCache.delete(key);
    queryVecCache.set(key, vec);
    return vec;
  }
  const vec = await embed(query);
  if (queryVecCache.size >= 250) {
    queryVecCache.delete(queryVecCache.keys().next().value);
  }
  queryVecCache.set(key, vec);
  return vec;
}

// ─────────────────────────────────────────────
// Security Headers & Middleware
// ─────────────────────────────────────────────

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  );
  if (req.secure || req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

app.use((req, res, next) => {
  const cleanUrl = String(req.url).replace(/[\r\n\t\x00-\x1f\x7f]/g, "");
  console.log(`[${new Date().toISOString()}] ${req.method} ${cleanUrl}`);
  next();
});

app.use(express.json({ limit: "16kb" }));

// Clean page routes (BEFORE static handler)
app.get("/app", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "app.html")));
app.get("/docs", (req, res) => res.sendFile(path.join(PUBLIC_DIR, "docs.html")));

// Serve ONLY browser assets in public/ — never repo root, corpus, or source files
app.use(express.static(PUBLIC_DIR, { dotfiles: "deny", index: ["index.html"] }));

const requireReady = (req, res, next) => {
  if (!isReady) {
    return res.status(503).json({
      error: "Server is initializing",
      message: "Loading vector & BM25 indexes. Please wait a few seconds.",
    });
  }
  next();
};

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

function clampInt(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function formatHit(meta, extra = {}) {
  return {
    id: meta.id,
    title: meta.title,
    url: safeHttpUrl(meta.url) || "#",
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
  const platforms = Object.create(null);
  const difficulties = Object.assign(Object.create(null), { easy: 0, medium: 0, hard: 0, unrated: 0 });
  const tagCounts = Object.create(null);
  let enrichedCount = 0;

  for (const m of vectorIndex.metadata) {
    platforms[m.platform] = (platforms[m.platform] || 0) + 1;
    if (m.difficulty && Object.hasOwn(difficulties, m.difficulty)) {
      difficulties[m.difficulty]++;
    } else {
      difficulties.unrated++;
    }
    if (m.rating != null || (m.tags && m.tags.length > 0)) enrichedCount++;

    const seenDocTags = new Set();
    for (const rawTag of m.tags || []) {
      const tag = normalizeTag(rawTag);
      if (typeof tag !== "string" || !tag || tag.startsWith("*") || seenDocTags.has(tag)) continue;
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
    console.log(`   Loaded ${vectorIndex.count} vectors (${vectorIndex.dim}-dim)`);

    const bm25Start = Date.now();
    bm25Index = new BM25Index(vectorIndex.metadata);
    console.log(`   Built BM25 index (${bm25Index.postings.size} terms) in ${Date.now() - bm25Start}ms`);

    buildStatsCache();

    console.log("Warming up embedding model...");
    await embed("warmup");

    isReady = true;
    console.log(`Ready: ${vectorIndex.count} problems | ${MODEL_DISPLAY_NAME} + BM25 (RRF)`);
    console.log(`Server: http://localhost:${PORT}\n`);
  } catch (error) {
    console.error("Startup error:", error.message);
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

app.post("/search", searchLimiter, requireReady, async (req, res) => {
  const queryStart = performance.now();

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const rawQuery = body.query;
    if (typeof rawQuery !== "string" || !rawQuery.trim()) {
      return res.status(400).json({ error: "Query must be a non-empty string." });
    }

    const query = rawQuery.trim().slice(0, 500);
    const k = clampInt(body.k, 1, 100, 60);
    const mode = typeof body.mode === "string" && VALID_MODES.has(body.mode) ? body.mode : "hybrid";
    const platform = typeof body.platform === "string" ? body.platform.slice(0, 40) : "all";
    const difficulty = typeof body.difficulty === "string" && VALID_DIFFICULTIES.has(body.difficulty)
      ? body.difficulty
      : "all";
    const tag = typeof body.tag === "string" ? body.tag.slice(0, 64) : "all";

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
        .map((h) => ({ meta: vectorIndex.metadata[h.index], score: h.score / maxBm25 }))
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
      const queryVector = await embedCached(query);
      embedMs = performance.now() - e0;

      const s0 = performance.now();
      const vecHits = vectorIndex.search(queryVector, candidateLimit);
      results = vecHits
        .filter((h) => matchesFilters(h.meta, filters))
        .slice(0, k)
        .map((h) => formatHit(h.meta, {
          score: h.score.toFixed(4),
          semanticScore: (h.score * 100).toFixed(1),
          vectorScore: (h.score * 100).toFixed(1),
          matchSource: "semantic",
        }));
      searchMs = performance.now() - s0;
    } else {
      const e0 = performance.now();
      const queryVector = await embedCached(query);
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

    res.json({
      results,
      meta: {
        query,
        mode,
        count: results.length,
        latencyMs: Math.round(performance.now() - queryStart),
        embedMs: Math.round(embedMs),
        searchMs: Math.round(searchMs),
        model: MODEL_DISPLAY_NAME,
      },
    });
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json({ error: "Search failed. Please try again." });
  }
});

app.post("/similar", similarLimiter, requireReady, (req, res) => {
  try {
    const start = performance.now();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const k = clampInt(body.k, 1, 30, 12);

    let idx = -1;
    if (typeof body.id === "number" && Number.isInteger(body.id) && body.id >= 0 && body.id < vectorIndex.count) {
      idx = body.id;
    } else if (typeof body.url === "string" && body.url.length <= 512) {
      idx = vectorIndex.indexOfUrl(body.url);
    }

    if (idx === -1) {
      return res.status(404).json({ error: "Problem not found in index." });
    }

    const source = vectorIndex.metadata[idx];
    const hits = vectorIndex.searchSimilar(idx, k);

    res.json({
      source: formatHit(source),
      results: hits.map((h) =>
        formatHit(h.meta, {
          score: h.score.toFixed(4),
          semanticScore: (h.score * 100).toFixed(1),
          vectorScore: (h.score * 100).toFixed(1),
          matchSource: "semantic",
        })
      ),
      meta: { count: hits.length, latencyMs: Math.round(performance.now() - start) },
    });
  } catch (err) {
    console.error("Similar error:", err);
    res.status(500).json({ error: "Could not load similar problems." });
  }
});

app.post("/recommend", recommendLimiter, requireReady, async (req, res) => {
  const start = performance.now();
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const count = clampInt(body.count, 1, 10, 5);
    const codeforces = typeof body.codeforces === "string" ? body.codeforces.slice(0, 64) : "";
    const leetcode = typeof body.leetcode === "string" ? body.leetcode.slice(0, 64) : "";
    const atcoder = typeof body.atcoder === "string" ? body.atcoder.slice(0, 64) : "";

    const result = await generateRecommendations(
      { codeforces, leetcode, atcoder },
      vectorIndex,
      count
    );

    res.json({
      ...result,
      meta: { latencyMs: Math.round(performance.now() - start) },
    });
  } catch (err) {
    console.error("Recommend error:", err.message);
    const status = err.statusCode === 404 ? 404 : 400;
    const message = status === 404
      ? "Could not find matching public profiles."
      : err.message && err.message.startsWith("Please enter") || err.message?.startsWith("Invalid")
        ? err.message
        : "Recommendation failed. Please check handles and try again.";
    res.status(status).json({ error: message });
  }
});

// Global error middleware (catches malformed JSON, etc.)
app.use((err, req, res, _next) => {
  if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
    return res.status(400).json({ error: "Invalid JSON payload." });
  }
  console.error("Unhandled Express error:", err);
  res.status(500).json({ error: "Internal server error." });
});

// ─────────────────────────────────────────────
// Start Server
// ─────────────────────────────────────────────

const server = app.listen(PORT, () => {
  console.log(`\nDSA Search V3 starting on http://localhost:${PORT}`);
  initServer().catch((err) => {
    console.error("Startup failure:", err);
  });
});

server.requestTimeout = 25_000;
server.headersTimeout = 10_000;
