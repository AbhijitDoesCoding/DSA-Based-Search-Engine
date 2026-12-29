/**
 * utils/vectorStore.js
 *
 * Pure-JavaScript flat vector index backed by contiguous Float32Array buffers.
 * Zero native compilation required.
 */

import fs from "fs/promises";
import path from "path";

const VECTOR_FILE = "vectors.bin";
const META_FILE = "metadata.json";

/**
 * Shared 4× loop-unrolled dot product kernel over Float32Array slices.
 */
function dotProductOffset(vecA, offA, vecB, offB, dim) {
  let dot = 0;
  let j = 0;
  for (; j < dim - 3; j += 4) {
    dot += vecA[offA + j] * vecB[offB + j]
      + vecA[offA + j + 1] * vecB[offB + j + 1]
      + vecA[offA + j + 2] * vecB[offB + j + 2]
      + vecA[offA + j + 3] * vecB[offB + j + 3];
  }
  for (; j < dim; j++) {
    dot += vecA[offA + j] * vecB[offB + j];
  }
  return dot;
}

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
 * Load and integrity-check the binary vector index + metadata from disk.
 */
export async function loadIndex(dir) {
  const [binBuf, metaRaw] = await Promise.all([
    fs.readFile(path.join(dir, VECTOR_FILE)),
    fs.readFile(path.join(dir, META_FILE), "utf-8"),
  ]);

  if (binBuf.length < 8) {
    throw new Error("vectors.bin is truncated (missing 8-byte header)");
  }

  const dim = binBuf.readUInt32LE(0);
  const count = binBuf.readUInt32LE(4);
  if (dim === 0 || count === 0) {
    throw new Error(`Invalid vector index header: dim=${dim}, count=${count}`);
  }

  const expectedBytes = 8 + count * dim * 4;
  if (binBuf.length < expectedBytes) {
    throw new Error(`vectors.bin size mismatch: expected >= ${expectedBytes}, got ${binBuf.length}`);
  }

  // Ensure 4-byte alignment before constructing Float32Array view
  const byteOffset = binBuf.byteOffset + 8;
  const floats = (byteOffset % 4 === 0)
    ? new Float32Array(binBuf.buffer, byteOffset, count * dim)
    : new Float32Array(binBuf.subarray(8, expectedBytes).buffer.slice(0));

  const parsed = JSON.parse(metaRaw);
  if (!Array.isArray(parsed.metadata) || parsed.metadata.length !== count) {
    throw new Error(
      `metadata.json count mismatch: expected ${count}, got ${parsed.metadata?.length}`
    );
  }

  return new VectorIndex(floats, parsed.metadata, dim, count, {
    lastUpdated: parsed.lastUpdated || null,
    version: parsed.version || "3.0.0",
  });
}

class VectorIndex {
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

  indexOfUrl(url) {
    return this._urlToIndex.has(url) ? this._urlToIndex.get(url) : -1;
  }

  getVector(idx) {
    const start = idx * this._dim;
    return this._vectors.subarray(start, start + this._dim);
  }

  similarityBetween(idxA, idxB) {
    const dim = this._dim;
    return dotProductOffset(this._vectors, idxA * dim, this._vectors, idxB * dim, dim);
  }

  scoreAll(queryVec) {
    const vectors = this._vectors;
    const dim = this._dim;
    const count = this._count;
    const scores = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      scores[i] = dotProductOffset(queryVec, 0, vectors, i * dim, dim);
    }
    return scores;
  }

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

  searchSimilar(targetIdx, k = 12) {
    if (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= this._count) return [];
    return this.search(this.getVector(targetIdx), k, { minScore: 0.1, excludeIndex: targetIdx });
  }
}
