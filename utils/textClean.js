/**
 * utils/textClean.js
 *
 * Shared text normalization & difficulty mapping utilities used by
 * scrapers, build-index.js, enrichMetadata.js, and the recommender.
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

/**
 * Strip HTML tags and decode common entities.
 */
export function stripHtml(html = "") {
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
 * Remove Codeforces/AtCoder/CSES boilerplate headers and clean light LaTeX
 * so excerpts read cleanly and embeddings focus on actual problem content.
 */
export function cleanExcerpt(raw = "", title = "", maxLen = 220) {
  let text = stripHtml(raw);

  // Drop leading "A. Problem Title" / "F. Local Deletions" prefix
  text = text.replace(/^[A-Z]\d?\.\s+[^\n]{1,80}?\s+(?=time limit|memory limit|Problem Statement|Input|Output|Given|You|Find|There|For|Let|We|A |An |In |On )/i, "");

  // Drop time/memory/I-O boilerplate from CF & CSES
  text = text
    .replace(/time limit(?: per test)?\s*:?\s*[\d.]+\s*(?:seconds?|s)\b/gi, " ")
    .replace(/memory limit(?: per test)?\s*:?\s*[\d.]+\s*(?:megabytes?|MB|GB)\b/gi, " ")
    .replace(/\binput\s*:?\s*standard input\b/gi, " ")
    .replace(/\boutput\s*:?\s*standard output\b/gi, " ")
    .replace(/\bProblem Statement\b/gi, " ")
    .replace(/\bTime Limit\s*:\s*[\d.]+\s*sec\s*\/\s*Memory Limit\s*:\s*[\d.]+\s*MB\b/gi, " ");

  // Remove exact duplicated title prefix at the very start
  if (title) {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
 * Detect platform from a problem URL.
 */
export function detectPlatform(url = "") {
  if (url.includes("leetcode.com")) return "LeetCode";
  if (url.includes("codeforces.com")) return "Codeforces";
  if (url.includes("atcoder.jp")) return "AtCoder";
  if (url.includes("cses.fi")) return "CSES";
  return "Other";
}

/**
 * Normalize a platform-specific tag into a concise canonical label
 * so cross-platform skill matching works smoothly.
 */
export function normalizeTag(tag = "") {
  const t = String(tag).trim().toLowerCase();
  if (!t) return "";

  const aliases = {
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
  };

  return aliases[t] || t;
}

/**
 * Deduplicate and normalize an array of tags.
 */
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

/**
 * Map a numeric rating (Codeforces / normalized scale) to a difficulty bucket.
 */
export function ratingToDifficulty(rating) {
  if (typeof rating !== "number" || Number.isNaN(rating)) return null;
  if (rating < 1300) return "easy";
  if (rating < 1900) return "medium";
  return "hard";
}

/**
 * Map a LeetCode difficulty label to an approximate CF-equivalent numeric rating.
 * Used for cross-platform filtering & recommender difficulty matching.
 */
export function leetcodeDifficultyToRating(difficulty = "") {
  const d = String(difficulty).toLowerCase();
  if (d === "easy") return 1000;
  if (d === "medium") return 1500;
  if (d === "hard") return 2100;
  return null;
}

/**
 * Convert raw AtCoder Kenkoooo difficulty to an approximate CF-equivalent rating.
 * AtCoder ratings map closely to CF ratings above 400; negative values are floored.
 */
export function atcoderDifficultyToRating(rawDiff) {
  if (typeof rawDiff !== "number" || Number.isNaN(rawDiff)) return null;
  const clamped = rawDiff < 400
    ? Math.round(400 / Math.exp((400 - rawDiff) / 400))
    : Math.round(rawDiff);
  // Rough shift so AtCoder ~1200 ≈ CF ~1400
  return Math.max(800, Math.min(3500, Math.round(clamped + 150)));
}
