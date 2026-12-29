// ─────────────────────────────────────────────
// DSA Search V3 Client
//   - Hybrid Search (BM25 + Dense Vector RRF)
//   - Platform / Difficulty / Tag filters
//   - Zero-cost "Find Similar Problems"
//   - Multi-Profile Cross-Platform Recommender
//   - Live /stats + /facets hydration
// ─────────────────────────────────────────────

const searchForm = document.getElementById("search-form");
const queryInput = document.getElementById("query-input");
const searchModeSelect = document.getElementById("search-mode");
const platformFilter = document.getElementById("platform-filter");
const difficultyFilter = document.getElementById("difficulty-filter");
const tagFilter = document.getElementById("tag-filter");
const sortBy = document.getElementById("sort-by");

const resultsDiv = document.getElementById("results");
const resultsMeta = document.getElementById("results-meta");
const spinner = document.getElementById("spinner");
const recentSearchesDiv = document.getElementById("recent-searches");
const loadMoreBtn = document.getElementById("load-more-btn");
const similarBanner = document.getElementById("similar-banner");
const similarSourceTitle = document.getElementById("similar-source-title");
const clearSimilarBtn = document.getElementById("clear-similar-btn");

const recForm = document.getElementById("recommend-form");
const recSpinner = document.getElementById("rec-spinner");
const recError = document.getElementById("rec-error");
const recWarnings = document.getElementById("rec-warnings");
const recProfileOutput = document.getElementById("rec-profile-output");
const recResults = document.getElementById("rec-results");

const HISTORY_KEY = "dsa_search_history_v3";
const RESULTS_PER_PAGE = 15;

let allResults = [];
let lastSearchBackup = null;
let currentPage = 1;
let lastMeta = null;
let similarActive = false;

function escapeHtml(text = "") {
  const div = document.createElement("div");
  div.textContent = String(text);
  return div.innerHTML;
}

function getPlatformLogo(platform = "") {
  const p = platform.toLowerCase();
  if (p.includes("leetcode")) return "leetcode.png";
  if (p.includes("codeforces")) return "codeforces.png";
  if (p.includes("cses")) return "cses.png";
  if (p.includes("atcoder")) return "atcoder.jpeg";
  return "codeforces.png";
}

function formatDateShort(iso) {
  if (!iso) return "Local";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Local";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// ─────────────────────────────────────────────
// Tabs
// ─────────────────────────────────────────────

function switchTab(tabName) {
  document.querySelectorAll(".mode-tab").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.getElementById("tab-search").classList.toggle("hidden", tabName !== "search");
  document.getElementById("tab-foryou").classList.toggle("hidden", tabName !== "foryou");
}

document.querySelectorAll(".mode-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// ─────────────────────────────────────────────
// Hydrate live /stats and /facets
// ─────────────────────────────────────────────

async function loadStatsAndFacets() {
  try {
    const [statsRes, facetsRes] = await Promise.all([
      fetch("/stats"),
      fetch("/facets"),
    ]);

    if (statsRes.ok) {
      const stats = await statsRes.json();
      document.getElementById("hero-count").textContent = `${stats.totalProblems.toLocaleString()}+`;
      document.getElementById("stat-total").textContent = `${stats.totalProblems.toLocaleString()} Problems`;
      document.getElementById("stat-updated").textContent = formatDateShort(stats.lastUpdated);
      const pct = stats.totalProblems
        ? Math.round((stats.enrichedProblems / stats.totalProblems) * 100)
        : 0;
      document.getElementById("hero-sync-badge").textContent =
        `Hybrid BM25 + Vector RRF · ${pct}% Tagged & Rated`;
    }

    if (facetsRes.ok) {
      const facets = await facetsRes.json();
      platformFilter.innerHTML =
        `<option value="all">ALL PLATFORMS</option>` +
        facets.platforms
          .map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p).toUpperCase()}</option>`)
          .join("");

      tagFilter.innerHTML =
        `<option value="all">ALL TAGS</option>` +
        facets.tags
          .map((t) => `<option value="${escapeHtml(t.tag)}">${escapeHtml(t.tag).toUpperCase()} (${t.count})</option>`)
          .join("");
    }
  } catch (err) {
    console.warn("Could not hydrate stats/facets:", err);
  }
}

// ─────────────────────────────────────────────
// History Management
// ─────────────────────────────────────────────

function saveToHistory(query) {
  let history = getHistory();
  history = [query, ...history.filter((q) => q !== query)].slice(0, 6);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  renderHistory();
}

function getHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function renderHistory() {
  const history = getHistory();
  if (history.length === 0) {
    recentSearchesDiv.innerHTML = "";
    return;
  }
  recentSearchesDiv.innerHTML =
    `<span class="examples-label">RECENT:</span>` +
    history
      .map((q) => `<button type="button" class="recent-chip" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>`)
      .join("");
}

// ─────────────────────────────────────────────
// Card Renderer
// ─────────────────────────────────────────────

function renderProblemCard(p, { reason = null, showScore = true } = {}) {
  const diffClass = p.difficulty ? `diff-${p.difficulty.toLowerCase()}` : "diff-unrated";
  const diffText = p.rating
    ? `${p.difficulty ? p.difficulty.toUpperCase() + " · " : ""}${p.rating}`
    : p.difficulty
      ? p.difficulty.toUpperCase()
      : null;

  const sourceBadge = p.matchSource === "both"
    ? `<span class="match-pill match-both">HYBRID</span>`
    : p.matchSource === "keyword"
      ? `<span class="match-pill match-kw">BM25</span>`
      : p.matchSource === "semantic"
        ? `<span class="match-pill match-sem">VECTOR</span>`
        : "";

  const tagsHtml = (p.tags || []).slice(0, 5)
    .map((t) => `<button type="button" class="tag-chip" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`)
    .join("");

  const extraMeta = [];
  if (p.acRate != null) extraMeta.push(`${p.acRate}% AC`);
  if (p.solvedCount != null) extraMeta.push(`${p.solvedCount.toLocaleString()} solved`);

  return `
    <article class="card">
      <div class="card-header">
        <div class="card-title-row">
          <img src="assets/logos/${getPlatformLogo(p.platform)}" alt="${escapeHtml(p.platform)}" class="platform-logo">
          <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" class="card-title">
            ${escapeHtml(p.title)}
          </a>
        </div>
        <div class="card-badges">
          ${diffText ? `<span class="diff-badge ${diffClass}">${escapeHtml(diffText)}</span>` : ""}
          ${sourceBadge}
        </div>
      </div>

      ${reason ? `<div class="reason-banner">💡 ${escapeHtml(reason)}</div>` : ""}
      ${p.excerpt ? `<p class="card-excerpt">${escapeHtml(p.excerpt)}</p>` : ""}

      ${tagsHtml ? `<div class="card-tags">${tagsHtml}</div>` : ""}

      <div class="card-footer">
        <div class="platform-tag">
          <span>Source: <strong>${escapeHtml(p.platform)}</strong>${extraMeta.length ? ` · ${extraMeta.join(" · ")}` : ""}</span>
          ${showScore && p.semanticScore ? `<span class="score-tag">${escapeHtml(p.semanticScore)}% Match</span>` : ""}
        </div>
        <button type="button" class="similar-btn" data-url="${escapeHtml(p.url)}" data-id="${p.id ?? ""}">
          ⇄ Find Similar
        </button>
      </div>
    </article>
  `;
}

// ─────────────────────────────────────────────
// Render Search Results
// ─────────────────────────────────────────────

function renderResults() {
  let filtered = [...allResults];

  const pVal = platformFilter.value;
  if (pVal !== "all") filtered = filtered.filter((r) => r.platform === pVal);

  const dVal = difficultyFilter.value;
  if (dVal !== "all") filtered = filtered.filter((r) => r.difficulty === dVal);

  const tVal = tagFilter.value;
  if (tVal !== "all") {
    filtered = filtered.filter((r) => (r.tags || []).some((t) => t.toLowerCase() === tVal.toLowerCase()));
  }

  const sVal = sortBy.value;
  if (sVal === "title-asc") {
    filtered.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sVal === "rating-asc") {
    filtered.sort((a, b) => (a.rating ?? 9999) - (b.rating ?? 9999));
  } else if (sVal === "rating-desc") {
    filtered.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
  } else {
    filtered.sort((a, b) => parseFloat(b.score || 0) - parseFloat(a.score || 0));
  }

  const totalCount = filtered.length;
  const visibleCount = Math.min(currentPage * RESULTS_PER_PAGE, totalCount);
  const pageItems = filtered.slice(0, visibleCount);

  resultsMeta.classList.remove("hidden");
  const latStr = lastMeta?.latencyMs != null ? ` · ${lastMeta.latencyMs}ms` : "";
  const modeStr = similarActive
    ? " · Vector Neighbors"
    : lastMeta?.mode ? ` · ${lastMeta.mode.toUpperCase()}` : "";
  resultsMeta.textContent = `Showing ${visibleCount} of ${totalCount} matching problems${modeStr}${latStr}`;

  loadMoreBtn.classList.toggle("hidden", visibleCount >= totalCount);

  if (totalCount === 0) {
    resultsDiv.innerHTML = `<div class="initial-msg">No problems match the current filters. Try widening difficulty or topic tag.</div>`;
    return;
  }

  resultsDiv.innerHTML = pageItems.map((p) => renderProblemCard(p)).join("");
}

// ─────────────────────────────────────────────
// Execute Search & Similar Requests
// ─────────────────────────────────────────────

async function runSearch(query) {
  spinner.classList.remove("hidden");
  resultsDiv.innerHTML = "";
  resultsMeta.classList.add("hidden");
  loadMoreBtn.classList.add("hidden");
  similarBanner.classList.add("hidden");
  similarActive = false;

  saveToHistory(query);

  try {
    const response = await fetch("/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        mode: searchModeSelect.value,
        platform: platformFilter.value,
        difficulty: difficultyFilter.value,
        tag: tagFilter.value,
        k: 80,
      }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || errData.message || `Server error: ${response.status}`);
    }

    const data = await response.json();
    allResults = data.results || [];
    lastMeta = data.meta || null;
    currentPage = 1;

    if (lastMeta?.latencyMs != null) {
      document.getElementById("stat-latency").textContent = `${lastMeta.latencyMs}ms`;
    }

    renderResults();
  } catch (err) {
    console.error("Search failed:", err);
    resultsDiv.innerHTML = `<div class="rec-error">⚠️ ${escapeHtml(err.message)}</div>`;
  } finally {
    spinner.classList.add("hidden");
  }
}

async function runFindSimilar({ url, id }) {
  switchTab("search");
  spinner.classList.remove("hidden");
  resultsDiv.innerHTML = "";
  resultsMeta.classList.add("hidden");
  loadMoreBtn.classList.add("hidden");

  if (!similarActive) {
    lastSearchBackup = { allResults, lastMeta, currentPage };
  }

  try {
    const body = url ? { url, k: 18 } : { id: Number(id), k: 18 };
    const res = await fetch("/similar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "Could not find similar problems");
    }

    const data = await res.json();
    similarActive = true;
    similarSourceTitle.textContent = `${data.source.title} (${data.source.platform}${data.source.rating ? ` · ${data.source.rating}` : ""})`;
    similarBanner.classList.remove("hidden");

    allResults = data.results || [];
    lastMeta = { latencyMs: data.meta?.latencyMs, mode: "similar" };
    currentPage = 1;

    // Reset filters so cross-platform similar problems shine
    platformFilter.value = "all";
    difficultyFilter.value = "all";
    tagFilter.value = "all";
    sortBy.value = "relevance";

    if (lastMeta?.latencyMs != null) {
      document.getElementById("stat-latency").textContent = `${lastMeta.latencyMs}ms`;
    }

    renderResults();
    window.scrollTo({ top: 200, behavior: "smooth" });
  } catch (err) {
    resultsDiv.innerHTML = `<div class="rec-error">⚠️ ${escapeHtml(err.message)}</div>`;
  } finally {
    spinner.classList.add("hidden");
  }
}

// ─────────────────────────────────────────────
// Recommender ("For You" Tab)
// ─────────────────────────────────────────────

recForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const codeforces = document.getElementById("cf-handle").value.trim();
  const leetcode = document.getElementById("lc-handle").value.trim();
  const atcoder = document.getElementById("atc-handle").value.trim();

  if (!codeforces && !leetcode && !atcoder) {
    recError.textContent = "Enter at least one handle (Codeforces, LeetCode, or AtCoder).";
    recError.classList.remove("hidden");
    return;
  }

  recSpinner.classList.remove("hidden");
  recError.classList.add("hidden");
  recWarnings.classList.add("hidden");
  recProfileOutput.classList.add("hidden");
  recResults.innerHTML = "";

  try {
    const res = await fetch("/recommend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codeforces, leetcode, atcoder, count: 5 }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Recommendation failed");

    if (data.warnings?.length) {
      recWarnings.textContent = `Heads up — partial fetch: ${data.warnings.join(" | ")}`;
      recWarnings.classList.remove("hidden");
    }

    const prof = data.profile;
    const platformCards = prof.connectedPlatforms
      .map((cp) => `
        <div class="connected-card">
          <div class="connected-top">
            <img src="assets/logos/${getPlatformLogo(cp.platform)}" alt="" class="platform-logo">
            <strong>${escapeHtml(cp.platform)}</strong>
            <span class="handle-muted">@${escapeHtml(cp.handle)}</span>
          </div>
          <div class="connected-stats">
            <span>Est. Rating: <strong>${cp.rating}</strong></span>
            <span>Solved: <strong>${cp.solvedCount}</strong></span>
          </div>
          ${cp.breakdown ? `<div class="lc-split">E: ${cp.breakdown.easy} · M: ${cp.breakdown.medium} · H: ${cp.breakdown.hard}</div>` : ""}
        </div>
      `)
      .join("");

    const strengthChips = prof.strengths.length
      ? prof.strengths.map((s) => `<span class="skill-pill skill-strong">${escapeHtml(s.tag)} (${s.solved})</span>`).join("")
      : `<span class="handle-muted">Not enough tag data yet</span>`;

    const weakChips = prof.weakTopics
      .map((w) => `<span class="skill-pill skill-weak">${escapeHtml(w.tag)} (${w.solved})</span>`)
      .join("");

    recProfileOutput.innerHTML = `
      <div class="profile-summary">
        <div class="profile-metrics">
          <div class="p-metric">
            <span class="perf-label">Unified Est. Rating</span>
            <span class="perf-value">${prof.estimatedRating}</span>
          </div>
          <div class="p-metric">
            <span class="perf-label">Growth Target Zone</span>
            <span class="perf-value">${prof.targetRange[0]}–${prof.targetRange[1]}</span>
          </div>
          <div class="p-metric">
            <span class="perf-label">Total Solved</span>
            <span class="perf-value">${prof.totalSolved.toLocaleString()}</span>
          </div>
          <div class="p-metric">
            <span class="perf-label">Analysis Latency</span>
            <span class="perf-value">${data.meta?.latencyMs ?? "—"}ms</span>
          </div>
        </div>
        <div class="connected-grid">${platformCards}</div>
        <div class="skills-row">
          <div>
            <span class="perf-label">Top Strengths</span>
            <div class="pill-wrap">${strengthChips}</div>
          </div>
          <div>
            <span class="perf-label">Weak / Under-Practiced Topics (Targeted Below)</span>
            <div class="pill-wrap">${weakChips}</div>
          </div>
        </div>
      </div>
      <h3 class="rec-heading">Your Next 5 Cross-Platform Problems</h3>
    `;
    recProfileOutput.classList.remove("hidden");

    recResults.innerHTML = data.recommendations
      .map((rec) => renderProblemCard(rec, { reason: rec.reason, showScore: false }))
      .join("");
  } catch (err) {
    recError.textContent = `⚠️ ${err.message}`;
    recError.classList.remove("hidden");
  } finally {
    recSpinner.classList.add("hidden");
  }
});

// ─────────────────────────────────────────────
// Event Listeners
// ─────────────────────────────────────────────

searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = queryInput.value.trim();
  if (q) runSearch(q);
});

searchModeSelect.addEventListener("change", () => {
  const q = queryInput.value.trim();
  if (q && !similarActive) runSearch(q);
});

platformFilter.addEventListener("change", () => {
  if (!similarActive && queryInput.value.trim()) runSearch(queryInput.value.trim());
  else renderResults();
});

difficultyFilter.addEventListener("change", () => {
  if (!similarActive && queryInput.value.trim()) runSearch(queryInput.value.trim());
  else renderResults();
});

tagFilter.addEventListener("change", () => {
  if (!similarActive && queryInput.value.trim()) runSearch(queryInput.value.trim());
  else renderResults();
});

sortBy.addEventListener("change", renderResults);

loadMoreBtn.addEventListener("click", () => {
  currentPage++;
  renderResults();
});

clearSimilarBtn.addEventListener("click", () => {
  similarBanner.classList.add("hidden");
  similarActive = false;
  if (lastSearchBackup) {
    allResults = lastSearchBackup.allResults;
    lastMeta = lastSearchBackup.lastMeta;
    currentPage = lastSearchBackup.currentPage;
    renderResults();
  } else {
    allResults = [];
    resultsMeta.classList.add("hidden");
    resultsDiv.innerHTML = `<div class="initial-msg">Press <kbd>/</kbd> to focus search.</div>`;
  }
});

// Event delegation for history, example chips, tag chips, and Find Similar
document.addEventListener("click", (e) => {
  const queryChip = e.target.closest("[data-query]");
  if (queryChip) {
    queryInput.value = queryChip.dataset.query;
    switchTab("search");
    runSearch(queryChip.dataset.query);
    return;
  }

  const simBtn = e.target.closest(".similar-btn");
  if (simBtn) {
    runFindSimilar({ url: simBtn.dataset.url, id: simBtn.dataset.id });
    return;
  }

  const tagBtn = e.target.closest(".tag-chip");
  if (tagBtn) {
    const tag = tagBtn.dataset.tag;
    switchTab("search");
    if ([...tagFilter.options].some((o) => o.value === tag)) {
      tagFilter.value = tag;
    }
    queryInput.value = tag;
    runSearch(tag);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement.tagName !== "INPUT") {
    e.preventDefault();
    switchTab("search");
    queryInput.focus();
  }
});

// Init
renderHistory();
loadStatsAndFacets();
console.log("DSA Search V3 Client Initialized");
