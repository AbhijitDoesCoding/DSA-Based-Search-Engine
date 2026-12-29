/**
 * utils/vectorStore.js
 *
 * Pure-JavaScript flat vector index using typed arrays (Float32Array).
 * Zero native compilation — runs anywhere Node.js runs.
 *
 * V3 upgrades:
 *   - Preserves lastUpdated & version in metadata.json
 *   - Supports incremental vector appending without full rebuilds
 *   - Adds getVector(idx) & searchSimilar(idx, k) for zero-cost "Find Similar"
 *   - Adds scoreAll(queryVec) for clean Reciprocal Rank Fusion (RRF) with BM25
 */

import fs from "fs/promises";
import path from "path";

export const VECTOR_FILE = "vectors.bin";
export const META_FILE = "metadata.json";

/**
 * Save all vectors + metadata to disk.
 */
export async function saveIndex(vectors, metadata, dim, dir, extra = {}) {
  await fs.mkdir(dir, { recursive: true });

  const buffer = new Float32Array(vectors.length * dim);
  for (let i = 0; i < vectors.length; i++) {
    buffer.set(vectors[i], i * dim);
  }

  const headerBuf = Buffer.allocUnsafe(8);
  headerBuf.writeUInt32LE(dim, 0);
  headerBuf.writeUInt32LE(vectors.length, 4);

  const floatBuf = Buffer.from(buffer.buffer);
  await fs.writeFile(path.join(dir, VECTOR_FILE), Buffer.concat([headerBuf, floatBuf]));

  await fs.writeFile(
    path.join(dir, META_FILE),
    JSON.stringify({
      dim,
      count: vectors.length,
      lastUpdated: extra.lastUpdated || new Date().toISOString(),
      version: extra.version || "3.0.0",
      metadata,
    })
  );
}

/**
 * Load existing binary vector index + metadata from disk.
 */
export async function loadIndex(dir) {
  const [binBuf, metaRaw] = await Promise.all([
    fs.readFile(path.join(dir, VECTOR_FILE)),
    fs.readFile(path.join(dir, META_FILE), "utf-8"),
  ]);

  const dim = binBuf.readUInt32LE(0);
  const count = binBuf.readUInt32LE(4);

  // Zero-copy Float32Array view skipping the 8-byte header
  const floats = new Float32Array(binBuf.buffer, binBuf.byteOffset + 8, count * dim);
  const parsed = JSON.parse(metaRaw);

  return new VectorIndex(floats, parsed.metadata, dim, count, {
    lastUpdated: parsed.lastUpdated || null,
    version: parsed.version || "2.0.0",
  });
}

/**
 * In-memory flat vector index with loop-unrolled cosine dot product.
 */
export class VectorIndex {
  constructor(vectors, metadata, dim, count, info = {}) {
    this._vectors = vectors;
    this._metadata = metadata;
    this._dim = dim;
    this._count = count;
    this._lastUpdated = info.lastUpdated || null;
    this._version = info.version || "3.0.0";
    this._urlToIndex = new Map();
    for (let i = 0; i < metadata.length; i++) {
      if (metadata[i]?.url) this._urlToIndex.set(metadata[i].url, i);
    }
  }

  get count() { return this._count; }
  get dim() { return this._dim; }
  get lastUpdated() { return this._lastUpdated; }
  get version() { return this._version; }
  get metadata() { return this._metadata; }

  /**
   * Look up a problem's internal index by URL.
   */
  indexOfUrl(url) {
    return this._urlToIndex.has(url) ? this._urlToIndex.get(url) : -1;
  }

  /**
   * Return a zero-copy Float32Array view of stored vector `idx`.
   */
  getVector(idx) {
    const start = idx * this._dim;
    return this._vectors.subarray(start, start + this._dim);
  }

  /**
   * Cosine similarity between two stored vectors (by index).
   */
  similarityBetween(idxA, idxB) {
    const dim = this._dim;
    const vecs = this._vectors;
    const offA = idxA * dim;
    const offB = idxB * dim;
    let dot = 0;
    let j = 0;
    for (; j < dim - 3; j += 4) {
      dot += vecs[offA + j] * vecs[offB + j]
        + vecs[offA + j + 1] * vecs[offB + j + 1]
        + vecs[offA + j + 2] * vecs[offB + j + 2]
        + vecs[offA + j + 3] * vecs[offB + j + 3];
    }
    for (; j < dim; j++) {
      dot += vecs[offA + j] * vecs[offB + j];
    }
    return dot;
  }

  /**
   * Compute dot product of queryVec against every stored vector.
   * Returns a Float32Array of length count.
   */
  scoreAll(queryVec) {
    const vectors = this._vectors;
    const dim = this._dim;
    const count = this._count;
    const scores = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const offset = i * dim;
      let dot = 0;
      let j = 0;
      for (; j < dim - 3; j += 4) {
        dot += queryVec[j] * vectors[offset + j]
          + queryVec[j + 1] * vectors[offset + j + 1]
          + queryVec[j + 2] * vectors[offset + j + 2]
          + queryVec[j + 3] * vectors[offset + j + 3];
      }
      for (; j < dim; j++) {
        dot += queryVec[j] * vectors[offset + j];
      }
      scores[i] = dot;
    }

    return scores;
  }

  /**
   * Top-k semantic search using cosine dot product (L2-normalized vectors).
   * Returns { index, score, meta }[].
   */
  search(queryVec, k = 60, { minScore = 0.05, excludeIndex = -1 } = {}) {
    const scores = this.scoreAll(queryVec);
    const count = this._count;
    const indices = new Int32Array(count);
    for (let i = 0; i < count; i++) indices[i] = i;

    indices.sort((a, b) => scores[b] - scores[a]);

    const results = [];
    for (let i = 0; i < count && results.length < k; i++) {
      const idx = indices[i];
      if (idx === excludeIndex) continue;
      const score = scores[idx];
      if (score <= minScore) break;
      results.push({ index: idx, score, meta: this._metadata[idx] });
    }
    return results;
  }

  /**
   * Zero-cost "Find Similar Problems" using a problem's own stored embedding.
   */
  searchSimilar(targetIdx, k = 12) {
    if (targetIdx < 0 || targetIdx >= this._count) return [];
    const vec = this.getVector(targetIdx);
    return this.search(vec, k, { minScore: 0.1, excludeIndex: targetIdx });
  }
}
