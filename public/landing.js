// Minimal landing page hydration, "/" shortcut, and /_ launch fill transition
const lpInput = document.getElementById("lp-query-input");
const lpForm = document.getElementById("lp-search-form");
const splash = document.getElementById("splash-loader");
const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function playSplashAndNavigate(url) {
  if (!splash || prefersReduced) {
    window.location.href = url;
    return;
  }
  splash.classList.remove("is-hidden", "is-playing");
  void splash.offsetWidth; // restart CSS keyframes cleanly
  splash.classList.add("is-playing");
  try { sessionStorage.setItem("dsa_nav_splash", "1"); } catch {}
  window.setTimeout(() => { window.location.href = url; }, 560);
}

// Show fill intro once per session on first landing load
if (splash && !prefersReduced) {
  let seen = false;
  try { seen = sessionStorage.getItem("dsa_intro_seen") === "1"; } catch {}
  if (!seen) {
    try { sessionStorage.setItem("dsa_intro_seen", "1"); } catch {}
    splash.classList.remove("is-hidden");
    splash.classList.add("is-playing");
    window.setTimeout(() => {
      splash.classList.add("is-hidden");
      splash.classList.remove("is-playing");
    }, 760);
  }
}

// Play /_ fill when submitting search from landing page
lpForm?.addEventListener("submit", (e) => {
  const q = (lpInput?.value || "").trim();
  if (!q) return;
  e.preventDefault();
  playSplashAndNavigate(`/app?q=${encodeURIComponent(q)}`);
});

// Play /_ fill on internal /app links (left click, no modifier keys)
document.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const link = e.target.closest('a[href^="/app"]');
  if (!link) return;
  e.preventDefault();
  playSplashAndNavigate(link.getAttribute("href"));
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  e.preventDefault();
  lpInput?.focus();
});

async function hydrateLandingStats() {
  try {
    const res = await fetch("/stats");
    if (!res.ok) return;
    const stats = await res.json();
    const total = Number(stats.totalProblems);
    if (!Number.isFinite(total) || total <= 0) return;

    const formatted = total.toLocaleString();
    document.getElementById("lp-hero-count").textContent = formatted;
    document.getElementById("lp-kpi-count").textContent = formatted;

    const synced = stats.lastUpdated
      ? new Date(stats.lastUpdated).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
      : "";
    document.getElementById("lp-footer-stats").textContent =
      `${formatted} indexed · ${stats.model || "bge-small-en-v1.5"}${synced ? ` · synced ${synced}` : ""}`;
  } catch {
    // Keep static fallbacks
  }
}

hydrateLandingStats();
