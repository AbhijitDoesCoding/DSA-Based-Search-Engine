/**
 * index.js  (V2 — Semantic Search Server)
 * 
 * Replaces TF-IDF + cosine similarity with:
 *   - HNSW vector index (hnswlib-node) for ANN search
 *   - Sentence Transformer embeddings for query encoding
 * 
 * Routes:
 *   POST /search  — semantic search
 *   GET  /status  — health + model info
 *   GET  /stats   — index statistics
 */

import express from "express";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { HierarchicalNSW } from "hnswlib-node";
import { embed, EMBEDDING_DIM, MODEL_DISPLAY_NAME } from "./utils/embed.js";
import "dotenv/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────
// State
// ─────────────────────────────────────────────

let isReady = false;
let hnswIndex = null;
let metadata = [];       // [{id, title, url, platform, excerpt}]
let totalProblems = 0;

const INDEX_PATH = path.join(__dirname, "corpus", "vector-index", "hnsw.index");
const META_PATH  = path.join(__dirname, "corpus", "vector-index", "metadata.json");

// ─────────────────────────────────────────────
// Global Error Handling
// ─────────────────────────────────────────────

process.on("unhandledRejection", (err) => {
  console.error("🔥 UNHANDLED REJECTION:", err);
});

process.on("uncaughtException", (err) => {
  console.error("🔥 UNCAUGHT EXCEPTION:", err);
});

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
      message: "Loading vector index... Please wait a few seconds."
    });
  }
  next();
});

// ─────────────────────────────────────────────
// Startup: Load HNSW Index
// ─────────────────────────────────────────────

async function loadVectorIndex() {
  console.log("\n--- Loading Semantic Vector Index (V2) ---\n");

  try {
    // Load metadata
    const metaRaw = await fs.readFile(META_PATH, "utf-8");
    const parsed = JSON.parse(metaRaw);
    metadata = parsed.metadata;
    totalProblems = parsed.count;

    // Load HNSW index from binary
    hnswIndex = new HierarchicalNSW("cosine", EMBEDDING_DIM);
    hnswIndex.readIndex(INDEX_PATH, totalProblems);

    // Warm up the embedding model (load weights into memory)
    console.log("🤖 Warming up embedding model...");
    await embed("warmup query to pre-load model weights");

    isReady = true;
    console.log(`\n✅ Ready: ${totalProblems} problems indexed at ${EMBEDDING_DIM} dims`);
    console.log(`   Model: ${MODEL_DISPLAY_NAME}`);
    console.log(`   Server: http://localhost:${PORT}\n`);
  } catch (error) {
    console.error("❌ ERROR loading vector index:", error.message);
    console.log("👉 Please run 'npm run build-index' first to generate the HNSW index.");
    process.exit(1);
  }
}

// ─────────────────────────────────────────────
// Routes
// ─────────────────────────────────────────────

app.get("/status", (req, res) => {
  res.json({
    ready: isReady,
    problemCount: totalProblems,
    model: MODEL_DISPLAY_NAME,
    dimensions: EMBEDDING_DIM,
    indexType: "HNSW (cosine)",
    version: "2.0.0",
    timestamp: new Date().toISOString(),
  });
});

app.get("/stats", (req, res) => {
  if (!isReady) return res.status(503).json({ error: "Not ready" });
  const platforms = {};
  for (const m of metadata) {
    platforms[m.platform] = (platforms[m.platform] || 0) + 1;
  }
  res.json({
    totalProblems,
    model: MODEL_DISPLAY_NAME,
    dimensions: EMBEDDING_DIM,
    indexType: "HNSW",
    hnswM: 16,
    hnswEfConstruction: 200,
    platforms,
  });
});

app.get("/search", (req, res) => {
  res.status(405).json({
    error: "Method Not Allowed",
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

    const query = rawQuery.trim().slice(0, 500); // guard against huge inputs

    // 1. Embed the query using the same model used at index time
    const queryVector = await embed(query);

    // 2. HNSW approximate nearest-neighbor search
    //    ef = search-time exploration factor (higher = better recall, slower)
    hnswIndex.setEf(Math.max(k * 2, 100));
    const { neighbors, distances } = hnswIndex.searchKnn(Array.from(queryVector), Math.min(k, totalProblems));

    // 3. Convert distances to similarity scores
    //    hnswlib cosine distance = 1 - cosine_similarity
    //    So: similarity = 1 - distance
    const results = neighbors.map((idx, i) => {
      const m = metadata[idx];
      const similarity = Math.max(0, 1 - distances[i]);
      return {
        title: m.title,
        url: m.url,
        platform: m.platform,
        excerpt: m.excerpt,
        score: similarity.toFixed(4),
        semanticScore: (similarity * 100).toFixed(1),
      };
    }).filter(r => parseFloat(r.score) > 0.1); // filter very weak matches

    const latencyMs = Date.now() - queryStart;

    res.json({
      results,
      meta: {
        query,
        count: results.length,
        latencyMs,
        model: MODEL_DISPLAY_NAME,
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