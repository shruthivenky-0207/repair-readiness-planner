import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api, useLatest } from "../api/client";
import type { DemandResponse, Network, NetPlan, OpeningComparison, OpeningGrid } from "../api/types";
import { money, num, pct } from "../lib/format";
import { webglAvailable } from "../scene/Stage";
import type { Bin } from "../scene/FacilityScene";
import { LineChart } from "../components/Charts";

const FacilityScene = lazy(() => import("../scene/FacilityScene"));

type PlanKey = "abc" | "cpsat";
const PLAN_LABEL: Record<PlanKey, string> = { abc: "ABC rule", cpsat: "CP-SAT" };
const SITE_LABEL: Record<string, string> = { "SC-PRR": "Prairie Ridge", "SC-BRZ": "Brazos Bend", "DC-TRN": "Trinity DC pool" };
const SOURCE_LABEL: Record<string, string> = { local: "local stock", pool: "DC pool", mixed: "local and pool", uncovered: "no complete kit" };
const FOCUS_PART = "KIT-DR";

const units = (plan: NetPlan | undefined, site: string, part: string) => plan?.units[site]?.[part] ?? 0;
const pp = (v: number) => `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(1)} pp`;

export default function OpeningStock({ net }: { net: Network; reducedMotion: boolean }) {
  const grid = useLatest<OpeningGrid>();
  const live = useLatest<OpeningComparison>();
  const demand = useLatest<DemandResponse>();
  const [budget, setBudget] = useState<number | null>(null);
  const [lead, setLead] = useState<number | null>(null);
  const [target, setTarget] = useState<string>("");
  const [useLive, setUseLive] = useState(false);
  const [show, setShow] = useState<PlanKey>("cpsat");
  const [site, setSite] = useState("SC-PRR");
  const [picked, setPicked] = useState<string>(FOCUS_PART);

  useEffect(() => {
    grid.run("grid", (s) => api.get<OpeningGrid>("/api/opening/grid", s));
    demand.run("demand", (s) => api.get<DemandResponse>("/api/demand", s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const g = grid.data;
  useEffect(() => {
    if (g && budget === null) {
      const [b, l] = g.default_key.split("|").map(Number);
      setBudget(b);
      setLead(l);
    }
  }, [g, budget]);

  const key = budget !== null && lead !== null ? `${budget}|${lead}` : null;
  const fromGrid = g && key ? g.entries[key] ?? null : null;
  const liveKey = `${budget}|${lead}|${target}`;
  const r: OpeningComparison | null = useLive && live.data && live.key === liveKey ? live.data : fromGrid;
  const isLive = r !== null && r === live.data;

  const solveLive = () => {
    const body = { budget, warehouse_lead_days: lead, critical_target: target ? Number(target) : null };
    setUseLive(true);
    live.run(liveKey, (s) => api.post<OpeningComparison>("/api/opening/solve", body, s));
  };
  const pickSetting = (b: number, l: number) => {
    setBudget(b);
    setLead(l);
    setUseLive(false);
  };

  const plan = r?.plans[show];
  const other = r?.plans[show === "cpsat" ? "abc" : "cpsat"];
  const shownPlan = plan && !plan.infeasible ? plan : undefined;
  const otherPlan = other && !other.infeasible ? other : undefined;

  const bins: Bin[] = useMemo(() => {
    if (!r) return [];
    return net.parts.map((p) => {
      const u = units(shownPlan, site, p.id);
      const cu = units(otherPlan, site, p.id);
      return { part: p, units: u, compareUnits: cu, state: p.id === picked ? "highlight" : u === 0 && cu === 0 ? "dim" : "normal" };
    });
  }, [r, shownPlan, otherPlan, site, picked, net]);

  const d = r?.difference_cpsat_minus_abc_pp ?? null;
  const ready = !!r && !(useLive && live.loading);
  const part = net.parts.find((p) => p.id === picked);
  const supports = net.repair_types.filter((rt) => rt.slots.some((s) => Object.values(s.compatible).some((alts) => alts.includes(picked))));

  return (
    <div className="view" data-testid={ready ? "opening-ready" : "opening-loading"}>
      <section className="stage" aria-label="Opening Stock">
        <div className="stage-head">
          <div className="title">
            <h2>Opening stock: ABC rule or CP-SAT</h2>
            <span className="muted small">Same budget, storage, supply, packs, and parts. Two new centers can share a pool at Trinity DC.</span>
          </div>
          <div className="seg" role="group" aria-label="Plan shown in 3D">
            {(["abc", "cpsat"] as const).map((k) => (
              <button key={k} aria-pressed={show === k} onClick={() => setShow(k)} data-testid={`show-${k}`}>{PLAN_LABEL[k]}</button>
            ))}
          </div>
          <div className="seg" role="group" aria-label="Site shown in 3D">
            {(r?.sites ?? ["SC-PRR", "SC-BRZ", "DC-TRN"]).map((s) => (
              <button key={s} aria-pressed={site === s} onClick={() => setSite(s)} data-testid={`site-${s}`}>{SITE_LABEL[s] ?? s}</button>
            ))}
          </div>
        </div>
        {(grid.loading || live.loading) && <div className="loading-bar" />}
        {r && <PlanSummary r={r} />}
        <div className="scene-wrap" data-testid="facility-scene">
          {bins.length > 0 && (webglAvailable ? (
            <Suspense fallback={<div className="empty">Loading 3D view</div>}>
              <FacilityScene bins={bins} selected={picked} onPick={(id) => id && setPicked(id)} />
            </Suspense>
          ) : (
            <div className="empty" data-testid="webgl-fallback">
              <div className="bin-grid">
                {bins.map((b) => (
                  <button key={b.part.id} className={`btn${b.state === "highlight" ? " on" : ""}`} onClick={() => setPicked(b.part.id)}
                    style={{ opacity: b.state === "dim" ? 0.5 : 1 }}>
                    {b.part.id} {b.units}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="legend">
            <span><i style={{ background: "#4f7cac" }} />Solid bin: {PLAN_LABEL[show]} units at {SITE_LABEL[site]}</span>
            <span><i style={{ background: "transparent", border: "1px solid #1c2730" }} />Wire frame: {PLAN_LABEL[show === "cpsat" ? "abc" : "cpsat"]}</span>
          </div>
        </div>
        {r && <Placement r={r} part={picked} site={site} onSite={setSite} />}
        <div className="timeline opening-controls">
          <label className="small">Budget{" "}
            <select value={budget ?? ""} onChange={(e) => pickSetting(Number(e.target.value), lead ?? 3)} data-testid="opening-budget">
              {(g?.budgets ?? []).map((b) => <option key={b} value={b}>{money(b)}</option>)}
            </select>
          </label>
          <label className="small">DC to center lead time{" "}
            <select value={lead ?? ""} onChange={(e) => pickSetting(budget ?? 18000, Number(e.target.value))} data-testid="opening-lead">
              {(g?.leads ?? []).map((l) => <option key={l} value={l}>{l} {l === 1 ? "day" : "days"}</option>)}
            </select>
          </label>
          <label className="small">Minimum critical coverage{" "}
            <select value={target} onChange={(e) => setTarget(e.target.value)} data-testid="opening-target">
              <option value="">none</option>
              {[0.7, 0.8, 0.9, 0.95].map((t) => <option key={t} value={t}>{pct(t)}</option>)}
            </select>
          </label>
          <button className="btn" onClick={solveLive} disabled={budget === null} data-testid="opening-solve">Solve live (about 30 s)</button>
          <span className="runline">{isLive ? "Live solve" : "Precomputed"}{r ? `, fit on ${r.config.fit_samples} samples, scored on ${r.config.eval_samples}` : ""}</span>
        </div>
      </section>
      <aside className="dock">
        {grid.error && <div className="error-box" role="alert"><span>{grid.error}</span><button className="btn" onClick={grid.retry}>Retry</button></div>}
        {live.error && useLive && <div className="error-box" role="alert"><span>{live.error}</span><button className="btn" onClick={live.retry}>Retry</button></div>}
        {r && part && (
          <section className="block" data-testid="pick-detail">
            <header><h3>{part.id}: {part.name}</h3><span className="small muted">{money(part.unit_cost)}, pack of {part.pack_size}</span></header>
            <table className="cmp">
              <thead><tr><th>Site</th><th>ABC rule</th><th>CP-SAT</th></tr></thead>
              <tbody>
                {r.sites.map((s) => (
                  <tr key={s} className={s === site ? "selected" : ""}><td>{SITE_LABEL[s] ?? s}</td>
                    <td>{units(r.plans.abc, s, picked)}</td><td>{units(r.plans.cpsat, s, picked)}</td></tr>
                ))}
              </tbody>
            </table>
            <p className="small">Used by {supports.map((rt) => rt.name).join(", ") || "no repair type"}.</p>
            {picked === FOCUS_PART && <KitJobs r={r} />}
          </section>
        )}
        {r && (
          <section className="block">
            <header><h3>Held-out comparison, {money(r.config.budget)} and {r.config.warehouse_lead_days}-day DC lead</h3></header>
            <table className="cmp" data-testid="opening-table">
              <thead><tr><th>Measure</th><th>ABC rule</th><th>CP-SAT</th><th>CP-SAT minus ABC</th></tr></thead>
              <tbody>
                <tr><td>Spend of {money(r.config.budget)}</td><td data-testid="spend-abc">{money(r.plans.abc.spend)}</td>
                  <td data-testid="spend-cpsat">{r.plans.cpsat.infeasible ? "infeasible" : money(r.plans.cpsat.spend)}</td><td>{d ? money(d.spend) : ""}</td></tr>
                <tr><td>Weighted coverage<div className="muted small">weighted jobs with a complete kit on time / weighted jobs demanded</div></td>
                  <td data-testid="cov-abc"><b>{pct(r.plans.abc.evaluation.weighted_coverage, 1)}</b></td>
                  <td data-testid="cov-cpsat"><b>{r.plans.cpsat.infeasible ? "" : pct(r.plans.cpsat.evaluation.weighted_coverage, 1)}</b></td>
                  <td data-testid="cov-diff">{d ? pp(d.weighted_coverage) : ""}</td></tr>
                <tr><td>Job coverage</td><td>{pct(r.plans.abc.evaluation.job_coverage, 1)}</td><td>{r.plans.cpsat.infeasible ? "" : pct(r.plans.cpsat.evaluation.job_coverage, 1)}</td><td>{d ? pp(d.job_coverage) : ""}</td></tr>
                <tr><td>Critical repair coverage<div className="muted small">{num(r.plans.abc.evaluation.critical_jobs_mean, 1)} critical jobs per sample</div></td>
                  <td>{pct(r.plans.abc.evaluation.critical_coverage, 1)}</td><td data-testid="crit-cpsat">{r.plans.cpsat.infeasible ? "" : pct(r.plans.cpsat.evaluation.critical_coverage, 1)}</td><td>{d ? pp(d.critical_coverage) : ""}</td></tr>
                <tr><td>Jobs without a complete kit<div className="muted small">mean of {num(r.plans.abc.evaluation.jobs_demanded_mean, 1)} jobs demanded</div></td>
                  <td>{num(r.plans.abc.evaluation.jobs_uncovered_mean, 1)}</td><td>{r.plans.cpsat.infeasible ? "" : num(r.plans.cpsat.evaluation.jobs_uncovered_mean, 1)}</td><td>{d ? num(d.jobs_uncovered_mean, 1) : ""}</td></tr>
                <tr><td>Coverage, worst 10% of samples</td><td>{pct(r.plans.abc.evaluation.weighted_coverage_p10, 1)}</td><td>{r.plans.cpsat.infeasible ? "" : pct(r.plans.cpsat.evaluation.weighted_coverage_p10, 1)}</td><td /></tr>
                <tr><td>Stock left unused after 28 days</td><td>{money(r.plans.abc.evaluation.unused_inventory_value_mean)}</td><td>{r.plans.cpsat.infeasible ? "" : money(r.plans.cpsat.evaluation.unused_inventory_value_mean)}</td><td /></tr>
                <tr><td>Value held in the DC pool</td><td>{money(r.plans.abc.pooled_value)}</td><td>{r.plans.cpsat.infeasible ? "" : money(r.plans.cpsat.pooled_value)}</td><td /></tr>
              </tbody>
            </table>
            <p className="small muted" data-testid="opening-status">
              ABC: {r.plans.abc.status}, best of {r.plans.abc.tuning?.trials} settings. CP-SAT: {r.plans.cpsat.status}
              {r.plans.cpsat.optimality_gap !== undefined && `, gap ${pct(r.plans.cpsat.optimality_gap, 2)}`}
              {r.plans.cpsat.solve_seconds !== undefined && `, ${r.plans.cpsat.solve_seconds}s`}.
            </p>
            {r.plans.cpsat.infeasible && <div className="note warn" data-testid="opening-infeasible">{r.plans.cpsat.infeasible_reason}</div>}
          </section>
        )}
        {r && (
          <section className="block">
            <header><h3>Coverage by center</h3></header>
            <table className="cmp">
              <thead><tr><th>Center</th><th>Jobs / 28 days</th><th>ABC rule</th><th>CP-SAT</th></tr></thead>
              <tbody>
                {r.config.centers.map((c) => (
                  <tr key={c}><td>{SITE_LABEL[c] ?? c}</td><td>{num(r.plans.abc.evaluation.by_center[c]?.demanded_mean ?? 0, 1)}</td>
                    <td>{pct(r.plans.abc.evaluation.by_center[c]?.coverage ?? 0, 1)}</td>
                    <td>{r.plans.cpsat.infeasible ? "" : pct(r.plans.cpsat.evaluation.by_center[c]?.coverage ?? 0, 1)}</td></tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {r && (
          <section className="block">
            <header><h3>How the ABC rule classed each part</h3></header>
            <p className="small muted">Ranked by 28-day usage times unit cost. Tuned settings: {Object.entries(r.plans.abc.params ?? {}).map(([k, v]) => `${k} ${v}`).join(", ")}.</p>
            <table className="cmp">
              <thead><tr><th>Part</th><th>Usage value</th><th>Class</th><th>Critical</th></tr></thead>
              <tbody>
                {r.abc_classes.map((c) => (
                  <tr key={c.part} className={c.part === picked ? "selected" : ""} onClick={() => setPicked(c.part)} style={{ cursor: "pointer" }}>
                    <td>{c.part}</td><td>{money(c.usage_value)}</td><td>{c.abc}</td><td>{c.criticality === "high" ? "yes" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {g && (
          <section className="block" data-testid="historical">
            <header><h3>{g.historical_single_center.label}</h3></header>
            <p className="small">CP-SAT {pct(g.historical_single_center.cpsat.weighted_coverage, 1)} for {money(g.historical_single_center.cpsat.spend)};
              part-by-part rule {pct(g.historical_single_center.part_by_part.weighted_coverage, 1)} for {money(g.historical_single_center.part_by_part.spend)}, budget {money(g.historical_single_center.budget)}.</p>
            <p className="small muted">{g.historical_single_center.metric} A different model from the comparison above, so the numbers are not comparable.</p>
          </section>
        )}
        {demand.data && (
          <section className="block" data-testid="batching">
            <header><h3>Demand is not the same as orders</h3></header>
            <p className="small muted">{demand.data.batching.part} at {demand.data.batching.center}, a comparable center. {demand.data.batching.order_rule}.</p>
            <LineChart
              x={demand.data.batching.weeks.map((w) => w.week)}
              height={170}
              yLabel="Units per week"
              series={[
                { label: "Requests", color: "#1c2730", values: demand.data.batching.weeks.map((w) => w.requests) },
                { label: "Consumed", color: "#2f7f8f", values: demand.data.batching.weeks.map((w) => w.consumed), dashed: true },
                { label: "Ordered", color: "#c2861a", values: demand.data.batching.weeks.map((w) => w.ordered), step: true },
              ]}
              bars={{ values: demand.data.batching.weeks.map((w) => w.unmet), color: "#b23a48", label: "Unmet" }}
            />
            <p className="small">
              Requests average {demand.data.batching.summary.true_demand_per_week} a week; consumption shows {demand.data.batching.summary.consumption_per_week} because {demand.data.batching.summary.unmet_total} requests went unmet.
            </p>
          </section>
        )}
        {r && (
          <details className="small">
            <summary>Model and assumptions</summary>
            <p style={{ margin: "6px 0" }}>{r.metric}</p>
            <p style={{ margin: "6px 0" }}>{r.operating_rule}</p>
            <ul style={{ paddingLeft: 18, margin: 0 }}>{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </details>
        )}
      </aside>
    </div>
  );
}

/** Which mounting-kit jobs each plan covers, and from where, by booking lead. */
function KitJobs({ r }: { r: OpeningComparison }) {
  const rows = (plan: NetPlan) => {
    const m: Record<string, number> = {};
    for (const j of plan.evaluation?.focus_part_jobs ?? []) {
      const k = `${j.center}|${j.source}`;
      m[k] = (m[k] ?? 0) + j.jobs_mean;
    }
    return m;
  };
  const a = rows(r.plans.abc);
  const c = r.plans.cpsat.infeasible ? {} : rows(r.plans.cpsat);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(c)])].sort();
  const leadPooled = r.plans.cpsat.evaluation?.focus_part_jobs?.filter((j) => j.source === "pool" || j.source === "mixed") ?? [];
  return (
    <div data-testid="kit-jobs">
      <h4 className="small">Door repair jobs per 28 days, by where the kit came from</h4>
      <table className="cmp">
        <thead><tr><th>Center and source</th><th>ABC rule</th><th>CP-SAT</th></tr></thead>
        <tbody>
          {keys.map((k) => {
            const [center, src] = k.split("|");
            return <tr key={k}><td>{SITE_LABEL[center] ?? center}, {SOURCE_LABEL[src] ?? src}</td><td>{num(a[k] ?? 0, 1)}</td><td>{num(c[k] ?? 0, 1)}</td></tr>;
          })}
        </tbody>
      </table>
      {leadPooled.length > 0 && (
        <p className="small muted">CP-SAT serves pooled kits only to jobs booked at least {r.config.warehouse_lead_days} days ahead
          (booking leads used: {[...new Set(leadPooled.map((j) => j.booking_lead))].sort((x, y) => x - y).join(", ")} days). Walk-ins and short-notice jobs need local kits.</p>
      )}
    </div>
  );
}

/** Spend against the budget cap and on-time readiness, for both plans, in one strip. */
function PlanSummary({ r }: { r: OpeningComparison }) {
  const cap = r.config.budget;
  return (
    <div className="plan-summary" data-testid="opening-summary">
      {(["abc", "cpsat"] as PlanKey[]).map((k) => {
        const p = r.plans[k];
        if (p.infeasible) return <div key={k} className="plan-row"><b>{PLAN_LABEL[k]}</b><span className="t-short">infeasible</span></div>;
        return (
          <div key={k} className="plan-row" data-testid={`summary-${k}`}>
            <b>{PLAN_LABEL[k]}</b>
            <span className="meter" title={`${money(p.spend)} of ${money(cap)}`}>
              <i style={{ width: `${Math.min(100, (p.spend / cap) * 100)}%` }} />
            </span>
            <span className="num">{money(p.spend)} of {money(cap)} cap</span>
            <span className="num"><b>{pct(p.evaluation.weighted_coverage, 1)}</b> jobs parts-ready on time</span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Mirrored shelves for the selected part: ABC on the left, CP-SAT on the right, one row per site.
 * After a setting change, cells whose units moved show the previous value once the new result is in.
 */
function Placement({ r, part, site, onSite }: { r: OpeningComparison; part: string; site: string; onSite: (s: string) => void }) {
  const prev = useRef<{ key: string; part: string; units: Record<string, number> } | null>(null);
  const key = `${r.config.budget}|${r.config.warehouse_lead_days}|${r.plans.cpsat.status}`;
  const now: Record<string, number> = {};
  for (const s of r.sites) for (const k of ["abc", "cpsat"] as PlanKey[]) now[`${k}|${s}`] = r.plans[k].infeasible ? 0 : units(r.plans[k], s, part);
  const [was, setWas] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    const p = prev.current;
    if (p && p.part === part && p.key !== key) setWas(p.units);
    else if (!p || p.part !== part) setWas(null);
    prev.current = { key, part, units: now };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, part]);
  const max = Math.max(1, ...Object.values(now));
  const cell = (k: PlanKey, s: string) => {
    const n = now[`${k}|${s}`];
    const w = was?.[`${k}|${s}`];
    return (
      <div className={`shelf ${k}`} data-testid={`place-${k}-${s}`}>
        <span className="units" aria-hidden>{Array.from({ length: Math.min(n, 14) }, (_, i) => <i key={i} />)}</span>
        <b className="num">{n}</b>
        {w !== undefined && w !== n && <span className="was" data-testid="placement-change">was {w}</span>}
      </div>
    );
  };
  return (
    <div className="placement" data-testid="placement-strip" style={{ ["--max" as string]: max }}>
      <div className="placement-head"><span>{PLAN_LABEL.abc}</span><b>{part} placement</b><span>{PLAN_LABEL.cpsat}</span></div>
      {r.sites.map((s) => (
        <div key={s} className={`placement-row${s === site ? " on" : ""}`}>
          {cell("abc", s)}
          <button className="site-btn" aria-pressed={s === site} onClick={() => onSite(s)}>{SITE_LABEL[s] ?? s}</button>
          {cell("cpsat", s)}
        </div>
      ))}
    </div>
  );
}
