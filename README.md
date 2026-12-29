# Cinder Search — Hybrid DSA Search & Recommender

> *Cinder Search* — previously DSA Search Engine V3. Self-updating hybrid retrieval engine (**BM25 + `bge-small-en-v1.5` RRF**) with a **multi-profile cross-platform problem recommender** across Codeforces, LeetCode, AtCoder, and CSES — zero paid APIs required.

**Live Demo:** [https://dsa-based-search-engine-zode.onrender.com/](https://dsa-based-search-engine-zode.onrender.com/)

---

## Features

- **Landing Page (`/`)**: Minimal technical landing page with inline search handoff (`/app?q=...`), live corpus count, benchmark table, and pipeline overview.
- **Hybrid Search (`/app`)**: Runs field-weighted BM25 (`title 3x`, `tags 2.2x`, `rating 1.5x`, `excerpt 1x`) and quantized `bge-small-en-v1.5` dense vectors (`CLS` pooling, 384-dim) fused with Reciprocal Rank Fusion (`k=60`). Filter by platform, difficulty, and deduplicated topic tag.
- **Find Similar**: Zero-cost nearest-neighbor lookup directly from `vectors.bin` (~20ms).
- **Recommend (`/app#recommend`)**: Enter any combo of **Codeforces**, **LeetCode**, and **AtCoder** handles to build a unified skill profile (`800–3500` scale), identify weak topics, and pick 5 unattempted, semantically diverse growth-zone problems.
- **Weekly Auto-Sync (`.github/workflows/sync-problems.yml`)**: Every Sunday at `03:00 UTC`, scrapes new problems with consecutive-failure circuit breakers, embeds only the delta (`build-index.js --incremental`), refreshes metadata (`utils/enrichMetadata.js`), validates HTTPS URLs & counts, and commits to `main`.

---

## Benchmark (`npm run eval`)

Measured on the **8,258-problem snapshot** across **24 queries** (exact titles, rated tag queries like `"1800 dp trees"`, and conceptual paraphrases). Live index is currently **8,262 English problems** (26 Russian-only CF problems purged, 223 AtCoder `Editorial` titles cleaned).

| Method | Hit@5 | Hit@10 | MRR@10 | Avg Latency |
|---|---:|---:|---:|---:|
| BM25 (Keyword) | 95.8% | 100.0% | 0.796 | 0.7ms |
| Vector (`all-MiniLM-L6-v2`) | 79.2% | 83.3% | 0.674 | 15.3ms (incl. embed) |
| Vector (`bge-small-en-v1.5`) | 95.8% | 95.8% | **0.906** | **12.5ms (incl. embed)** |
| Hybrid (BM25 + MiniLM RRF) | 91.7% | 100.0% | 0.815 | 0.1ms (fusion) |
| **Hybrid (BM25 + BGE-small RRF)** | **95.8%** | **100.0%** | **0.856** | **0.1ms (fusion)** |

---

## Security & Hygiene

- Static files are served strictly from `public/` (`dotfiles: "deny"`) — backend code, `package.json`, `corpus/`, and `problem-set/` are never exposed over HTTP.
- Strict CSP (`script-src 'self'`, zero inline scripts/styles), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and `x-powered-by` disabled.
- Per-IP rate limiting, bounded query-embedding LRU cache, `16kb` JSON body limit, integer/enum/regex input validation, clean JSON error responses (no stack leaks), and CRLF-sanitized logging.
- Complete HTML/attribute escaping + `safeHttpUrl()` (`https:`/`http:` only) on the frontend; null-prototype lookup maps against prototype-key edge cases.
- GitHub Actions uses SHA-pinned actions, job-scoped `permissions: contents: write`, validated `MAX_NEW`, strict `npm ci`, and pre-commit HTTPS URL/count checks.

---

## Structure

```text
DSA-Based-Search-Engine/
├── .github/workflows/sync-problems.yml  # Weekly delta scrape + incremental sync
├── public/                              # Sole HTTP-exposed directory
│   ├── index.html                       # Landing page (/)
│   ├── landing.js                       # Stats hydration & "/" shortcut
│   ├── app.html                         # Search + Recommend workspace (/app)
│   ├── script.js                        # XSS-hardened client logic
│   ├── docs.html                        # Architecture docs (/docs)
│   └── styles.css                       # Shared charcoal + #f97316 industrial theme
├── corpus/
│   ├── all-problems.json                # Merged corpus with metadata
│   └── vector-index/
│       ├── vectors.bin                  # Contiguous Float32Array (8288 × 384)
│       └── metadata.json                # Clean excerpts, ratings, difficulties, tags
├── utils/
│   ├── bm25.js                          # Pure-JS BM25 inverted index + RRF fusion
│   ├── embed.js                         # Singleton @xenova/transformers wrapper
│   ├── enrichMetadata.js                # Zero-browser CF/AtCoder/LeetCode enricher
│   ├── recommender.js                   # Multi-profile cross-platform recommender
│   ├── textClean.js                     # Shared cleaner, URL parsers, tag/rating maps
│   ├── vectorStore.js                   # Integrity-checked Float32Array vector store
│   └── merge.js                         # Deduplicating corpus merger
├── build-index.js                       # Full & --incremental vector index builder
├── eval.js                              # Retrieval benchmark (defaults match live model)
├── index.js                             # Hardened Express 5 API server
└── scrape{Codeforces,Atcoder,Cses,Leetcode}.js
```

---

## Quick Start

```bash
git clone https://github.com/AbhijitDoesCoding/DSA-Based-Search-Engine.git
cd DSA-Based-Search-Engine
npm install
npm start
```

Scripts:
```bash
npm run enrich                   # Refresh ratings, tags, AC rates & clean excerpts
npm run build-index:incremental  # Embed ONLY newly added problems into vectors.bin
npm run build-index              # Full rebuild from scratch
npm run eval                     # Run BM25 vs Vector vs Hybrid benchmark
npm run scrape                   # Scrape all platforms and merge
```

## License

ISC © Abhijit Balpande
