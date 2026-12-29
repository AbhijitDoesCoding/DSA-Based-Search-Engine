/**
 * eval.js — Retrieval Evaluation Benchmark (V3)
 *
 * Compares 3 retrieval modes across 16 curated DSA search queries:
 *   1. Keyword Only (BM25)
 *   2. Semantic Only (all-MiniLM-L6-v2 Dense Vector)
 *   3. Hybrid (BM25 + Dense Vector fused via Reciprocal Rank Fusion)
 *
 * Metrics:
 *   - Hit@5  (% of queries where a relevant problem is in the top 5)
 *   - Hit@10 (% of queries where a relevant problem is in the top 10)
 *   - MRR@10 (Mean Reciprocal Rank)
 *   - Avg search latency (ms, excluding model warmup)
 *
 * A result is judged relevant if its title/tags/excerpt satisfy the query's
 * ground-truth relevance check (exact titles or required canonical concept).
 *
 * Run with: npm run eval
 */

import path from "path";
import { fileURLToPath } from "url";
import { loadIndex } from "./utils/vectorStore.js";
import { BM25Index, fuseRRF } from "./utils/bm25.js";
import { embed } from "./utils/embed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_DIR = path.join(__dirname, "corpus", "vector-index");

const hasTag = (m, tags) => (m.tags || []).some((t) => tags.includes(t.toLowerCase()));
const hasText = (m, re) => re.test(`${m.title} ${m.excerpt}`);

const EVAL_QUERIES = [
  { q: "Two Sum", relevant: (m) => /^two sum$/i.test(m.title) },
  { q: "find shortest path weighted graph", relevant: (m) => hasTag(m, ["shortest paths", "shortest path", "graph"]) && hasText(m, /shortest|dijkstra|distance/i) },
  { q: "longest increasing subsequence", relevant: (m) => hasText(m, /longest.*increasing.*subsequence|\blis\b/i) },
  { q: "range sum query update segment tree", relevant: (m) => hasTag(m, ["segment tree", "binary indexed tree"]) || hasText(m, /range sum|segment tree|fenwick/i) },
  { q: "detect cycle in linked list", relevant: (m) => hasText(m, /cycle.*linked list|linked list.*cycle/i) },
  { q: "knapsack maximize value weight capacity", relevant: (m) => hasText(m, /knapsack|weight.*value|capacity/i) && hasTag(m, ["dp", "dynamic programming"]) },
  { q: "minimum spanning tree connect all cities", relevant: (m) => hasTag(m, ["union find", "dsu", "minimum spanning tree"]) || hasText(m, /spanning tree|connect all|minimum cost.*connect/i) },
  { q: "LRU cache design", relevant: (m) => hasText(m, /lru cache/i) },
  { q: "sliding window maximum subarray", relevant: (m) => hasTag(m, ["sliding window"]) || hasText(m, /sliding window.*max|subarray.*maximum/i) },
  { q: "topological sort course prerequisites", relevant: (m) => hasTag(m, ["topological sort"]) || hasText(m, /course schedule|prerequisite|topological/i) },
  { q: "palindrome partitioning dynamic programming", relevant: (m) => hasText(m, /palindrom.*partition/i) },
  { q: "binary search on answer minimize maximum", relevant: (m) => hasTag(m, ["binary search"]) && hasText(m, /minimize.*max|maximize.*min|minimum possible/i) },
  { q: "merge overlapping intervals", relevant: (m) => hasText(m, /merge intervals|overlapping intervals/i) },
  { q: "lowest common ancestor binary tree", relevant: (m) => hasText(m, /lowest common ancestor|\blca\b/i) },
  { q: "coin change minimum number of coins", relevant: (m) => hasText(m, /coin change|fewest number of coins|minimum.*coins/i) },
  { q: "1800 dp trees", relevant: (m) => m.platform === "Codeforces" && m.rating === 1800 && hasTag(m, ["dp"]) && hasTag(m, ["trees"]) },
];

function scoreMode(hits, metadata, isRelevant) {
  let firstRank = 0;
  for (let i = 0; i < Math.min(10, hits.length); i++) {
    if (isRelevant(metadata[hits[i].index])) {
      firstRank = i + 1;
      break;
    }
  }
  return {
    hit5: firstRank > 0 && firstRank <= 5 ? 1 : 0,
    hit10: firstRank > 0 ? 1 : 0,
    rr: firstRank > 0 ? 1 / firstRank : 0,
  };
}

async function main() {
  console.log("\n📊 DSA Search V3 — Retrieval Benchmark (BM25 vs Vector vs Hybrid)\n");

  const vectorIndex = await loadIndex(INDEX_DIR);
  const bm25Index = new BM25Index(vectorIndex.metadata);
  await embed("warmup");

  const stats = {
    bm25: { hit5: 0, hit10: 0, rr: 0, ms: 0 },
    vector: { hit5: 0, hit10: 0, rr: 0, ms: 0 },
    hybrid: { hit5: 0, hit10: 0, rr: 0, ms: 0 },
  };

  for (const item of EVAL_QUERIES) {
    // 1. BM25
    let t0 = performance.now();
    const bm25Hits = bm25Index.search(item.q, 100);
    stats.bm25.ms += performance.now() - t0;
    const sB = scoreMode(bm25Hits, vectorIndex.metadata, item.relevant);
    stats.bm25.hit5 += sB.hit5;
    stats.bm25.hit10 += sB.hit10;
    stats.bm25.rr += sB.rr;

    // 2. Vector
    t0 = performance.now();
    const qVec = await embed(item.q);
    const vecHits = vectorIndex.search(qVec, 100);
    stats.vector.ms += performance.now() - t0;
    const sV = scoreMode(vecHits, vectorIndex.metadata, item.relevant);
    stats.vector.hit5 += sV.hit5;
    stats.vector.hit10 += sV.hit10;
    stats.vector.rr += sV.rr;

    // 3. Hybrid (RRF)
    t0 = performance.now();
    const fusedHits = fuseRRF(vecHits, bm25Hits, { limit: 100 });
    stats.hybrid.ms += performance.now() - t0;
    const sH = scoreMode(fusedHits, vectorIndex.metadata, item.relevant);
    stats.hybrid.hit5 += sH.hit5;
    stats.hybrid.hit10 += sH.hit10;
    stats.hybrid.rr += sH.rr;

    console.log(
      `  ${item.q.padEnd(42)} | BM25:${sB.rr.toFixed(2)}  Vec:${sV.rr.toFixed(2)}  Hybrid:${sH.rr.toFixed(2)}`
    );
  }

  const n = EVAL_QUERIES.length;
  console.log("\n| Method | Hit@5 | Hit@10 | MRR@10 | Avg Query Latency |");
  console.log("|---|---:|---:|---:|---:|");
  for (const [label, key, note] of [
    ["BM25 (Keyword)", "bm25", ""],
    ["Vector (all-MiniLM-L6-v2)", "vector", " (incl. embed)"],
    ["Hybrid (BM25 + Vector RRF)", "hybrid", " (fuse only)"],
  ]) {
    const s = stats[key];
    console.log(
      `| ${label} | ${((s.hit5 / n) * 100).toFixed(1)}% | ${((s.hit10 / n) * 100).toFixed(1)}% | ${(s.rr / n).toFixed(3)} | ${(s.ms / n).toFixed(1)}ms${note} |`
    );
  }
  console.log("");
}

main().catch((err) => {
  console.error("❌ Eval failed:", err);
  process.exit(1);
});
