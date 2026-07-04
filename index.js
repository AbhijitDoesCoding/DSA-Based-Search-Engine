/**
 * index.js  (V2 — Semantic Search Server)
 *
 * Replaces TF-IDF + cosine similarity with:
 *   - Sentence Transformer embeddings for query encoding (all-MiniLM-L6-v2)
 *   - Pure-JS typed-array flat vector index for fast cosine search
 *
 * Routes:
 *   POST /search  — semantic similarity search
 *   GET  /status  — health + model info
 *   GET  /stats   — index statistics
 */

import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { embed, EMBEDDING_DIM, MODEL_DISPLAY_NAME } from "./utils/embed.js";
import { loadIndex } from "./utils/vectorStore.js";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app  = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────
// State
// ─────────────────────────────────────────────

let isReady    = false;
let vectorIndex = null;  // VectorIndex instance

const INDEX_DIR = path.join(__dirname, "corpus", "vector-index");

// ─────────────────────────────────────────────
// Global Error Handling
// ─────────────────────────────────────────────

process.on("unhandledRejection", (err) => { console.error("🔥 UNHANDLED REJECTION:", err); });
process.on("uncaughtException",  (err) => { console.error("🔥 UNCAUGHT EXCEPTION:",  err); });

// ─────────────────────────────────────────────
// Middleware
// ─────────────────────────────────────────────

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

app.use(express.json());
app.use(express.static("."));

app.use((req, res, next) => {
  if (!isReady && req.path === "/search" && req.method === "POST") {
    return res.status(503).json({
      error: "Server is initializing",
      message: "Loading vector index... Please wait a few seconds.",
    });
  }
  next();
});

// ─────────────────────────────────────────────
// Startup: Load Vector Index
// ─────────────────────────────────────────────

async function loadVectorIndex() {
  console.log("\n--- Loading Semantic Vector Index (V2) ---\n");

  try {
    // Load binary vector index + metadata
    vectorIndex = await loadIndex(INDEX_DIR);
    console.log(`   ✓ Loaded ${vectorIndex.count} vectors (${vectorIndex.dim}-dim)`);

    // Warm up the embedding model
    console.log("🤖 Warming up embedding model...");
    await embed("warmup");

    isReady = true;
    console.log(`\n✅ Ready: ${vectorIndex.count} problems | Model: ${MODEL_DISPLAY_NAME}`);
    console.log(`   Server: http://localhost:${PORT}\n`);
  } catch (error) {
    console.error("❌ ERROR loading vector index:", error.message);
    console.log("👉 Please run 'npm run build-index' first.");
    process.exit(1);
  }
}

// ─────────────────────────────────────────────
// Routes
// ─────────────────────────────────────────────

app.get("/status", (req, res) => {
  res.json({
    ready:       isReady,
    problemCount: isReady ? vectorIndex.count : 0,
    model:       MODEL_DISPLAY_NAME,
    dimensions:  EMBEDDING_DIM,
    indexType:   "Flat (cosine dot product, typed arrays)",
    version:     "2.0.0",
    timestamp:   new Date().toISOString(),
  });
});

app.get("/stats", (req, res) => {
  if (!isReady) return res.status(503).json({ error: "Not ready" });

  const platforms = {};
  // Count platforms from metadata (iterate once)
  for (const m of vectorIndex._metadata) {
    platforms[m.platform] = (platforms[m.platform] || 0) + 1;
  }

  res.json({
    totalProblems: vectorIndex.count,
    model:         MODEL_DISPLAY_NAME,
    dimensions:    EMBEDDING_DIM,
    indexType:     "Flat vector index (pure JS, Float32Array)",
    platforms,
  });
});

app.get("/search", (req, res) => {
  res.status(405).json({
    error:   "Method Not Allowed",
    message: 'Use POST with { "query": "your search term" }',
  });
});

app.post("/search", async (req, res) => {
  const queryStart = Date.now();

  try {
    const { query: rawQuery, k = 60 } = req.body;

    if (!rawQuery || typeof rawQuery !== "string" || !rawQuery.trim()) {
      return res.status(400).json({ error: "Query must be a non-empty string" });
    }

    const query = rawQuery.trim().slice(0, 500);

    // 1. Embed the query with the same model used at index time
    const queryVector = await embed(query);

    // 2. Cosine similarity search over all vectors (dot product on L2-normalized vecs)
    const hits = vectorIndex.search(queryVector, Math.min(k, vectorIndex.count));

    // 3. Format results
    const results = hits.map(({ score, meta }) => ({
      title:         meta.title,
      url:           meta.url,
      platform:      meta.platform,
      excerpt:       meta.excerpt,
      score:         score.toFixed(4),
      semanticScore: (score * 100).toFixed(1),
    }));

    const latencyMs = Date.now() - queryStart;

    res.json({
      results,
      meta: {
        query,
        count:     results.length,
        latencyMs,
        model:     MODEL_DISPLAY_NAME,
      },
    });

  } catch (err) {
    console.error("Search error:", err);
    res.status(500).json({ error: "Search failed", detail: err.message });
  }
});

// ─────────────────────────────────────────────
// Start Server
// ─────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n🚀 DSA Search V2 starting on http://localhost:${PORT}`);
  loadVectorIndex().catch(err => {
    console.error("Startup failure:", err);
  });
});