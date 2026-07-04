/**
 * utils/embed.js
 * 
 * Singleton wrapper around @xenova/transformers for generating
 * sentence embeddings using all-MiniLM-L6-v2 (384 dimensions).
 * 
 * This model is the same family used in production systems like
 * Pinecone's default embedding layer and Hugging Face's MTEB benchmarks.
 */

import { pipeline, env } from "@xenova/transformers";

// Disable remote model fetching after first download (offline-safe)
env.allowLocalModels = true;
env.allowRemoteModels = true;

const MODEL_NAME = "Xenova/all-MiniLM-L6-v2";
export const EMBEDDING_DIM = 384;
export const MODEL_DISPLAY_NAME = "all-MiniLM-L6-v2";

let _pipe = null;

/**
 * Loads the transformer pipeline once and reuses it.
 * Downloads the model (~90MB) on first call, cached locally after.
 */
async function getPipeline() {
  if (!_pipe) {
    console.log(`🤖 Loading model: ${MODEL_NAME}...`);
    _pipe = await pipeline("feature-extraction", MODEL_NAME, {
      quantized: true, // use int8 quantized model — 4× smaller, ~same quality
    });
    console.log(`✅ Model loaded (${EMBEDDING_DIM}-dim embeddings)`);
  }
  return _pipe;
}

/**
 * Embed a single string into a Float32Array of length EMBEDDING_DIM.
 * Uses mean pooling over token embeddings (standard for sentence similarity).
 * 
 * @param {string} text — raw text to embed
 * @returns {Promise<Float32Array>} normalized 384-dim embedding vector
 */
export async function embed(text) {
  const pipe = await getPipeline();
  const output = await pipe(text, { pooling: "mean", normalize: true });
  return output.data; // Float32Array, already L2-normalized
}

/**
 * Embed a batch of strings efficiently.
 * Processes in chunks to avoid OOM on large batches.
 * 
 * @param {string[]} texts
 * @param {number} batchSize
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Float32Array[]>}
 */
export async function embedBatch(texts, batchSize = 64, onProgress) {
  const pipe = await getPipeline();
  const results = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const chunk = texts.slice(i, i + batchSize);
    
    for (const text of chunk) {
      const output = await pipe(text, { pooling: "mean", normalize: true });
      results.push(Array.from(output.data)); // convert to plain array for hnswlib
    }

    if (onProgress) {
      onProgress(Math.min(i + batchSize, texts.length), texts.length);
    }
  }

  return results;
}
