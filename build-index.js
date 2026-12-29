/**
 * build-index.js (V3 — Supports Full & Incremental Indexing)
 *
 * Modes:
 *   npm run build-index              -> full rebuild of vectors.bin + metadata.json
 *   npm run build-index:incremental  -> embeds ONLY new URLs not yet in metadata.json
 *                                       and appends them (takes seconds instead of 20m!)
 */

import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { embedBatch, EMBEDDING_DIM } from "./utils/embed.js";
import { saveIndex, loadIndex } from "./utils/vectorStore.js";
import {
  cleanExcerpt,
  cleanTitle,
  detectPlatform,
  isEnglishProblem,
  normalizeTags,
  ratingToDifficulty,
  leetcodeDifficultyToRating,
} from "./utils/textClean.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BATCH_SIZE = 32;
const INDEX_DIR = path.join(__dirname, "corpus", "vector-index");
const DATA_PATH = path.join(__dirname, "corpus", "all-problems.json");
const INCREMENTAL = process.argv.includes("--incremental");

function buildEmbedText(problem) {
  const title = problem.title || "";
  const tags = Array.isArray(problem.tags) ? problem.tags.join(" ") : "";
  const desc = cleanExcerpt(problem.description || "", title, 700);
  // Title repeated 2× + tags give stronger semantic alignment
  return `${title} ${title} ${tags} ${desc}`.trim();
}

function buildMetaEntry(problem, id) {
  const platform = detectPlatform(problem.url);
  const difficulty = problem.difficulty || ratingToDifficulty(problem.rating) || null;
  const rating = typeof problem.rating === "number"
    ? problem.rating
    : (platform === "LeetCode" ? leetcodeDifficultyToRating(difficulty) : null);

  return {
    id,
    title: cleanTitle(problem.title),
    url: problem.url,
    platform,
    excerpt: cleanExcerpt(problem.description || "", problem.title, 220),
    rating,
    difficulty,
    tags: normalizeTags(problem.tags || []),
    acRate: problem.acRate ?? null,
    solvedCount: problem.solvedCount ?? null,
  };
}

async function buildVectorIndex() {
  console.log("\n╔══════════════════════════════════════════════╗");
  console.log(`║  DSA Search V3 — ${INCREMENTAL ? "Incremental" : "Full Rebuild"} Vector Index  ║`);
  console.log("╚══════════════════════════════════════════════╝\n");

  const startTime = Date.now();
  const problems = JSON.parse(await fs.readFile(DATA_PATH, "utf-8"));
  console.log(`📂 Loaded corpus: ${problems.length} problems`);

  if (INCREMENTAL) {
    let existing = null;
    try {
      existing = await loadIndex(INDEX_DIR);
    } catch {
      console.log("⚠️  No existing index found — falling back to full build.\n");
    }

    if (existing) {
      const existingUrls = new Set(existing.metadata.map((m) => m.url));
      const newProblems = problems.filter(
        (p) => p.url && !existingUrls.has(p.url) && isEnglishProblem(p.title, p.description)
      );

      if (newProblems.length === 0) {
        console.log("✅ Index is already up to date — 0 new problems to embed.\n");
        return;
      }

      console.log(`🆕 Found ${newProblems.length} new problems to embed (keeping ${existing.count} existing)\n`);
      const newTexts = newProblems.map(buildEmbedText);
      const newVectors = await embedBatch(newTexts, BATCH_SIZE, (done, total) => {
        const pct = ((done / total) * 100).toFixed(1);
        process.stdout.write(`\r   Progress: ${done}/${total} (${pct}%)   `);
      });
      console.log("\n   ✓ New embeddings generated\n");

      // Combine existing Float32Array vectors + newly embedded vectors
      const combinedVectors = [];
      for (let i = 0; i < existing.count; i++) {
        combinedVectors.push(existing.getVector(i));
      }
      for (const vec of newVectors) {
        combinedVectors.push(vec);
      }

      const combinedMeta = [
        ...existing.metadata,
        ...newProblems.map((p, idx) => buildMetaEntry(p, existing.count + idx)),
      ];

      await saveIndex(combinedVectors, combinedMeta, EMBEDDING_DIM, INDEX_DIR, {
        lastUpdated: new Date().toISOString(),
        version: "3.0.0",
      });

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`✅ Incremental update done in ${elapsed}s — total: ${combinedMeta.length} problems\n`);
      return;
    }
  }

  // Full rebuild
  const texts = problems.map(buildEmbedText);
  const vectors = await embedBatch(texts, BATCH_SIZE, (done, total) => {
    const pct = ((done / total) * 100).toFixed(1);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    process.stdout.write(`\r   Progress: ${done}/${total} (${pct}%) — ${elapsed}s elapsed   `);
  });
  console.log("\n   ✓ All embeddings generated\n");

  const metadata = problems.map((p, i) => buildMetaEntry(p, i));
  await saveIndex(vectors, metadata, EMBEDDING_DIM, INDEX_DIR, {
    lastUpdated: new Date().toISOString(),
    version: "3.0.0",
  });

  const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`✅ Full rebuild done in ${totalTime}s — ${problems.length} problems at ${EMBEDDING_DIM} dims\n`);
}

buildVectorIndex().catch((err) => {
  console.error("\n❌ Build failed:", err);
  process.exit(1);
});
