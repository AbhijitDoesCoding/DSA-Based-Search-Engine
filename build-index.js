/**
 * build-index.js  (V2 — Semantic Vector Search)
 *
 * Replaces TF-IDF with:
 *   1. Sentence Transformers (all-MiniLM-L6-v2 via @xenova/transformers)
 *   2. Pure-JS typed-array flat vector index (no native compilation needed)
 *
 * Run once with: npm run build-index
 * Output:
 *   corpus/vector-index/vectors.bin   — packed Float32Array binary
 *   corpus/vector-index/metadata.json — problem metadata for result hydration
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { embedBatch, EMBEDDING_DIM } from "./utils/embed.js";
import { saveIndex } from "./utils/vectorStore.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────

const BATCH_SIZE = 32; // tune down if you hit OOM (use 16 on low-RAM machines)

const INDEX_DIR = path.join(__dirname, "corpus", "vector-index");
const DATA_PATH = path.join(__dirname, "corpus", "all-problems.json");

/**
 * Strip HTML tags from a string.
 * LeetCode descriptions come as raw HTML from GraphQL.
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
 * Title is repeated 2× to give it more semantic weight (same boosting trick as V1).
 * Description is HTML-stripped and truncated to ~512 transformer tokens.
 */
function buildEmbedText(problem) {
  const title = problem.title || "";
  const desc  = stripHtml(problem.description || "").slice(0, 800);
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
  const raw      = await fs.readFile(DATA_PATH, "utf-8");
  const problems = JSON.parse(raw);
  console.log(`   ✓ Loaded ${problems.length} problems\n`);

  // 2. Prepare embedding texts
  console.log("🔤 Preparing embedding texts...");
  const texts = problems.map(buildEmbedText);
  console.log("   ✓ Done\n");

  // 3. Generate embeddings
  console.log(`🤖 Generating ${EMBEDDING_DIM}-dim embeddings...`);
  console.log(`   Model: all-MiniLM-L6-v2 | Batch size: ${BATCH_SIZE}`);
  console.log(`   (First run: downloads ~45MB model to local cache)\n`);

  const vectors = await embedBatch(texts, BATCH_SIZE, (done, total) => {
    const pct     = ((done / total) * 100).toFixed(1);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    const eta     = done > 0
      ? ((Date.now() - startTime) / done * (total - done) / 1000).toFixed(0)
      : "?";
    process.stdout.write(
      `\r   Progress: ${done}/${total} (${pct}%) — ${elapsed}s elapsed, ~${eta}s remaining   `
    );
  });
  console.log("\n   ✓ All embeddings generated\n");

  // 4. Build metadata for result hydration
  console.log("📋 Building metadata...");
  const metadata = problems.map((p, i) => ({
    id:       i,
    title:    p.title,
    url:      p.url,
    platform: detectPlatform(p.url),
    excerpt:  stripHtml(p.description || "").slice(0, 200),
  }));
  console.log("   ✓ Done\n");

  // 5. Save to disk
  console.log("💾 Saving index...");
  await saveIndex(vectors, metadata, EMBEDDING_DIM, INDEX_DIR);
  console.log(`   ✓ vectors.bin + metadata.json → ${INDEX_DIR}\n`);

  const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`✅ Done in ${totalTime}s — ${problems.length} problems at ${EMBEDDING_DIM} dims`);
  console.log(`\n🚀 Run 'npm start' to launch the server\n`);
}

buildVectorIndex().catch(err => {
  console.error("\n❌ Build failed:", err);
  process.exit(1);
});
