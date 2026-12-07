import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, useLatest } from "./api/client";
import type { NetworkResponse } from "./api/types";
import { migrateUrl, setViewParams, viewFromUrl, type ViewId } from "./lib/links";
import { ScenarioProvider } from "./state/scenario";
import { ScenarioBar } from "./components/ScenarioBar";
import Leadership from "./views/Leadership";
import Planner from "./views/Planner";

const DigitalTwin = lazy(() => import("./views/DigitalTwin"));
const Forecast = lazy(() => import("./views/Forecast"));

const VIEWS: [ViewId, string][] = [
  ["leadership", "Leadership"],
  ["planner", "Planner"],
  ["twin", "Digital Twin"],
  ["forecast", "Forecast & Impact"],
];

function initialView(): ViewId {
  migrateUrl();
  return viewFromUrl(window.location.search);
}

export default function App() {
  const net = useLatest<NetworkResponse>();
  const [view, setViewRaw] = useState<ViewId>(initialView);
  const prefersReduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [reducedMotion, setReducedMotion] = useState<boolean>(!!prefersReduced);

  useEffect(() => {
    net.run("network", (s) => api.get<NetworkResponse>("/api/network", s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setView = useCallback((v: ViewId) => {
    setViewRaw(v);
    window.scrollTo({ top: 0 });
  }, []);

  // the address keeps the scenario on every view, plus the view's own parameters
  useEffect(() => {
    setViewParams(view);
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
        <ScenarioProvider net={net.data.network} view={view} setView={setView} reducedMotion={reducedMotion}>
          <ScenarioBar />
          <main className="page" data-view={view}>
            <Suspense fallback={<div className="empty">Loading view</div>}>
              {view === "leadership" && <Leadership />}
              {view === "planner" && <Planner />}
              {view === "twin" && <DigitalTwin />}
              {view === "forecast" && <Forecast />}
            </Suspense>
          </main>
        </ScenarioProvider>
      )}
    </div>
  );
}
