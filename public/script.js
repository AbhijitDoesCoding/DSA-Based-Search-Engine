// ─────────────────────────────────────────────
// DSA Search Workspace Client (XSS-hardened, CSP-clean)
// ─────────────────────────────────────────────

const searchForm = document.getElementById("search-form");
const queryInput = document.getElementById("query-input");
const searchModeSelect = document.getElementById("search-mode");
const platformFilter = document.getElementById("platform-filter");
const difficultyFilter = document.getElementById("difficulty-filter");
const tagFilter = document.getElementById("tag-filter");
const sortBy = document.getElementById("sort-by");

const chipRow = document.getElementById("chip-row");
const resultsDiv = document.getElementById("results");
const resultsMeta = document.getElementById("results-meta");
const spinner = document.getElementById("spinner");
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
const footerStats = document.getElementById("footer-stats");

const HISTORY_KEY = "dsa_search_history_v3";
const RESULTS_PER_PAGE = 15;
const EXAMPLE_QUERIES = [
  "1800 dp trees",
  "sliding window maximum",
  "shortest path weighted graph",
  "lowest common ancestor",
];

let allResults = [];
let lastSearchBackup = null;
let currentPage = 1;
let lastMeta = null;
let similarActive = false;
let indexSummaryText = "BM25 + bge-small-en-v1.5 (RRF)";

function escapeHtml(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpUrl(raw = "") {
  try {
    const u = new URL(String(raw));
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
    return "#";
  } catch {
    return "#";
  }
}

function getPlatformCode(platform = "") {
  const p = String(platform).toLowerCase();
  if (p.includes("codeforces")) return "CF";
  if (p.includes("leetcode")) return "LC";
  if (p.includes("atcoder")) return "AC";
  if (p.includes("cses")) return "CS";
  return "??";
}

function formatDateShort(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function updateFooter(latencyLabel = null) {
  footerStats.textContent = latencyLabel
    ? `${indexSummaryText} · last: ${latencyLabel}`
    : indexSummaryText;
}

// ─────────────────────────────────────────────
// Tabs
// ─────────────────────────────────────────────

const tabButtons = [...document.querySelectorAll(".mode-tab")];

function switchTab(tabName) {
  tabButtons.forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.getElementById("tab-search").classList.toggle("hidden", tabName !== "search");
  document.getElementById("tab-recommend").classList.toggle("hidden", tabName !== "recommend");
}

tabButtons.forEach((btn, i) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  btn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = tabButtons[(i + (e.key === "ArrowRight" ? 1 : -1) + tabButtons.length) % tabButtons.length];
      next.focus();
      switchTab(next.dataset.tab);
    }
  });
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
      const total = Number(stats.totalProblems) || 0;
      document.getElementById("hero-count").textContent = total.toLocaleString();
      const synced = formatDateShort(stats.lastUpdated);
      indexSummaryText = `${total.toLocaleString()} indexed · ${stats.model || "bge-small-en-v1.5"}${synced ? ` · synced ${synced}` : ""}`;
      updateFooter();
    }

    if (facetsRes.ok) {
      const facets = await facetsRes.json();
      platformFilter.innerHTML =
        `<option value="all">All</option>` +
        (facets.platforms || [])
          .map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`)
          .join("");

      tagFilter.innerHTML =
        `<option value="all">All</option>` +
        (facets.tags || [])
          .map((t) => `<option value="${escapeHtml(t.tag)}">${escapeHtml(t.tag)} (${escapeHtml(Number(t.count) || 0)})</option>`)
          .join("");
    }
  } catch (err) {
    console.warn("Could not hydrate stats/facets:", err);
  }
}

// ─────────────────────────────────────────────
// Single Chip Row (RECENT when present, else TRY)
// ─────────────────────────────────────────────

function getHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((q) => typeof q === "string" && q.trim().length > 0).slice(0, 5);
  } catch {
    return [];
  }
}

function saveToHistory(query) {
  try {
    const clean = String(query).trim().slice(0, 120);
    if (!clean) return;
    const history = [clean, ...getHistory().filter((q) => q !== clean)].slice(0, 5);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Ignore storage quota/privacy mode errors
  }
  renderChipRow();
}

function renderChipRow() {
  const history = getHistory();
  const isRecent = history.length > 0;
  const items = isRecent ? history : EXAMPLE_QUERIES;
  chipRow.innerHTML =
    `<span class="chip-label">${isRecent ? "Recent:" : "Try:"}</span>` +
    items
      .map((q) => `<button type="button" class="text-chip" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>`)
      .join("");
}

// ─────────────────────────────────────────────
// Clean 3-Level Card Renderer (strictly escaped)
// ─────────────────────────────────────────────

function renderProblemCard(p, { reason = null, showMetaScore = true } = {}) {
  const code = getPlatformCode(p.platform);
  const safeUrl = escapeHtml(safeHttpUrl(p.url));
  const ratingLabel = p.rating != null
    ? String(p.rating)
    : p.difficulty
      ? String(p.difficulty)
      : "";
  const isHard = p.difficulty === "hard";

  const tags = Array.isArray(p.tags) ? p.tags.slice(0, 4) : [];
  const tagsHtml = tags
    .map((t) => `<button type="button" class="tag-link" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`)
    .join("");

  const metaParts = [escapeHtml(p.platform || "Other")];
  if (p.acRate != null) metaParts.push(`${escapeHtml(p.acRate)}% AC`);
  else if (p.solvedCount != null) metaParts.push(`${escapeHtml(Number(p.solvedCount).toLocaleString())} solved`);

  if (showMetaScore) {
    if (p.matchSource === "both") {
      metaParts.push(`<span class="meta-source">hybrid</span>`);
    } else if (p.matchSource === "keyword") {
      metaParts.push("bm25");
    } else if (p.matchSource === "semantic" && p.vectorScore != null) {
      metaParts.push(`${escapeHtml(p.vectorScore)}%`);
    } else if (similarActive && p.semanticScore != null) {
      metaParts.push(`${escapeHtml(p.semanticScore)}%`);
    }
  }

  const safeId = Number.isInteger(p.id) ? String(p.id) : "";

  return `
    <article class="card">
      <div class="card-top">
        <div class="card-title-group">
          <span class="plat-code" title="${escapeHtml(p.platform)}">${escapeHtml(code)}</span>
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="card-title">
            ${escapeHtml(p.title)}
          </a>
        </div>
        <div class="card-right">
          ${ratingLabel ? `<span class="rating-mono ${isHard ? "is-hard" : ""}">${escapeHtml(ratingLabel)}</span>` : ""}
          <button type="button" class="similar-btn" data-url="${safeUrl}" data-id="${escapeHtml(safeId)}">Similar</button>
        </div>
      </div>
      ${reason ? `<p class="card-reason">${escapeHtml(reason)}</p>` : (p.excerpt ? `<p class="card-excerpt">${escapeHtml(p.excerpt)}</p>` : "")}
      <div class="card-meta">
        <div class="card-tags">${tagsHtml}</div>
        <div class="meta-right">${metaParts.join(" · ")}</div>
      </div>
    </article>
  `;
}

// ─────────────────────────────────────────────
// Render Search Results
// ─────────────────────────────────────────────

function renderResults() {
  let filtered = [...allResults];

  // Re-filter locally when browsing Similar results (server already filters /search)
  if (similarActive) {
    const pVal = platformFilter.value;
    if (pVal !== "all") filtered = filtered.filter((r) => r.platform === pVal);

    const dVal = difficultyFilter.value;
    if (dVal !== "all") filtered = filtered.filter((r) => r.difficulty === dVal);

    const tVal = tagFilter.value;
    if (tVal !== "all") {
      filtered = filtered.filter((r) =>
        (r.tags || []).some((t) => String(t).toLowerCase() === tVal.toLowerCase())
      );
    }
  }

  const sVal = sortBy.value;
  if (sVal === "title-asc") {
    filtered.sort((a, b) => String(a.title).localeCompare(String(b.title)));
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

  const modeLabel = similarActive ? "vector neighbors" : (lastMeta?.mode || "hybrid");
  const latLabel = lastMeta?.latencyMs != null ? `${Number(lastMeta.latencyMs)}ms` : "";
  resultsMeta.classList.remove("hidden");
  resultsMeta.innerHTML =
    `<span>${escapeHtml(visibleCount)} of ${escapeHtml(totalCount)} results</span>` +
    `<span>${escapeHtml(modeLabel)}${latLabel ? ` · ${escapeHtml(latLabel)}` : ""}</span>`;

  loadMoreBtn.classList.toggle("hidden", visibleCount >= totalCount);

  if (totalCount === 0) {
    resultsDiv.innerHTML = `<div class="initial-msg">No problems match these filters. Try resetting difficulty or topic.</div>`;
    return;
  }

  resultsDiv.innerHTML = pageItems.map((p) => renderProblemCard(p)).join("");
}

// ─────────────────────────────────────────────
// API Calls: Search & Similar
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
      throw new Error(errData.error || errData.message || `HTTP ${response.status}`);
    }

    const data = await response.json();
    allResults = data.results || [];
    lastMeta = data.meta || null;
    currentPage = 1;

    if (lastMeta?.latencyMs != null) updateFooter(`${Number(lastMeta.latencyMs)}ms`);
    renderResults();
  } catch (err) {
    resultsDiv.innerHTML = `<div class="status-msg">Error: ${escapeHtml(err.message)}</div>`;
  } finally {
    spinner.classList.add("hidden");
  }
}

async function runFindSimilar({ url, id }) {
  if (!similarActive) {
    lastSearchBackup = {
      query: queryInput.value,
      allResults,
      lastMeta,
      currentPage,
      platform: platformFilter.value,
      difficulty: difficultyFilter.value,
      tag: tagFilter.value,
      sort: sortBy.value,
    };
  }

  switchTab("search");
  spinner.classList.remove("hidden");
  resultsDiv.innerHTML = "";
  resultsMeta.classList.add("hidden");
  loadMoreBtn.classList.add("hidden");

  try {
    const body = url && url !== "#" ? { url, k: 18 } : { id: Number(id), k: 18 };
    const res = await fetch("/similar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "Could not load similar problems");
    }

    const data = await res.json();
    similarActive = true;
    similarSourceTitle.textContent = `${data.source.title}${data.source.rating ? ` (${data.source.rating})` : ""}`;
    similarBanner.classList.remove("hidden");

    allResults = data.results || [];
    lastMeta = { latencyMs: data.meta?.latencyMs, mode: "similar" };
    currentPage = 1;

    platformFilter.value = "all";
    difficultyFilter.value = "all";
    tagFilter.value = "all";
    sortBy.value = "relevance";

    if (lastMeta?.latencyMs != null) updateFooter(`${Number(lastMeta.latencyMs)}ms`);
    renderResults();
    similarBanner.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (err) {
    resultsDiv.innerHTML = `<div class="status-msg">Error: ${escapeHtml(err.message)}</div>`;
  } finally {
    spinner.classList.add("hidden");
  }
}

// ─────────────────────────────────────────────
// Recommender ("Recommend" Tab)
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
      recWarnings.textContent = `Partial data: ${data.warnings.join(" · ")}`;
      recWarnings.classList.remove("hidden");
    }

    const prof = data.profile;
    const connectedLine = (prof.connectedPlatforms || [])
      .map((cp) => {
        const extra = cp.breakdown
          ? ` (E${escapeHtml(cp.breakdown.easy)}/M${escapeHtml(cp.breakdown.medium)}/H${escapeHtml(cp.breakdown.hard)})`
          : "";
        return `<span><strong>${escapeHtml(cp.platform)}</strong> @${escapeHtml(cp.handle)} · ${escapeHtml(cp.solvedCount)} solved${extra}</span>`;
      })
      .join("");

    const strongText = prof.strengths?.length
      ? prof.strengths.map((s) => `${s.tag} (${s.solved})`).join(", ")
      : "—";
    const weakText = (prof.weakTopics || [])
      .map((w) => `${w.tag} (${w.solved})`)
      .join(", ");

    const rangeLow = escapeHtml(prof.targetRange?.[0] ?? "—");
    const rangeHigh = escapeHtml(prof.targetRange?.[1] ?? "—");
    const lat = escapeHtml(data.meta?.latencyMs ?? "—");

    recProfileOutput.innerHTML = `
      <div class="profile-strip">
        <div class="profile-metrics">
          <div class="p-metric">
            <span class="p-label">Est. Rating</span>
            <span class="p-value accent">${escapeHtml(prof.estimatedRating)}</span>
          </div>
          <div class="p-metric">
            <span class="p-label">Target Band</span>
            <span class="p-value">${rangeLow}–${rangeHigh}</span>
          </div>
          <div class="p-metric">
            <span class="p-label">Total Solved</span>
            <span class="p-value">${escapeHtml(Number(prof.totalSolved || 0).toLocaleString())}</span>
          </div>
          <div class="p-metric">
            <span class="p-label">Latency</span>
            <span class="p-value">${lat}ms</span>
          </div>
        </div>
        <div class="connected-line">${connectedLine}</div>
        <div class="skills-line">
          <div><span class="sk-key">Strengths:</span>${escapeHtml(strongText)}</div>
          <div><span class="sk-key sk-target">Target topics:</span>${escapeHtml(weakText)}</div>
        </div>
      </div>
      <p class="section-label">Recommended (5)</p>
    `;
    recProfileOutput.classList.remove("hidden");

    if (data.meta?.latencyMs != null) updateFooter(`${Number(data.meta.latencyMs)}ms`);
    recResults.innerHTML = (data.recommendations || [])
      .map((rec) => renderProblemCard(rec, { reason: rec.reason, showMetaScore: false }))
      .join("");

    recProfileOutput.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    recError.textContent = `Error: ${err.message}`;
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
  if (!similarActive && queryInput.value.trim()) runSearch(queryInput.value.trim());
});

[platformFilter, difficultyFilter, tagFilter].forEach((sel) => {
  sel.addEventListener("change", () => {
    if (!similarActive && queryInput.value.trim()) runSearch(queryInput.value.trim());
    else renderResults();
  });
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
    queryInput.value = lastSearchBackup.query;
    platformFilter.value = lastSearchBackup.platform;
    difficultyFilter.value = lastSearchBackup.difficulty;
    tagFilter.value = lastSearchBackup.tag;
    sortBy.value = lastSearchBackup.sort;
    allResults = lastSearchBackup.allResults;
    lastMeta = lastSearchBackup.lastMeta;
    currentPage = lastSearchBackup.currentPage;
    updateFooter(lastMeta?.latencyMs != null ? `${Number(lastMeta.latencyMs)}ms` : null);
    renderResults();
  } else {
    allResults = [];
    resultsMeta.classList.add("hidden");
    resultsDiv.innerHTML = `<div class="initial-msg">Press <kbd>/</kbd> to focus search.</div>`;
  }
});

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

  const tagBtn = e.target.closest(".tag-link");
  if (tagBtn) {
    const tag = tagBtn.dataset.tag;
    similarBanner.classList.add("hidden");
    similarActive = false;
    switchTab("search");
    tagFilter.value = [...tagFilter.options].some((o) => o.value === tag) ? tag : "all";
    queryInput.value = tag;
    runSearch(tag);
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) {
    return;
  }
  e.preventDefault();
  switchTab("search");
  queryInput.focus();
});

// ─────────────────────────────────────────────
// Init (+ /_ launch loader + /app?q=... and /app#recommend handoffs from /)
// ─────────────────────────────────────────────

const appSplash = document.getElementById("splash-loader");
const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
let showAppSplash = false;
try {
  if (sessionStorage.getItem("dsa_nav_splash") === "1") {
    sessionStorage.removeItem("dsa_nav_splash");
    showAppSplash = true;
  } else if (sessionStorage.getItem("dsa_intro_seen") !== "1") {
    sessionStorage.setItem("dsa_intro_seen", "1");
    showAppSplash = true;
  }
} catch {}

if (appSplash && showAppSplash && !prefersReducedMotion) {
  appSplash.classList.remove("is-hidden");
  appSplash.classList.add("is-playing");
  window.setTimeout(() => {
    appSplash.classList.add("is-hidden");
    appSplash.classList.remove("is-playing");
  }, 680);
}

renderChipRow();
loadStatsAndFacets().then(() => {
  if (window.location.hash === "#recommend") {
    switchTab("recommend");
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const initialQ = (params.get("q") || "").trim().slice(0, 500);
  if (initialQ) {
    queryInput.value = initialQ;
    runSearch(initialQ);
  }
});
