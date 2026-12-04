import { lazy, Suspense, useEffect, useState } from "react";
import { api, useLatest } from "./api/client";
import type { NetworkResponse } from "./api/types";
import DisruptionLab from "./views/DisruptionLab";

const OpeningStock = lazy(() => import("./views/OpeningStock"));
const Replenishment = lazy(() => import("./views/Replenishment"));
const PolicyBenchmark = lazy(() => import("./views/PolicyBenchmark"));

type ViewId = "lab" | "opening" | "replenishment" | "benchmark";
const VIEWS: [ViewId, string][] = [
  ["lab", "Network and Disruption Lab"],
  ["opening", "Opening Stock"],
  ["replenishment", "Replenishment"],
  ["benchmark", "Policy Benchmark"],
];

function initialView(): ViewId {
  const v = new URLSearchParams(window.location.search).get("view");
  return VIEWS.some(([id]) => id === v) ? (v as ViewId) : "lab";
}

export default function App() {
  const net = useLatest<NetworkResponse>();
  const [view, setView] = useState<ViewId>(initialView);
  const prefersReduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [reducedMotion, setReducedMotion] = useState<boolean>(!!prefersReduced);

  useEffect(() => {
    net.run("network", (s) => api.get<NetworkResponse>("/api/network", s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("view", view);
    window.history.replaceState(null, "", url);
  }, [view]);

  return (
    <div className={`app${reducedMotion ? " reduce-motion" : ""}`}>
      <header className="topbar">
        <div className="brand">
          <h1>Repair Readiness Planner</h1>
          <small>Independent portfolio project. Not affiliated with Tesla.</small>
        </div>
        <nav className="tabs" role="tablist" aria-label="Views">
          {VIEWS.map(([id, label]) => (
            <button key={id} role="tab" className="tab" aria-selected={view === id} onClick={() => setView(id)} data-testid={`tab-${id}`}>
              {label}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        <div className="prefs">
          <label>
            <input type="checkbox" checked={reducedMotion} onChange={(e) => setReducedMotion(e.target.checked)} data-testid="reduced-motion" />
            Reduced motion
          </label>
          <span className="synthetic-tag">Synthetic data</span>
        </div>
      </header>
      {net.error && (
        <div className="empty">
          <div className="error-box" role="alert">
            <span>{net.error}</span>
            <button className="btn" onClick={net.retry}>Retry</button>
          </div>
        </div>
      )}
      {!net.data && !net.error && <div className="empty">Loading network</div>}
      {net.data && (
        <Suspense fallback={<div className="empty">Loading view</div>}>
          {view === "lab" && <DisruptionLab net={net.data.network} reducedMotion={reducedMotion} />}
          {view === "opening" && <OpeningStock net={net.data.network} reducedMotion={reducedMotion} />}
          {view === "replenishment" && <Replenishment net={net.data.network} reducedMotion={reducedMotion} />}
          {view === "benchmark" && <PolicyBenchmark net={net.data.network} reducedMotion={reducedMotion} />}
        </Suspense>
      )}
    </div>
  );
}
