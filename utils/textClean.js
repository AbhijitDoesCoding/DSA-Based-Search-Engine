/**
 * utils/textClean.js
 *
 * Shared text cleaning, URL parsing, tag/difficulty normalization,
 * and utility helpers used across scrapers, indexer, enricher, and recommender.
 */

const LATEX_REPLACEMENTS = [
  [/\\ldots|\\cdots|\\dots/g, "..."],
  [/\\le(?:q)?\b/g, "≤"],
  [/\\ge(?:q)?\b/g, "≥"],
  [/\\lt\b/g, "<"],
  [/\\gt\b/g, ">"],
  [/\\ne(?:q)?\b/g, "≠"],
  [/\\times\b/g, "×"],
  [/\\cdot\b/g, "·"],
  [/\\infty\b/g, "∞"],
  [/\\in\b/g, "∈"],
  [/\\sum\b/g, "∑"],
  [/\\to\b|\\rightarrow\b/g, "→"],
  [/\\bmod\b|\\pmod\b/g, "mod"],
  [/\$\$\$/g, ""],
];

const TAG_ALIASES = Object.freeze(Object.assign(Object.create(null), {
  "dp": "dynamic programming",
  "dynamic programming": "dynamic programming",
  "dfs and similar": "dfs & bfs",
  "depth-first search": "dfs & bfs",
  "breadth-first search": "dfs & bfs",
  "bfs": "dfs & bfs",
  "dfs": "dfs & bfs",
  "graphs": "graphs",
  "graph": "graphs",
  "trees": "trees",
  "tree": "trees",
  "binary tree": "trees",
  "binary search tree": "trees",
  "binary search": "binary search",
  "greedy": "greedy",
  "math": "math",
  "number theory": "number theory",
  "combinatorics": "combinatorics",
  "strings": "strings",
  "string": "strings",
  "two pointers": "two pointers",
  "sliding window": "sliding window",
  "sorting": "sorting",
  "sortings": "sorting",
  "bitmasks": "bit manipulation",
  "bit manipulation": "bit manipulation",
  "data structures": "data structures",
  "segment tree": "segment tree",
  "fenwick tree": "fenwick tree",
  "binary indexed tree": "fenwick tree",
  "dsu": "union find",
  "union find": "union find",
  "disjoint set": "union find",
  "shortest paths": "shortest path",
  "shortest path": "shortest path",
  "backtracking": "backtracking",
  "recursion": "recursion",
  "divide and conquer": "divide and conquer",
  "brute force": "brute force",
  "hashing": "hash table",
  "hash table": "hash table",
  "prefix sum": "prefix sum",
  "monotonic stack": "stack",
  "stack": "stack",
  "queue": "queue",
  "heap (priority queue)": "heap",
  "priority queue": "heap",
  "linked list": "linked list",
  "matrix": "matrix",
  "array": "arrays",
  "arrays": "arrays",
  "implementation": "implementation",
  "constructive algorithms": "constructive",
  "games": "game theory",
  "game theory": "game theory",
  "geometry": "geometry",
  "trie": "trie",
  "probabilities": "probability",
  "probability and statistics": "probability",
}));

export const delay = (ms) => new Promise((res) => setTimeout(res, ms));

const NON_ENGLISH_RE = /[\u0400-\u04FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF\u0600-\u06FF\u0900-\u097F]/;

/**
 * Returns false if a problem title/body is non-English or says statement unavailable in English.
 */
export function isEnglishProblem(title = "", text = "") {
  const combined = `${title} ${text}`;
  if (/statement is not available in english/i.test(combined)) return false;
  if (/ограничение по времени/i.test(combined)) return false;
  if (NON_ENGLISH_RE.test(String(title))) return false;
  if (NON_ENGLISH_RE.test(String(text).slice(0, 400))) return false;
  return true;
}

/**
 * Clean scraped title noise (e.g. AtCoder "\n\t\t\tEditorial" suffix).
 */
export function cleanTitle(title = "") {
  return String(title)
    .replace(/\s+Editorial\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Validate and return a safe https:// or http:// URL string, or null.
 */
export function safeHttpUrl(raw = "") {
  try {
    const parsed = new URL(String(raw));
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Parse a positive integer CLI flag like --max-new=30 safely.
 */
export function getArgInt(flag, fallback, max = Infinity) {
  const arg = process.argv.find((a) => a.startsWith(`${flag}=`));
  if (!arg) return fallback;
  const raw = arg.split("=")[1];
  if (!/^\d+$/.test(raw || "")) return fallback;
  const val = parseInt(raw, 10);
  if (!Number.isFinite(val) || val <= 0) return fallback;
  return Math.min(val, max);
}

/**
 * Shared URL key parsers across enricher & recommender.
 */
export function parseCodeforcesKey(url = "") {
  const m = String(url).match(/problemset\/problem\/(\d+)\/([A-Za-z0-9]+)/)
    || String(url).match(/contest\/(\d+)\/problem\/([A-Za-z0-9]+)/);
  return m ? `${m[1]}${m[2].toUpperCase()}` : null;
}

export function parseAtcoderTaskId(url = "") {
  const m = String(url).match(/\/tasks\/([a-zA-Z0-9_]+)/);
  return m ? m[1] : null;
}

export function parseLeetcodeSlug(url = "") {
  const m = String(url).match(/\/problems\/([^/?#]+)/);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Strip HTML tags and decode common entities.
 */
function stripHtml(html = "") {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Remove boilerplate headers and clean light LaTeX for clean excerpts & vectors.
 */
export function cleanExcerpt(raw = "", title = "", maxLen = 220) {
  let text = stripHtml(raw);

  text = text.replace(
    /^[A-Z]\d?\.\s+[^\n]{1,80}?\s+(?=time limit|memory limit|Problem Statement|Input|Output|Given|You|Find|There|For|Let|We|A |An |In |On )/i,
    ""
  );

  text = text
    .replace(/time limit(?: per test)?\s*:?\s*[\d.]+\s*(?:seconds?|s)\b/gi, " ")
    .replace(/memory limit(?: per test)?\s*:?\s*[\d.]+\s*(?:megabytes?|MB|GB)\b/gi, " ")
    .replace(/\binput\s*:?\s*standard input\b/gi, " ")
    .replace(/\boutput\s*:?\s*standard output\b/gi, " ")
    .replace(/\bProblem Statement\b/gi, " ")
    .replace(/\bTime Limit\s*:\s*[\d.]+\s*sec\s*\/\s*Memory Limit\s*:\s*[\d.]+\s*MB\b/gi, " ");

  if (title) {
    const escaped = String(title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`^(?:[A-Z]\\d?\\.\\s*)?${escaped}\\s*[:.-]?\\s*`, "i"), "");
  }

  for (const [pattern, replacement] of LATEX_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }

  text = text.replace(/\s+/g, " ").trim();

  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(" ");
  return `${lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced}...`;
}

/**
 * Detect platform using strict HTTPS hostname validation (no substring spoofing).
 */
export function detectPlatform(url = "") {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "Other";
    const h = parsed.hostname.toLowerCase();
    if (h === "leetcode.com" || h.endsWith(".leetcode.com")) return "LeetCode";
    if (h === "codeforces.com" || h.endsWith(".codeforces.com")) return "Codeforces";
    if (h === "atcoder.jp" || h.endsWith(".atcoder.jp")) return "AtCoder";
    if (h === "cses.fi" || h.endsWith(".cses.fi")) return "CSES";
    return "Other";
  } catch {
    return "Other";
  }
}

/**
 * Normalize a platform-specific tag using a null-prototype alias table
 * (safe against keys like "constructor", "toString", "__proto__").
 */
export function normalizeTag(tag = "") {
  const t = String(tag).trim().toLowerCase();
  if (!t) return "";
  return TAG_ALIASES[t] ?? t;
}

export function normalizeTags(tags = []) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    const clean = String(tag).trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function ratingToDifficulty(rating) {
  if (typeof rating !== "number" || Number.isNaN(rating)) return null;
  if (rating < 1300) return "easy";
  if (rating < 1900) return "medium";
  return "hard";
}

export function leetcodeDifficultyToRating(difficulty = "") {
  const d = String(difficulty).toLowerCase();
  if (d === "easy") return 1000;
  if (d === "medium") return 1500;
  if (d === "hard") return 2100;
  return null;
}

export function atcoderDifficultyToRating(rawDiff) {
  if (typeof rawDiff !== "number" || Number.isNaN(rawDiff)) return null;
  const clamped = rawDiff < 400
    ? Math.round(400 / Math.exp((400 - rawDiff) / 400))
    : Math.round(rawDiff);
  return Math.max(800, Math.min(3500, Math.round(clamped + 150)));
}
