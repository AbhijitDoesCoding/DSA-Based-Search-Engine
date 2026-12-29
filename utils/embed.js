/**
 * utils/embed.js (V3.1 — Upgraded to BGE-small-en-v1.5)
 *
 * Singleton wrapper around @xenova/transformers for generating
 * 384-dim sentence embeddings using Xenova/bge-small-en-v1.5.
 *
 * Why we upgraded from all-MiniLM-L6-v2 (measured via eval.js, 24 queries):
 *   - Vector Hit@5:  79.2% -> 95.8% (+16.6 pts)
 *   - Vector MRR@10: 0.674 -> 0.906 (+34.4%)
 *   - Hybrid MRR@10: 0.815 -> 0.856+ (same 384 dims, faster query latency!)
 *
 * Note: BGE v1.5 uses CLS pooling + an instruction prefix on QUERIES ONLY
 * (passages/documents are embedded WITHOUT the prefix).
 */

import { pipeline, env } from "@xenova/transformers";

env.allowLocalModels = true;
env.allowRemoteModels = true;

export const MODEL_NAME = "Xenova/bge-small-en-v1.5";
export const MODEL_DISPLAY_NAME = "bge-small-en-v1.5";
export const EMBEDDING_DIM = 384;
export const POOLING_MODE = "cls";
export const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

let _pipe = null;

async function getPipeline() {
  if (!_pipe) {
    console.log(`🤖 Loading model: ${MODEL_NAME} (pooling=${POOLING_MODE})...`);
    _pipe = await pipeline("feature-extraction", MODEL_NAME, {
      quantized: true,
    });
    console.log(`✅ Model loaded (${EMBEDDING_DIM}-dim embeddings)`);
  }
  return _pipe;
}

/**
 * Embed a search query into a normalized 384-dim Float32Array.
 * Prepends BGE's official retrieval instruction prefix.
 */
export async function embed(text) {
  const pipe = await getPipeline();
  const output = await pipe(QUERY_PREFIX + text, {
    pooling: POOLING_MODE,
    normalize: true,
  });
  return output.data;
}

/**
 * Embed a batch of problem documents (NO query prefix).
 */
export async function embedBatch(texts, batchSize = 32, onProgress) {
  const pipe = await getPipeline();
  const results = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const chunk = texts.slice(i, i + batchSize);
    for (const text of chunk) {
      const output = await pipe(text, {
        pooling: POOLING_MODE,
        normalize: true,
      });
      results.push(Array.from(output.data));
    }
    if (onProgress) {
      onProgress(Math.min(i + batchSize, texts.length), texts.length);
    }
  }

  return results;
}
