# DSA Search Engine V3 — Hybrid Search & Cross-Platform Recommender

> **V3 upgrade:** Evolved from a static semantic search box into a **self-updating hybrid retrieval engine (BM25 + Dense Vector RRF)** with a **multi-profile cross-platform problem recommender** across Codeforces, LeetCode, AtCoder, and CSES — zero paid APIs required.

🚀 **Live Demo:** [https://dsa-based-search-engine-zode.onrender.com/](https://dsa-based-search-engine-zode.onrender.com/)

---

## ⚡ What's New in V3

| Area | V2 | V3 |
|---|---|---|
| **Retrieval** | Vector-only (`all-MiniLM-L6-v2`) | **Hybrid: BM25 + `bge-small-en-v1.5` Vector (RRF)** |
| **Metadata** | Title + raw noisy excerpt | **99.9% enriched** (8,251/8,258) ratings, difficulties, topic tags, AC rates, clean excerpts |
| **Discovery** | Search box only | **Find Similar** (zero-cost vector neighbors) + **For You (Next 5)** cross-platform recommender |
| **Indexing** | Full rebuild only (~10–20 min) | **Incremental mode** (`--incremental`) embeds only new URLs in seconds |
| **Automation** | Manual scraping | **GitHub Actions weekly sync** (`.github/workflows/sync-problems.yml`) |
| **Evaluation** | None | **`npm run eval`** benchmark (`Hit@5`, `Hit@10`, `MRR@10`, latency) |

---

## 📊 Real Retrieval & Model Bake-Off Benchmark (`npm run eval`)

Measured on **8,258 indexed problems** across **24 realistic DSA queries** (exact titles, rated tag queries like `"1800 dp trees"`, and conceptual paraphrase queries with no exact title overlap):

| Method | Hit@5 | Hit@10 | MRR@10 | Avg Latency |
|---|---:|---:|---:|---:|
| **BM25 (Keyword)** | 95.8% | 100.0% | 0.796 | 0.7ms |
| **Vector (`all-MiniLM-L6-v2`)** | 79.2% | 83.3% | 0.674 | 15.3ms (incl. embed) |
| **Vector (`bge-small-en-v1.5`)** | 95.8% | 95.8% | **0.906** | **12.5ms (incl. embed)** |
| **Hybrid (BM25 + MiniLM RRF)** | 91.7% | 100.0% | 0.815 | 0.1ms (fusion) |
| **Hybrid (BM25 + BGE-small RRF)** | **95.8%** | **100.0%** | **0.856** | **0.1ms (fusion)** |

> **Why we upgraded to `bge-small-en-v1.5`:** Same 384-dim index size (~12.6 MB `vectors.bin`), **faster** inference (`12.5ms` vs `15.3ms`), **+34.4% Vector MRR@10** (`0.674 → 0.906`), and paired with BM25 via Reciprocal Rank Fusion we hit **100.0% Hit@10** across exact titles, numeric/tag queries, and conceptual paraphrases.

---

## 🎯 Cross-Platform "Next 5" Recommender (`POST /recommend`)

Enter any combination of public handles — no logins or API keys required:
- **Codeforces** (official public API): rating, max rating, full solved history, exact tags
- **AtCoder** (Kenkoooo public API): full AC history + problem difficulty models
- **LeetCode** (public GraphQL): Easy/Medium/Hard counts, topic tag counts, 20 recent ACs *(full solved list is private on LeetCode)*
- **CSES**: no public user API, though CSES problems can still appear in recommendations

How it picks the next 5:
1. Maps all connected profiles onto a **unified rating scale (800–3500)**
2. Builds a combined **tag mastery map** to spot weak/under-practiced core topics
3. Excludes already-solved problems and targets the **growth zone** (`rating + 50` to `+350`)
4. Uses `vectors.bin` cosine similarity to enforce **semantic diversity** across the 5 picks
5. Returns explainable reasons on every card (e.g., weak topic + growth-zone delta)

Each platform fetch is isolated with timeouts and graceful fallback — if one API is unreachable, the others still succeed.

---

## 🏗️ Architecture

```
DSA-Based-Search-Engine/
├── .github/workflows/
│   └── sync-problems.yml          # Weekly delta scrape + incremental embed + enrich
├── corpus/
│   ├── all-problems.json          # Merged corpus with metadata
│   └── vector-index/
│       ├── vectors.bin            # Packed Float32Array (8258 × 384)
│       └── metadata.json          # Clean excerpts, ratings, difficulties, tags, lastUpdated
├── utils/
│   ├── bm25.js                    # Pure-JS BM25 inverted index + Reciprocal Rank Fusion
│   ├── embed.js                   # Singleton @xenova/transformers wrapper
│   ├── enrichMetadata.js          # Fast zero-browser CF/AtCoder/LeetCode metadata enricher
│   ├── recommender.js             # Multi-profile cross-platform recommendation engine
│   ├── textClean.js               # Boilerplate/LaTeX cleaner + cross-platform rating/tag maps
│   ├── vectorStore.js             # Pure-JS Float32Array vector index + searchSimilar()
│   └── merge.js                   # Deduplicating corpus merger
├── build-index.js                 # Full & --incremental vector index builder
├── eval.js                        # BM25 vs Vector vs Hybrid benchmark harness
├── index.js                       # Express 5 API (/search, /similar, /recommend, /stats, /facets)
├── scrapeCodeforces.js            # No contest cap + metadata + --max-new
├── scrapeAtcoder.js               # Kenkoooo API (all ABC/ARC/AGC) + ratings + --max-new
├── scrapeCses.js                  # CSES scraper
├── scrapeLeetcode.js              # LeetCode scraper
├── index.html                     # Dual-tab UI (Hybrid Search + For You)
├── script.js                      # Frontend client with live stats, filters & Find Similar
├── styles.css                     # Dark industrial grid theme
└── docs.html                      # Technical documentation
```

---

## 🚀 Quick Start

```bash
git clone https://github.com/AbhijitDoesCoding/DSA-Based-Search-Engine.git
cd DSA-Based-Search-Engine
npm install

# Run server (uses pre-built vector index in corpus/vector-index/)
npm start
```

### Useful Scripts

```bash
npm run enrich                   # Refresh ratings, tags, AC rates & clean excerpts (~40s)
npm run build-index:incremental  # Embed ONLY newly added problems and append to vectors.bin
npm run build-index              # Full rebuild from scratch
npm run eval                     # Run BM25 vs Vector vs Hybrid retrieval benchmark
npm run scrape                   # Scrape all platforms and merge
```

---

## 🔌 API Endpoints

- `POST /search` — `{ query, mode: "hybrid"|"semantic"|"keyword", platform, difficulty, tag, k }`
- `POST /similar` — `{ url | id, k }` (zero-cost nearest neighbors from stored vectors)
- `POST /recommend` — `{ codeforces, leetcode, atcoder, count }` (multi-profile next 5)
- `GET /stats` — live corpus count, enriched count, platform/difficulty breakdown, `lastUpdated`
- `GET /facets` — available platforms, difficulties, and top topic tags
- `GET /status` — health check + index version

---

## 🛠️ Tech Stack

- **Backend:** Node.js, Express 5
- **Embeddings:** `@xenova/transformers` (`bge-small-en-v1.5`, 384-dim quantized ONNX, CLS pooling + query prefix, fully local)
- **Retrieval:** Pure-JS BM25 + contiguous `Float32Array` vector index fused via RRF
- **Automation:** GitHub Actions scheduled weekly sync (delta-only)
- **Frontend:** Vanilla HTML/CSS/JS

## 📄 License

ISC © Abhijit Balpande
