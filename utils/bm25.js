/**
 * utils/bm25.js
 *
 * Pure-JS in-memory BM25 inverted index with field weighting:
 *   - Title tokens:            3× weight (great for exact problem name search)
 *   - Tag tokens:              2.2× weight (great for "dp", "segment tree", "1800 dp")
 *   - Platform/diff/rating:    1.5× weight
 *   - Excerpt tokens:          1× weight
 *
 * Paired with VectorIndex via Reciprocal Rank Fusion (RRF) for hybrid search.
 */

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "in", "on", "at", "to", "for",
  "of", "with", "by", "from", "is", "are", "was", "were", "be", "been",
  "being", "have", "has", "had", "do", "does", "did", "will", "would",
  "can", "could", "should", "may", "might", "that", "this", "these",
  "those", "it", "its", "as", "if", "then", "than", "so", "not", "no",
  "you", "your", "we", "they", "their", "given", "find", "return",
  "print", "output", "input", "integer", "integers", "number", "numbers",
  "line", "lines", "contains", "contain", "each", "first", "second",
  "single", "test", "case", "cases", "problem",
]);

/**
 * Lightweight tokenizer preserving meaningful programming terms/numbers.
 */
function tokenize(text = "") {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9+#\-]+/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
}

export class BM25Index {
  /**
   * @param {object[]} metadata — array of problem metadata objects
   * @param {{ k1?: number, b?: number }} [opts]
   */
  constructor(metadata, { k1 = 1.5, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    this.N = metadata.length;
    this.docLengths = new Float32Array(this.N);
    this.postings = new Map(); // term -> Array<[docIdx, weightedTf]>

    let totalLen = 0;

    for (let i = 0; i < this.N; i++) {
      const m = metadata[i];
      const tfMap = new Map();

      const addTokens = (tokens, weight) => {
        for (const tok of tokens) {
          tfMap.set(tok, (tfMap.get(tok) || 0) + weight);
        }
      };

      // Weighted fields: title (3x), tags (2.2x), platform/difficulty/rating (1.5x), excerpt (1x)
      addTokens(tokenize(m.title), 3);
      if (Array.isArray(m.tags) && m.tags.length > 0) {
        addTokens(tokenize(m.tags.join(" ")), 2.2);
      }
      if (m.difficulty) addTokens([m.difficulty.toLowerCase()], 1.5);
      if (m.rating) addTokens([String(m.rating)], 1.5);
      if (m.platform) addTokens([m.platform.toLowerCase()], 1);
      addTokens(tokenize(m.excerpt), 1);

      let docLen = 0;
      for (const [term, tf] of tfMap.entries()) {
        docLen += tf;
        let list = this.postings.get(term);
        if (!list) {
          list = [];
          this.postings.set(term, list);
        }
        list.push([i, tf]);
      }

      this.docLengths[i] = docLen;
      totalLen += docLen;
    }

    this.avgDocLen = this.N > 0 ? totalLen / this.N : 1;
    this.idf = new Map();
    for (const [term, list] of this.postings.entries()) {
      const df = list.length;
      this.idf.set(term, Math.log(1 + (this.N - df + 0.5) / (df + 0.5)));
    }
  }

  /**
   * Return top-k BM25 hits: { index, score }[].
   */
  search(query, k = 100) {
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];

    const scores = new Map();
    const { k1, b, avgDocLen, docLengths } = this;

    for (const term of terms) {
      const list = this.postings.get(term);
      if (!list) continue;
      const termIdf = this.idf.get(term);

      for (let p = 0; p < list.length; p++) {
        const [docIdx, tf] = list[p];
        const denom = tf + k1 * (1 - b + b * (docLengths[docIdx] / avgDocLen));
        const contrib = termIdf * ((tf * (k1 + 1)) / denom);
        scores.set(docIdx, (scores.get(docIdx) || 0) + contrib);
      }
    }

    if (scores.size === 0) return [];

    return Array.from(scores.entries())
      .map(([index, score]) => ({ index, score }))
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

/**
 * Reciprocal Rank Fusion (RRF) combining ranked lists from dense vector
 * search and sparse BM25 keyword search.
 *
 * RRF score(d) = sum_r( weight_r / (rrfK + rank_r(d)) )
 *
 * @param {Array<{ index: number, score: number }>} vectorHits
 * @param {Array<{ index: number, score: number }>} bm25Hits
 * @param {object} [opts]
 * @returns {Array<{ index: number, rrfScore: number, vectorScore: number, bm25Score: number }>}
 */
export function fuseRRF(
  vectorHits,
  bm25Hits,
  { rrfK = 60, vectorWeight = 1.0, bm25Weight = 0.85, limit = 120 } = {}
) {
  const fused = new Map();

  for (let i = 0; i < vectorHits.length; i++) {
    const h = vectorHits[i];
    fused.set(h.index, {
      index: h.index,
      rrfScore: vectorWeight / (rrfK + i + 1),
      vectorScore: h.score,
      bm25Score: 0,
    });
  }

  for (let i = 0; i < bm25Hits.length; i++) {
    const h = bm25Hits[i];
    const existing = fused.get(h.index);
    const add = bm25Weight / (rrfK + i + 1);
    if (existing) {
      existing.rrfScore += add;
      existing.bm25Score = h.score;
    } else {
      fused.set(h.index, {
        index: h.index,
        rrfScore: add,
        vectorScore: 0,
        bm25Score: h.score,
      });
    }
  }

  return Array.from(fused.values())
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, limit);
}
