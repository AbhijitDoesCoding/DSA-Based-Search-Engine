/**
 * eval.js — Retrieval & Embedding Model Bake-Off Benchmark (V3.1)
 *
 * Compares BM25 vs Dense Vector vs Hybrid (RRF) across 24 curated DSA queries:
 *   - Exact titles
 *   - Rated/tagged queries ("1800 dp trees")
 *   - Hard paraphrase/conceptual queries (where embedding quality matters most)
 *
 * Optional flags:
 *   --dir=<indexDir>         (default: corpus/vector-index)
 *   --model=<hfModelId>      (default: Xenova/all-MiniLM-L6-v2)
 *   --pooling=<mean|cls>     (default: mean)
 *   --query-prefix=<prefix>  (default: "")
 *
 * Run with: npm run eval
 */

import path from "path";
import { fileURLToPath } from "url";
import { pipeline } from "@xenova/transformers";
import { loadIndex } from "./utils/vectorStore.js";
import { BM25Index, fuseRRF } from "./utils/bm25.js";
import {
  MODEL_NAME as DEFAULT_MODEL,
  POOLING_MODE as DEFAULT_POOLING,
  QUERY_PREFIX as DEFAULT_PREFIX,
} from "./utils/embed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getArg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const INDEX_DIR = path.resolve(getArg("dir", path.join(__dirname, "corpus", "vector-index")));
const MODEL_NAME = getArg("model", DEFAULT_MODEL);
const POOLING = getArg("pooling", DEFAULT_POOLING);
const QUERY_PREFIX = getArg("query-prefix", DEFAULT_PREFIX);

const hasTag = (m, tags) => (m.tags || []).some((t) => tags.includes(t.toLowerCase()));
const hasText = (m, re) => re.test(`${m.title} ${m.excerpt}`);

const EVAL_QUERIES = [
  // Exact / classic problems
  { q: "Two Sum", relevant: (m) => /^two sum$/i.test(m.title) },
  { q: "LRU cache design", relevant: (m) => hasText(m, /lru cache/i) },
  { q: "merge overlapping intervals", relevant: (m) => hasText(m, /merge intervals|overlapping intervals/i) },
  { q: "detect cycle in linked list", relevant: (m) => hasText(m, /cycle.*linked list|linked list.*cycle/i) },
  { q: "longest increasing subsequence", relevant: (m) => hasText(m, /longest.*increasing.*subsequence|\blis\b/i) },
  { q: "lowest common ancestor binary tree", relevant: (m) => hasText(m, /lowest common ancestor|\blca\b/i) },
  { q: "coin change minimum number of coins", relevant: (m) => hasText(m, /coin change|fewest number of coins|minimum.*coins/i) },
  { q: "palindrome partitioning dynamic programming", relevant: (m) => hasText(m, /palindrom.*partition/i) },

  // Rated / tag queries
  { q: "1800 dp trees", relevant: (m) => m.platform === "Codeforces" && m.rating === 1800 && hasTag(m, ["dp"]) && hasTag(m, ["trees"]) },
  { q: "range sum query update segment tree", relevant: (m) => hasTag(m, ["segment tree", "binary indexed tree"]) || hasText(m, /range sum|segment tree|fenwick/i) },
  { q: "sliding window maximum subarray", relevant: (m) => hasTag(m, ["sliding window"]) || hasText(m, /sliding window.*max|subarray.*maximum/i) },
  { q: "topological sort course prerequisites", relevant: (m) => hasTag(m, ["topological sort"]) || hasText(m, /course schedule|prerequisite|topological/i) },
  { q: "binary search on answer minimize maximum", relevant: (m) => hasTag(m, ["binary search"]) && hasText(m, /minimize.*max|maximize.*min|minimum possible/i) },
  { q: "find shortest path weighted graph", relevant: (m) => hasTag(m, ["shortest paths", "shortest path", "graph"]) && hasText(m, /shortest|dijkstra|distance/i) },
  { q: "knapsack maximize value weight capacity", relevant: (m) => hasText(m, /knapsack|weight.*value|capacity/i) && hasTag(m, ["dp", "dynamic programming"]) },
  { q: "minimum spanning tree connect all cities", relevant: (m) => hasTag(m, ["union find", "dsu", "minimum spanning tree"]) || hasText(m, /spanning tree|connect all|minimum cost.*connect/i) },

  // Harder conceptual / paraphrase queries
  { q: "group elements into connected components dynamically", relevant: (m) => hasTag(m, ["union find", "dsu", "disjoint set"]) },
  { q: "schedule meetings in rooms without overlap", relevant: (m) => hasText(m, /meeting|interval|schedule/i) && hasTag(m, ["greedy", "sorting", "heap (priority queue)", "two pointers"]) },
  { q: "count ways to climb stairs or reach top step", relevant: (m) => hasText(m, /stair|step.*top|reach.*end/i) && hasTag(m, ["dp", "dynamic programming"]) },
  { q: "find next greater element to the right using stack", relevant: (m) => hasTag(m, ["monotonic stack", "stack"]) && hasText(m, /greater|next|warmer|span/i) },
  { q: "match nested opening and closing brackets", relevant: (m) => hasText(m, /parenthes|bracket|valid/i) && hasTag(m, ["stack"]) },
  { q: "prefix matching autocomplete dictionary lookup", relevant: (m) => hasTag(m, ["trie"]) || hasText(m, /prefix|trie|autocomplete|dictionary/i) },
  { q: "count pairs in array summing to target value", relevant: (m) => hasText(m, /two sum|pair.*sum|sum.*equal|k-sum/i) },
  { q: "two strings minimum edits transform one to another", relevant: (m) => hasText(m, /edit distance|convert word|transform|operations.*equal/i) && hasTag(m, ["dp", "dynamic programming"]) },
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
  console.log(`\n📊 DSA Search V3.1 Benchmark — ${MODEL_NAME} (pooling=${POOLING})`);
  console.log(`   Index: ${INDEX_DIR}\n`);

  const vectorIndex = await loadIndex(INDEX_DIR);
  const bm25Index = new BM25Index(vectorIndex.metadata);

  const pipe = await pipeline("feature-extraction", MODEL_NAME, { quantized: true });
  const embedQuery = async (q) => {
    const out = await pipe(QUERY_PREFIX + q, { pooling: POOLING, normalize: true });
    return out.data;
  };
  await embedQuery("warmup");

  const stats = {
    bm25: { hit5: 0, hit10: 0, rr: 0, ms: 0 },
    vector: { hit5: 0, hit10: 0, rr: 0, ms: 0 },
    hybrid: { hit5: 0, hit10: 0, rr: 0, ms: 0 },
  };

  for (const item of EVAL_QUERIES) {
    let t0 = performance.now();
    const bm25Hits = bm25Index.search(item.q, 100);
    stats.bm25.ms += performance.now() - t0;
    const sB = scoreMode(bm25Hits, vectorIndex.metadata, item.relevant);
    stats.bm25.hit5 += sB.hit5; stats.bm25.hit10 += sB.hit10; stats.bm25.rr += sB.rr;

    t0 = performance.now();
    const qVec = await embedQuery(item.q);
    const vecHits = vectorIndex.search(qVec, 100);
    stats.vector.ms += performance.now() - t0;
    const sV = scoreMode(vecHits, vectorIndex.metadata, item.relevant);
    stats.vector.hit5 += sV.hit5; stats.vector.hit10 += sV.hit10; stats.vector.rr += sV.rr;

    t0 = performance.now();
    const fusedHits = fuseRRF(vecHits, bm25Hits, { limit: 100 });
    stats.hybrid.ms += performance.now() - t0;
    const sH = scoreMode(fusedHits, vectorIndex.metadata, item.relevant);
    stats.hybrid.hit5 += sH.hit5; stats.hybrid.hit10 += sH.hit10; stats.hybrid.rr += sH.rr;

    console.log(
      `  ${item.q.slice(0, 44).padEnd(45)} | B:${sB.rr.toFixed(2)}  V:${sV.rr.toFixed(2)}  H:${sH.rr.toFixed(2)}`
    );
  }

  const n = EVAL_QUERIES.length;
  console.log("\n| Method | Hit@5 | Hit@10 | MRR@10 | Avg Query Latency |");
  console.log("|---|---:|---:|---:|---:|");
  for (const [label, key, note] of [
    ["BM25 (Keyword)", "bm25", ""],
    [`Vector (${MODEL_NAME})`, "vector", " (incl. embed)"],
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
