// Minimal landing page hydration + "/" shortcut (external for strict CSP)
const lpInput = document.getElementById("lp-query-input");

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
