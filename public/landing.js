// Minimal landing page hydration + keyboard focus (external for strict CSP)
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
    if (Number.isFinite(total) && total > 0) {
      const formatted = total.toLocaleString();
      document.getElementById("lp-hero-count").textContent = formatted;
      document.getElementById("lp-kpi-count").textContent = formatted;

      const enriched = Number(stats.enrichedProblems) || 0;
      const pct = ((enriched / total) * 100).toFixed(1);
      document.getElementById("lp-kpi-enriched").textContent =
        `${enriched.toLocaleString()} enriched (${pct}%)`;

      const synced = stats.lastUpdated
        ? new Date(stats.lastUpdated).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
        : "";
      document.getElementById("lp-footer-stats").textContent =
        `${formatted} indexed · ${stats.model || "bge-small-en-v1.5"} · 384-dim${synced ? ` · synced ${synced}` : ""}`;
    }

    if (stats.platforms && typeof stats.platforms === "object") {
      const line = document.getElementById("lp-corpus-line");
      line.textContent = "CORPUS: ";
      const entries = Object.entries(stats.platforms).sort((a, b) => b[1] - a[1]);
      entries.forEach(([name, count], idx) => {
        const strong = document.createElement("strong");
        strong.textContent = `${name} ${Number(count).toLocaleString()}`;
        line.appendChild(strong);
        if (idx < entries.length - 1) {
          line.appendChild(document.createTextNode(" · "));
        }
      });
    }
  } catch {
    // Keep static fallbacks during cold start
  }
}

hydrateLandingStats();
