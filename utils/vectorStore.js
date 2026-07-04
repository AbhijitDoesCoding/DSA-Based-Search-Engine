/**
 * utils/vectorStore.js
 *
 * A pure-JavaScript flat vector index using typed arrays.
 * No native compilation required — works on any platform.
 *
 * How it works:
 *   - Stores all embedding vectors in a single flat Float32Array
 *     laid out as: [vec0_dim0, vec0_dim1, ..., vec0_dimN, vec1_dim0, ...]
 *   - At query time, computes dot product of query vs every stored vector
 *     (L2-normalized vectors → dot product = cosine similarity)
 *   - Returns top-k results using a partial sort
 *
 * Why this is fast:
 *   - Float32Array is laid out contiguously in memory (cache-friendly)
 *   - V8's JIT compiler optimizes typed array loops very aggressively
 *   - For 8k × 384 dims: ~3.2M multiplications → ~5-15ms per query
 *
 * For production at 100k+ vectors, swap this for:
 *   - Pinecone: replace search() with index.query({ vector, topK: k })
 *   - Qdrant:   replace search() with client.search(collectionName, { vector, limit: k })
 *   - FAISS:    replace search() with faissIndex.search(queryVec, k)
 *
 * The embedding model and scoring logic remain identical.
 */

import fs from "fs/promises";
import path from "path";

export const VECTOR_FILE = "vectors.bin";
export const META_FILE = "metadata.json";

/**
 * Save all vectors + metadata to disk.
 *
 * @param {number[][]} vectors   — array of dim-length float arrays
 * @param {object[]}  metadata  — parallel array of metadata objects
 * @param {number}    dim       — embedding dimension
 * @param {string}    dir       — output directory path
 */
export async function saveIndex(vectors, metadata, dim, dir) {
  await fs.mkdir(dir, { recursive: true });

  // Pack all vectors into a single Float32Array buffer
  const buffer = new Float32Array(vectors.length * dim);
  for (let i = 0; i < vectors.length; i++) {
    buffer.set(vectors[i], i * dim);
  }

  // Write binary: 4-byte header (dim), 4-byte header (count), then raw floats
  const headerBuf = Buffer.allocUnsafe(8);
  headerBuf.writeUInt32LE(dim, 0);
  headerBuf.writeUInt32LE(vectors.length, 4);

  const floatBuf = Buffer.from(buffer.buffer);
  await fs.writeFile(path.join(dir, VECTOR_FILE), Buffer.concat([headerBuf, floatBuf]));

  // Write metadata as compact JSON
  await fs.writeFile(
    path.join(dir, META_FILE),
    JSON.stringify({ dim, count: vectors.length, metadata })
  );
}

/**
 * Load the vector index from disk.
 * Returns a VectorIndex instance ready for .search()
 *
 * @param {string} dir — directory containing vectors.bin + metadata.json
 * @returns {Promise<VectorIndex>}
 */
export async function loadIndex(dir) {
  const [binBuf, metaRaw] = await Promise.all([
    fs.readFile(path.join(dir, VECTOR_FILE)),
    fs.readFile(path.join(dir, META_FILE), "utf-8"),
  ]);

  const dim   = binBuf.readUInt32LE(0);
  const count = binBuf.readUInt32LE(4);

  // Wrap the buffer (skip 8-byte header) in a Float32Array — zero-copy view
  const floats = new Float32Array(binBuf.buffer, binBuf.byteOffset + 8, count * dim);
  const { metadata } = JSON.parse(metaRaw);

  return new VectorIndex(floats, metadata, dim, count);
}

/**
 * In-memory vector index with typed-array cosine search.
 */
export class VectorIndex {
  /**
   * @param {Float32Array} vectors  — flat [count × dim] buffer
   * @param {object[]}     metadata — parallel metadata array
   * @param {number}       dim      — embedding dimension
   * @param {number}       count    — number of vectors
   */
  constructor(vectors, metadata, dim, count) {
    this._vectors  = vectors;
    this._metadata = metadata;
    this._dim      = dim;
    this._count    = count;
  }

  get count() { return this._count; }
  get dim()   { return this._dim; }

  /**
   * Find top-k most similar vectors to the query using dot product.
   * (Works correctly because all stored vectors are L2-normalized.)
   *
   * @param {Float32Array|number[]} queryVec — must be L2-normalized, length = dim
   * @param {number} k — number of results to return
   * @returns {{ score: number, meta: object }[]} — sorted descending by score
   */
  search(queryVec, k = 60) {
    const vectors = this._vectors;
    const dim     = this._dim;
    const count   = this._count;

    // Scores array — avoid allocating objects in the hot loop
    const scores = new Float32Array(count);

    // Compute dot product for every stored vector
    for (let i = 0; i < count; i++) {
      const offset = i * dim;
      let dot = 0;
      // Unrolled by 4 for better JIT performance
      let j = 0;
      for (; j < dim - 3; j += 4) {
        dot += queryVec[j]     * vectors[offset + j]
             + queryVec[j + 1] * vectors[offset + j + 1]
             + queryVec[j + 2] * vectors[offset + j + 2]
             + queryVec[j + 3] * vectors[offset + j + 3];
      }
      for (; j < dim; j++) {
        dot += queryVec[j] * vectors[offset + j];
      }
      scores[i] = dot;
    }

    // Partial sort: find top-k without sorting everything
    // Build an index array, then partial-select top-k
    const indices = Array.from({ length: count }, (_, i) => i);

    // Introselect-inspired: if k is small relative to count, use a min-heap approach
    const topK = Math.min(k, count);

    // For our scale (8k), a full sort is fast enough (~0.2ms)
    indices.sort((a, b) => scores[b] - scores[a]);

    const results = [];
    for (let i = 0; i < topK; i++) {
      const idx   = indices[i];
      const score = scores[idx];
      if (score <= 0.05) break; // skip near-zero similarity
      results.push({
        score,
        meta: this._metadata[idx],
      });
    }

    return results;
  }
}
