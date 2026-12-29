/**
 * utils/recommender.js
 *
 * Multi-profile cross-platform competitive programming recommender.
 * Accepts any combination of Codeforces, LeetCode, and AtCoder handles.
 */

import {
  atcoderDifficultyToRating,
  normalizeTag,
  parseCodeforcesKey,
  parseAtcoderTaskId,
  parseLeetcodeSlug,
} from "./textClean.js";

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; DSASearchEngine/3.0)",
  "Accept": "application/json",
};

const HANDLE_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const CACHE_TTL_MS = 5 * 60 * 1000;
const profileCache = new Map();

function getCached(key) {
  const entry = profileCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    profileCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCache(key, data) {
  if (profileCache.size >= 200) {
    const oldestKey = profileCache.keys().next().value;
    profileCache.delete(oldestKey);
  }
  profileCache.set(key, { ts: Date.now(), data });
}

function assertValidHandle(raw, platform) {
  if (typeof raw !== "string") throw new Error(`Invalid ${platform} handle.`);
  const h = raw.trim();
  if (!HANDLE_RE.test(h)) {
    throw new Error(`Invalid ${platform} handle format.`);
  }
  return h;
}

async function fetchJsonSafe(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    redirect: "error",
    headers: { ...HEADERS, ...(opts.headers || {}) },
  });
  if (!res.ok) return { ok: false, status: res.status };
  const data = await res.json();
  return { ok: true, data };
}

// ─────────────────────────────────────────────
// Codeforces Public API
// ─────────────────────────────────────────────

async function fetchCodeforcesProfile(rawHandle) {
  const handle = assertValidHandle(rawHandle, "Codeforces");
  const key = `cf:${handle.toLowerCase()}`;
  const cached = getCached(key);
  if (cached) return cached;

  const [infoRes, statusRes] = await Promise.all([
    fetchJsonSafe(`https://codeforces.com/api/user.info?handles=${encodeURIComponent(handle)}`, {
      signal: AbortSignal.timeout(10000),
    }),
    fetchJsonSafe(`https://codeforces.com/api/user.status?handle=${encodeURIComponent(handle)}&from=1&count=1500`, {
      signal: AbortSignal.timeout(12000),
    }),
  ]);

  if (!infoRes.ok || infoRes.data?.status !== "OK" || !infoRes.data?.result?.[0]) {
    throw new Error("Codeforces handle not found");
  }

  const user = infoRes.data.result[0];
  const solvedKeys = new Set();
  const tagCounts = Object.create(null);
  let ratedSolveSum = 0;
  let ratedSolveCount = 0;

  if (statusRes.ok && statusRes.data?.status === "OK") {
    for (const sub of statusRes.data.result || []) {
      if (sub.verdict !== "OK" || !sub.problem?.contestId || !sub.problem?.index) continue;
      const pKey = `${sub.problem.contestId}${String(sub.problem.index).toUpperCase()}`;
      if (solvedKeys.has(pKey)) continue;
      solvedKeys.add(pKey);

      if (typeof sub.problem.rating === "number") {
        ratedSolveSum += sub.problem.rating;
        ratedSolveCount++;
      }
      for (const t of sub.problem.tags || []) {
        const norm = normalizeTag(t);
        if (norm) tagCounts[norm] = (tagCounts[norm] || 0) + 1;
      }
    }
  }

  const avgSolvedRating = ratedSolveCount > 0 ? Math.round(ratedSolveSum / ratedSolveCount) : null;
  const rating = user.rating || avgSolvedRating || 1200;

  const data = {
    platform: "Codeforces",
    handle: user.handle,
    rating,
    maxRating: user.maxRating || rating,
    rank: user.rank || "unrated",
    solvedCount: solvedKeys.size,
    solvedKeys: [...solvedKeys],
    tagCounts,
  };
  setCache(key, data);
  return data;
}

// ─────────────────────────────────────────────
// AtCoder Public API (Kenkoooo)
// ─────────────────────────────────────────────

let atcoderModelsCache = null;

async function getAtcoderModels() {
  if (atcoderModelsCache && Date.now() - atcoderModelsCache.ts < 6 * 60 * 60 * 1000) {
    return atcoderModelsCache.data;
  }
  const res = await fetchJsonSafe("https://kenkoooo.com/atcoder/resources/problem-models.json", {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok || !res.data || typeof res.data !== "object") return Object.create(null);
  const safeMap = Object.assign(Object.create(null), res.data);
  atcoderModelsCache = { ts: Date.now(), data: safeMap };
  return safeMap;
}

async function fetchAtcoderProfile(rawHandle) {
  const handle = assertValidHandle(rawHandle, "AtCoder");
  const key = `atc:${handle.toLowerCase()}`;
  const cached = getCached(key);
  if (cached) return cached;

  const [subRes, models] = await Promise.all([
    fetchJsonSafe(
      `https://kenkoooo.com/atcoder/atcoder-api/v3/user/submissions?user=${encodeURIComponent(handle)}&from_second=0`,
      { signal: AbortSignal.timeout(12000) }
    ),
    getAtcoderModels().catch(() => Object.create(null)),
  ]);

  if (!subRes.ok) throw new Error("AtCoder API unreachable");
  const subs = subRes.data;
  if (!Array.isArray(subs) || subs.length === 0) {
    throw new Error("No public AtCoder submissions found");
  }

  const solvedTaskIds = new Set();
  const diffs = [];

  for (const s of subs) {
    if (s.result !== "AC" || !s.problem_id) continue;
    if (solvedTaskIds.has(s.problem_id)) continue;
    solvedTaskIds.add(s.problem_id);

    const model = Object.hasOwn(models, s.problem_id) ? models[s.problem_id] : null;
    if (model && typeof model.difficulty === "number") {
      const mapped = atcoderDifficultyToRating(model.difficulty);
      if (mapped) diffs.push(mapped);
    }
  }

  diffs.sort((a, b) => a - b);
  const topQ = diffs.length > 0 ? diffs[Math.floor(diffs.length * 0.8)] : 1200;

  const data = {
    platform: "AtCoder",
    handle,
    rating: topQ,
    solvedCount: solvedTaskIds.size,
    solvedTaskIds: [...solvedTaskIds],
    tagCounts: Object.create(null),
  };
  setCache(key, data);
  return data;
}

// ─────────────────────────────────────────────
// LeetCode Public GraphQL API (no auth)
// ─────────────────────────────────────────────

async function fetchLeetcodeProfile(rawUsername) {
  const username = assertValidHandle(rawUsername, "LeetCode");
  const key = `lc:${username.toLowerCase()}`;
  const cached = getCached(key);
  if (cached) return cached;

  const query = `
    query userProfile($username: String!) {
      matchedUser(username: $username) {
        username
        submitStatsGlobal {
          acSubmissionNum { difficulty count }
        }
        tagProblemCounts {
          advanced { tagName problemsSolved }
          intermediate { tagName problemsSolved }
          fundamental { tagName problemsSolved }
        }
      }
      recentAcSubmissionList(username: $username, limit: 20) {
        titleSlug
      }
    }
  `;

  const res = await fetchJsonSafe("https://leetcode.com/graphql", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Referer": "https://leetcode.com/",
    },
    body: JSON.stringify({ query, variables: { username } }),
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) throw new Error(`LeetCode API returned HTTP ${res.status}`);
  const user = res.data?.data?.matchedUser;
  if (!user) throw new Error("LeetCode user not found");

  const counts = Object.assign(Object.create(null), { Easy: 0, Medium: 0, Hard: 0, All: 0 });
  for (const row of user.submitStatsGlobal?.acSubmissionNum || []) {
    if (Object.hasOwn(counts, row.difficulty)) counts[row.difficulty] = Number(row.count) || 0;
  }

  const easyRatio = counts.All ? counts.Easy / counts.All : 0;
  const hardRatio = counts.All ? counts.Hard / counts.All : 0;
  let estRating = 1150;
  if (counts.All >= 50) estRating = 1300;
  if (counts.Medium >= 100) estRating = 1480;
  if (counts.Medium >= 200 || counts.Hard >= 30) estRating = 1650;
  if (counts.Hard >= 75) estRating = 1850;
  if (counts.Hard >= 150) estRating = 2050;
  estRating += Math.round((hardRatio - easyRatio) * 180);
  estRating = Math.max(900, Math.min(2600, estRating));

  const tagCounts = Object.create(null);
  const groups = user.tagProblemCounts || {};
  for (const group of [groups.fundamental, groups.intermediate, groups.advanced]) {
    for (const item of group || []) {
      const norm = normalizeTag(item.tagName);
      if (norm && item.problemsSolved > 0) {
        tagCounts[norm] = Math.max(tagCounts[norm] || 0, item.problemsSolved);
      }
    }
  }

  const recentSlugs = (res.data?.data?.recentAcSubmissionList || [])
    .map((x) => String(x.titleSlug || "").toLowerCase())
    .filter(Boolean);

  const data = {
    platform: "LeetCode",
    handle: user.username,
    rating: estRating,
    solvedCount: counts.All,
    breakdown: { easy: counts.Easy, medium: counts.Medium, hard: counts.Hard },
    recentSlugs,
    tagCounts,
    note: "Full solved list is private on LeetCode; topic counts + 20 recent ACs are used.",
  };
  setCache(key, data);
  return data;
}

const CORE_TOPICS = [
  "dynamic programming",
  "graphs",
  "trees",
  "binary search",
  "greedy",
  "dfs & bfs",
  "two pointers",
  "sliding window",
  "data structures",
  "bit manipulation",
  "number theory",
  "combinatorics",
  "shortest path",
  "union find",
  "segment tree",
  "strings",
  "prefix sum",
  "stack",
  "heap",
  "backtracking",
];

export async function generateRecommendations(handles, vectorIndex, count = 5) {
  const cfHandle = typeof handles.codeforces === "string" ? handles.codeforces.trim() : "";
  const lcHandle = typeof handles.leetcode === "string" ? handles.leetcode.trim() : "";
  const atcHandle = typeof handles.atcoder === "string" ? handles.atcoder.trim() : "";

  if (!cfHandle && !lcHandle && !atcHandle) {
    throw new Error("Please enter at least one handle (Codeforces, LeetCode, or AtCoder).");
  }

  const tasks = [];
  if (cfHandle) {
    tasks.push(
      fetchCodeforcesProfile(cfHandle)
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, platform: "Codeforces", error: err.message }))
    );
  }
  if (lcHandle) {
    tasks.push(
      fetchLeetcodeProfile(lcHandle)
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, platform: "LeetCode", error: err.message }))
    );
  }
  if (atcHandle) {
    tasks.push(
      fetchAtcoderProfile(atcHandle)
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, platform: "AtCoder", error: err.message }))
    );
  }

  const results = await Promise.all(tasks);
  const profiles = results.filter((r) => r.ok).map((r) => r.data);
  const warnings = results.filter((r) => !r.ok).map((r) => `${r.platform}: ${r.error}`);

  if (profiles.length === 0) {
    const err = new Error(warnings.join(" | ") || "Could not fetch any profile.");
    err.statusCode = 404;
    throw err;
  }

  const combinedTags = Object.create(null);
  const solvedCF = new Set();
  const solvedATC = new Set();
  const solvedLC = new Set();
  let totalSolved = 0;
  let ratingSum = 0;
  let ratingWeight = 0;

  for (const p of profiles) {
    totalSolved += p.solvedCount || 0;
    const w = p.platform === "Codeforces" ? 1.5 : p.platform === "AtCoder" ? 1.2 : 1.0;
    ratingSum += p.rating * w;
    ratingWeight += w;

    for (const [tag, c] of Object.entries(p.tagCounts || {})) {
      combinedTags[tag] = (combinedTags[tag] || 0) + c;
    }
    if (p.solvedKeys) for (const k of p.solvedKeys) solvedCF.add(k);
    if (p.solvedTaskIds) for (const id of p.solvedTaskIds) solvedATC.add(id);
    if (p.recentSlugs) for (const slug of p.recentSlugs) solvedLC.add(slug);
  }

  const estimatedRating = Math.round(ratingSum / ratingWeight);
  const targetLow = estimatedRating + 50;
  const targetHigh = estimatedRating + 350;
  const targetCenter = estimatedRating + 180;

  const strengths = Object.entries(combinedTags)
    .filter(([tag]) => CORE_TOPICS.includes(tag) || tag.length > 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([tag, solved]) => ({ tag, solved }));

  const weakTopics = CORE_TOPICS
    .map((tag) => ({ tag, solved: combinedTags[tag] || 0 }))
    .sort((a, b) => a.solved - b.solved)
    .slice(0, 6);

  const weakSet = new Set(weakTopics.map((w) => w.tag));
  const tagValues = Object.values(combinedTags);
  const maxTagCount = tagValues.length > 0 ? Math.max(1, ...tagValues) : 1;

  const metadata = vectorIndex.metadata;
  const candidates = [];

  for (let i = 0; i < metadata.length; i++) {
    const m = metadata[i];

    if (m.platform === "Codeforces") {
      const k = parseCodeforcesKey(m.url);
      if (k && solvedCF.has(k)) continue;
    } else if (m.platform === "AtCoder") {
      const id = parseAtcoderTaskId(m.url);
      if (id && solvedATC.has(id)) continue;
    } else if (m.platform === "LeetCode") {
      const slug = parseLeetcodeSlug(m.url);
      if (slug && solvedLC.has(slug)) continue;
    }

    const pRating = typeof m.rating === "number" ? m.rating : null;
    if (!pRating) continue;

    const diffDelta = Math.abs(pRating - targetCenter);
    if (diffDelta > 550) continue;
    const diffScore = Math.max(0, 1 - diffDelta / 550);

    const normTags = (m.tags || []).map(normalizeTag);
    let weakBoost = 0;
    let matchedWeakTag = null;
    for (const nt of normTags) {
      if (weakSet.has(nt)) {
        const practiced = combinedTags[nt] || 0;
        const boost = 1 - practiced / (maxTagCount + 5);
        if (boost > weakBoost) {
          weakBoost = boost;
          matchedWeakTag = nt;
        }
      }
    }

    let qualityBoost = 0;
    if (m.solvedCount) qualityBoost = Math.min(0.2, Math.log10(m.solvedCount + 1) / 25);
    else if (m.acRate) qualityBoost = Math.min(0.15, m.acRate / 500);

    candidates.push({
      index: i,
      meta: m,
      score: diffScore * 0.55 + weakBoost * 0.35 + qualityBoost,
      pRating,
      matchedWeakTag,
      inSweetSpot: pRating >= targetLow && pRating <= targetHigh,
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  const pool = candidates.slice(0, 180);
  const picked = [];
  const platformPickedCount = Object.create(null);

  for (const cand of pool) {
    if (picked.length >= count) break;
    const pCount = platformPickedCount[cand.meta.platform] || 0;
    if (pCount >= 2 && pool.length > count * 4) continue;

    let tooSimilar = false;
    for (const prev of picked) {
      if (vectorIndex.similarityBetween(cand.index, prev.index) > 0.72) {
        tooSimilar = true;
        break;
      }
    }
    if (tooSimilar) continue;

    const delta = cand.pRating - estimatedRating;
    const deltaLabel = delta >= 0 ? `+${delta}` : `${delta}`;
    const reasons = [];
    if (cand.matchedWeakTag) {
      reasons.push(`Targets weak topic: ${cand.matchedWeakTag} (${combinedTags[cand.matchedWeakTag] || 0} solved)`);
    }
    reasons.push(
      cand.inSweetSpot
        ? `Growth zone (~${cand.pRating}, ${deltaLabel} vs your rating)`
        : `Rated ~${cand.pRating} (${deltaLabel} vs your rating)`
    );
    if (picked.length > 0) reasons.push("Distinct from other picks");

    picked.push({
      index: cand.index,
      title: cand.meta.title,
      url: cand.meta.url,
      platform: cand.meta.platform,
      excerpt: cand.meta.excerpt,
      rating: cand.pRating,
      difficulty: cand.meta.difficulty,
      tags: cand.meta.tags || [],
      acRate: cand.meta.acRate ?? null,
      solvedCount: cand.meta.solvedCount ?? null,
      reason: reasons.join(" · "),
      matchedWeakTag: cand.matchedWeakTag,
    });
    platformPickedCount[cand.meta.platform] = pCount + 1;
  }

  if (picked.length < count) {
    const used = new Set(picked.map((p) => p.index));
    for (const cand of pool) {
      if (picked.length >= count) break;
      if (used.has(cand.index)) continue;
      const delta = cand.pRating - estimatedRating;
      picked.push({
        index: cand.index,
        title: cand.meta.title,
        url: cand.meta.url,
        platform: cand.meta.platform,
        excerpt: cand.meta.excerpt,
        rating: cand.pRating,
        difficulty: cand.meta.difficulty,
        tags: cand.meta.tags || [],
        acRate: cand.meta.acRate ?? null,
        solvedCount: cand.meta.solvedCount ?? null,
        reason: `Rated ~${cand.pRating} (${delta >= 0 ? "+" : ""}${delta} vs your rating)`,
        matchedWeakTag: cand.matchedWeakTag,
      });
      used.add(cand.index);
    }
  }

  return {
    profile: {
      estimatedRating,
      targetRange: [targetLow, targetHigh],
      totalSolved,
      connectedPlatforms: profiles.map((p) => ({
        platform: p.platform,
        handle: p.handle,
        rating: p.rating,
        maxRating: p.maxRating || null,
        rank: p.rank || null,
        solvedCount: p.solvedCount,
        breakdown: p.breakdown || null,
        note: p.note || null,
      })),
      strengths,
      weakTopics: weakTopics.slice(0, 5),
    },
    warnings,
    recommendations: picked,
  };
}
