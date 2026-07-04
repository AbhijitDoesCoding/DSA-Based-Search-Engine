/**
 * build-index.js  (V2 — Semantic Vector Search)
 * 
 * Replaces TF-IDF with:
 *   1. Sentence Transformers (all-MiniLM-L6-v2 via @xenova/transformers)
 *   2. HNSW vector index (hnswlib-node) — same algorithm used by Pinecone/Qdrant internally
 * 
 * Run once with: npm run build-index
 * Output:
 *   corpus/vector-index/hnsw.index   — binary HNSW index
 *   corpus/vector-index/metadata.json — problem metadata for result hydration
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { HierarchicalNSW } from "hnswlib-node";
import { embedBatch, EMBEDDING_DIM } from "./utils/embed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────
const BATCH_SIZE = 32;           // embeddings per batch (tune for your RAM)
const HNSW_M = 16;               // HNSW M parameter — controls graph connectivity
const HNSW_EF_CONSTRUCTION = 200; // HNSW build quality (higher = better recall, slower build)

const INDEX_DIR   = path.join(__dirname, "corpus", "vector-index");
const INDEX_PATH  = path.join(INDEX_DIR, "hnsw.index");
const META_PATH   = path.join(INDEX_DIR, "metadata.json");
const DATA_PATH   = path.join(__dirname, "corpus", "all-problems.json");

/**
 * Strips HTML tags from a string (LeetCode descriptions come as raw HTML)
 */
function stripHtml(html = "") {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Detect the platform from the problem URL
 */
function detectPlatform(url = "") {
  if (url.includes("leetcode.com"))   return "LeetCode";
  if (url.includes("codeforces.com")) return "Codeforces";
  if (url.includes("atcoder.jp"))     return "AtCoder";
  if (url.includes("cses.fi"))        return "CSES";
  return "Other";
}

/**
 * Build a rich embedding string for a problem.
 * Title is repeated twice to give it more semantic weight.
 * Description is cleaned and truncated (transformer max token limit ~512).
 */
function buildEmbedText(problem) {
  const title = problem.title || "";
  const rawDesc = problem.description || "";
  const desc = stripHtml(rawDesc).slice(0, 800); // ~512 tokens
  // Title × 2 for boosting, then description
  return `${title} ${title} ${desc}`.trim();
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

async function buildVectorIndex() {
  console.log("\n╔══════════════════════════════════════════╗");
  console.log("║  DSA Search V2 — Building Vector Index  ║");
  console.log("╚══════════════════════════════════════════╝\n");

  const startTime = Date.now();

  // 1. Load problems
  console.log("📂 Loading corpus...");
  const raw = await fs.readFile(DATA_PATH, "utf-8");
  const problems = JSON.parse(raw);
  console.log(`   ✓ Loaded ${problems.length} problems\n`);

  // 2. Prepare text strings for embedding
  console.log("🔤 Preparing embedding texts...");
  const texts = problems.map(buildEmbedText);
  console.log("   ✓ Texts prepared\n");

  // 3. Generate embeddings in batches
  console.log(`🤖 Generating ${EMBEDDING_DIM}-dim embeddings (this takes ~10-20 min on CPU)...`);
  console.log(`   Model: all-MiniLM-L6-v2 | Batch size: ${BATCH_SIZE}\n`);

  const vectors = await embedBatch(texts, BATCH_SIZE, (done, total) => {
    const pct = ((done / total) * 100).toFixed(1);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    const eta = done > 0 ? ((Date.now() - startTime) / done * (total - done) / 1000).toFixed(0) : "?";
    process.stdout.write(`\r   Progress: ${done}/${total} (${pct}%) — ${elapsed}s elapsed, ~${eta}s remaining   `);
  });
  console.log("\n   ✓ All embeddings generated\n");

  // 4. Build HNSW index
  console.log("🗂️  Building HNSW index...");
  console.log(`   M=${HNSW_M}, ef_construction=${HNSW_EF_CONSTRUCTION}`);

  const index = new HierarchicalNSW("cosine", EMBEDDING_DIM);
  index.initIndex(problems.length, HNSW_M, HNSW_EF_CONSTRUCTION);

  for (let i = 0; i < vectors.length; i++) {
    index.addPoint(vectors[i], i);
  }
  console.log("   ✓ HNSW index built\n");

  // 5. Save index + metadata
  await fs.mkdir(INDEX_DIR, { recursive: true });

  console.log("💾 Saving index to disk...");
  index.writeIndex(INDEX_PATH);
  console.log(`   ✓ HNSW index → ${INDEX_PATH}`);

  // Build metadata (strip description to save space — we embed it, don't need to store it raw)
  const metadata = problems.map((p, i) => ({
    id: i,
    title: p.title,
    url: p.url,
    platform: detectPlatform(p.url),
    // Keep a short excerpt for display
    excerpt: stripHtml(p.description || "").slice(0, 200),
  }));

  await fs.writeFile(META_PATH, JSON.stringify({ metadata, dim: EMBEDDING_DIM, count: problems.length }));
  console.log(`   ✓ Metadata   → ${META_PATH}`);

  const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`\n✅ Done in ${totalTime}s`);
  console.log(`   ${problems.length} problems indexed at ${EMBEDDING_DIM} dimensions`);
  console.log(`\n🚀 Run 'npm start' to launch the server\n`);
}

buildVectorIndex().catch(err => {
  console.error("\n❌ Build failed:", err);
  process.exit(1);
});
