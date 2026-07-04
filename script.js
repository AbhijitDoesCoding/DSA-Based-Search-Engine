/**
 * script.js  (V2 — Semantic Search Frontend)
 * 
 * Enhancements over V1:
 *  - Displays real semantic similarity score with color-coded badge
 *  - Shows actual search latency in ms from server
 *  - Staggered card entry animations
 *  - Example query chips
 *  - Excerpt display under each result
 *  - Improved error UX
 */

// ─────────────────────────────────────────────
// DOM References
// ─────────────────────────────────────────────

const searchForm      = document.getElementById("search-form");
const queryInput      = document.getElementById("query-input");
const resultsDiv      = document.getElementById("results");
const resultsMetaBar  = document.getElementById("results-meta-bar");
const resultsMeta     = document.getElementById("results-meta");
const spinner         = document.getElementById("spinner");
const platformFilter  = document.getElementById("platform-filter");
const sortBy          = document.getElementById("sort-by");
const recentSearches  = document.getElementById("recent-searches");
const loadMoreBtn     = document.getElementById("load-more-btn");
const latencyBadge    = document.getElementById("latency-badge");
const latencyVal      = document.getElementById("latency-val");
const exampleQueries  = document.getElementById("example-queries");

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────

const HISTORY_KEY      = "dsa_v2_search_history";
const RESULTS_PER_PAGE = 15;

// ─────────────────────────────────────────────
// State
// ─────────────────────────────────────────────

let allResults  = [];
let currentPage = 1;
let lastLatency = null;

// ─────────────────────────────────────────────
// Utility
// ─────────────────────────────────────────────

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function getPlatformLogo(platform) {
  const p = (platform || "").toLowerCase();
  if (p.includes("leetcode"))   return "leetcode.png";
  if (p.includes("codeforces")) return "codeforces.png";
  if (p.includes("cses"))       return "cses.png";
  if (p.includes("atcoder"))    return "atcoder.jpeg";
  return "codeforces.png";
}

/**
 * Returns a score badge class based on semantic similarity score
 * @param {number} score — 0..1
 */
function scoreBadgeClass(score) {
  if (score >= 0.65) return "high";
  if (score >= 0.45) return "mid";
  return "low";
}

/**
 * Returns a human-readable score label
 * @param {number} score — 0..1
 */
function scoreLabel(score) {
  if (score >= 0.80) return "Excellent match";
  if (score >= 0.65) return "Strong match";
  if (score >= 0.50) return "Good match";
  if (score >= 0.35) return "Partial match";
  return "Weak match";
}

// ─────────────────────────────────────────────
// Search History
// ─────────────────────────────────────────────

function saveToHistory(query) {
  let history = getHistory();
  history = [query, ...history.filter(q => q !== query)].slice(0, 6);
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
  if (!history.length) {
    recentSearches.innerHTML = "";
    return;
  }
  recentSearches.innerHTML = history.map(q =>
    `<button class="recent-chip" data-query="${escapeHtml(q)}" role="listitem" type="button">${escapeHtml(q)}</button>`
  ).join("");
}

// ─────────────────────────────────────────────
// Result Rendering
// ─────────────────────────────────────────────

function renderResults() {
  let filtered = [...allResults];

  // Platform filter
  const pVal = platformFilter.value;
  if (pVal !== "all") {
    filtered = filtered.filter(r => r.platform === pVal);
  }

  // Sort
  const sVal = sortBy.value;
  if (sVal === "title-asc") {
    filtered.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sVal === "title-desc") {
    filtered.sort((a, b) => b.title.localeCompare(a.title));
  } else {
    // relevance (default) — already sorted by server, keep order
    filtered.sort((a, b) => parseFloat(b.score) - parseFloat(a.score));
  }

  const totalCount   = filtered.length;
  const visibleCount = Math.min(currentPage * RESULTS_PER_PAGE, totalCount);
  const visible      = filtered.slice(0, visibleCount);

  // Meta bar
  resultsMetaBar.classList.remove("hidden");
  resultsMeta.innerHTML = `Showing <span>${visibleCount}</span> of <span>${totalCount}</span> semantically matched problems`;

  // Latency
  if (lastLatency !== null) {
    latencyBadge.classList.remove("hidden");
    latencyVal.textContent = lastLatency;
  }

  // Load more button
  if (visibleCount < totalCount) {
    loadMoreBtn.classList.remove("hidden");
  } else {
    loadMoreBtn.classList.add("hidden");
  }

  if (totalCount === 0) {
    resultsDiv.innerHTML = `<div class="no-results">No problems found matching your criteria.</div>`;
    return;
  }

  resultsDiv.innerHTML = visible.map((p, i) => {
    const score     = parseFloat(p.score || 0);
    const scoreNum  = parseFloat(p.semanticScore || (score * 100).toFixed(1));
    const badgeClass = scoreBadgeClass(score);
    const label     = scoreLabel(score);
    const excerpt   = p.excerpt ? escapeHtml(p.excerpt.slice(0, 160)) : "";
    const delay     = Math.min(i * 30, 300); // stagger up to 300ms

    return `
      <article class="card" style="animation-delay: ${delay}ms" aria-label="${escapeHtml(p.title)}">
        <div class="card-header">
          <img
            src="assets/logos/${getPlatformLogo(p.platform)}"
            alt="${escapeHtml(p.platform)} logo"
            class="platform-logo"
            loading="lazy"
          >
          <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" class="card-title">
            ${escapeHtml(p.title)}
          </a>
        </div>
        ${excerpt ? `<div class="card-excerpt">${excerpt}…</div>` : ""}
        <div class="card-footer">
          <div class="card-left-tags">
            <span class="platform-tag">${escapeHtml(p.platform)}</span>
          </div>
          <span class="score-badge ${badgeClass}" title="${label}">
            ◉ ${scoreNum}% match
          </span>
        </div>
      </article>
    `;
  }).join("");
}

// ─────────────────────────────────────────────
// Search
// ─────────────────────────────────────────────

async function doSearch(query) {
  if (!query.trim()) return;

  spinner.classList.remove("hidden");
  resultsDiv.innerHTML = "";
  resultsMetaBar.classList.add("hidden");
  latencyBadge.classList.add("hidden");
  loadMoreBtn.classList.add("hidden");

  saveToHistory(query);

  try {
    const response = await fetch("/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, k: 60 }),
    });

    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || err.message || `Server error ${response.status}`);
    }

    const data    = await response.json();
    allResults    = data.results || [];
    lastLatency   = data.meta?.latencyMs ?? null;
    currentPage   = 1;

    renderResults();

  } catch (err) {
    console.error("Search failed:", err);
    resultsDiv.innerHTML = `
      <div class="error-msg">
        ⚠️ ${escapeHtml(err.message)}<br>
        <small style="opacity:0.6;margin-top:8px;display:block">
          Make sure the server is running and the index is built (<code>npm run build-index</code>).
        </small>
      </div>
    `;
  } finally {
    spinner.classList.add("hidden");
  }
}

// ─────────────────────────────────────────────
// Event Listeners
// ─────────────────────────────────────────────

searchForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  await doSearch(queryInput.value.trim());
});

platformFilter.addEventListener("change", renderResults);
sortBy.addEventListener("change", renderResults);

loadMoreBtn.addEventListener("click", () => {
  currentPage++;
  renderResults();
});

// History chip clicks
recentSearches.addEventListener("click", (e) => {
  const chip = e.target.closest(".recent-chip");
  if (chip) {
    queryInput.value = chip.dataset.query;
    searchForm.requestSubmit();
  }
});

// Example query chips
exampleQueries.addEventListener("click", (e) => {
  const chip = e.target.closest(".example-chip");
  if (chip) {
    queryInput.value = chip.dataset.query;
    queryInput.focus();
    searchForm.requestSubmit();
  }
});

// Keyboard shortcut: "/" to focus search
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== queryInput) {
    e.preventDefault();
    queryInput.focus();
    queryInput.select();
  }
  if (e.key === "Escape" && document.activeElement === queryInput) {
    queryInput.blur();
  }
});

// ─────────────────────────────────────────────
// Init
// ─────────────────────────────────────────────

renderHistory();
console.log("DSA Search V2 — Semantic Engine Initialized");
console.log("Model: all-MiniLM-L6-v2 | Index: HNSW | Dims: 384");
