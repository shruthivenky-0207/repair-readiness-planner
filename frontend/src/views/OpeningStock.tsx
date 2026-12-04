import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { DemandResponse, Envelope, Network, OpeningResult } from "../api/types";
import { money, num, pct } from "../lib/format";
import { webglAvailable } from "../scene/Stage";
import type { Bin } from "../scene/FacilityScene";
import { LineChart } from "../components/Charts";

const FacilityScene = lazy(() => import("../scene/FacilityScene"));

type PlanKey = "cpsat" | "baseline";

export default function OpeningStock({ net }: { net: Network; reducedMotion: boolean }) {
  const res = useLatest<Envelope<OpeningResult>>();
  const demand = useLatest<DemandResponse>();
  const [budget, setBudget] = useState(11000);
  const [mix, setMix] = useState<Record<string, number>>({ "V-SED": 1, "V-XOV": 1, "V-TRK": 1 });
  const [show, setShow] = useState<PlanKey>("cpsat");
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedRt, setPickedRt] = useState<string | null>(null);

  const optimize = useCallback(
    (b: number, m: Record<string, number>) => {
      const body = { budget: b, vehicle_mix: m };
      res.run(JSON.stringify(body), (s) => api.post<Envelope<OpeningResult>>("/api/opening-stock", body, s));
    },
    [res],
  );

  useEffect(() => {
    optimize(budget, mix);
    demand.run("demand", (s) => api.get<DemandResponse>("/api/demand", s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const r = res.data?.result ?? null;
  const plan = r?.plans[show];
  const other = r?.plans[show === "cpsat" ? "baseline" : "cpsat"];

  const supports = useMemo(() => {
    const m: Record<string, string[]> = {};
    for (const rt of net.repair_types) for (const s of rt.slots) for (const alts of Object.values(s.compatible)) for (const p of alts) (m[p] ??= []).includes(rt.id) || m[p].push(rt.id);
    return m;
  }, [net]);

  const focusRts = pickedRt ? [pickedRt] : picked ? supports[picked] ?? [] : [];
  const bins: Bin[] = useMemo(() => {
    if (!plan || !other) return [];
    const focusParts = new Set<string>();
    const missing = new Set<string>();
    for (const rtId of focusRts) {
      const rt = net.repair_types.find((x) => x.id === rtId)!;
      for (const s of rt.slots) {
        const alts = [...new Set(Object.values(s.compatible).flat())];
        alts.forEach((p) => focusParts.add(p));
        if (alts.every((p) => (plan.units[p] ?? 0) < s.qty)) alts.forEach((p) => missing.add(p));
      }
    }
    return net.parts.map((p) => ({
      part: p,
      units: plan.units[p.id] ?? 0,
      compareUnits: other.units[p.id] ?? 0,
      state: missing.has(p.id) ? "missing" : focusRts.length === 0 ? "normal" : focusParts.has(p.id) ? "highlight" : "dim",
    }));
  }, [plan, other, focusRts, net]);

  const missingList = useMemo(() => bins.filter((b) => b.state === "missing").map((b) => b.part.id), [bins]);
  const rtName = (id: string) => net.repair_types.find((x) => x.id === id)?.name ?? id;

  return (
    <div className="view">
      <section className="stage" aria-label="Opening Stock">
        <div className="stage-head">
          <div className="title">
            <h2>Opening Stock for Prairie Ridge</h2>
            <span className="muted small">First 28 days. CP-SAT chooses packs per part so complete kits match repair demand.</span>
          </div>
          <div className="seg" role="group" aria-label="Plan shown in 3D">
            <button aria-pressed={show === "cpsat"} onClick={() => setShow("cpsat")} data-testid="show-cpsat">CP-SAT plan</button>
            <button aria-pressed={show === "baseline"} onClick={() => setShow("baseline")} data-testid="show-baseline">Part-by-part baseline</button>
          </div>
        </div>
        {res.loading && <div className="loading-bar" />}
        <div className="scene-wrap" data-testid="facility-scene">
          {bins.length > 0 && (webglAvailable ? (
            <Suspense fallback={<div className="empty">Loading 3D view</div>}>
              <FacilityScene bins={bins} selected={picked} onPick={(id) => { setPicked(id || null); setPickedRt(null); }} />
            </Suspense>
          ) : (
            <div className="empty" data-testid="webgl-fallback">
              <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 8, width: "100%", maxWidth: 700 }}>
                {bins.map((b) => (
                  <button key={b.part.id} className="btn" onClick={() => setPicked(b.part.id)}
                    style={{ borderColor: b.state === "missing" ? "var(--short)" : b.state === "highlight" ? "var(--go)" : undefined, opacity: b.state === "dim" ? 0.5 : 1 }}>
                    {b.part.id} {b.units}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="legend">
            <span><i style={{ background: "#4f7cac" }} />Solid bin: {show === "cpsat" ? "CP-SAT" : "baseline"} units</span>
            <span><i style={{ background: "transparent", border: "1px solid #1c2730" }} />Wire frame: {show === "cpsat" ? "baseline" : "CP-SAT"} units</span>
            <span><i style={{ background: "#b23a48" }} />Missing kit component</span>
          </div>
        </div>
        <div className="timeline" style={{ gridTemplateColumns: "auto 1fr auto auto", alignItems: "start" }}>
          <label className="small" style={{ display: "grid", gap: 2 }}>
            Budget <b data-testid="budget-value">{money(budget)}</b>
            <input type="range" min={4000} max={20000} step={500} value={budget} onChange={(e) => setBudget(Number(e.target.value))} aria-label="Opening budget" data-testid="budget-slider" />
          </label>
          <div style={{ display: "flex", gap: 12 }}>
            {net.vehicle_groups.map((g) => (
              <label key={g.id} className="small" style={{ display: "grid", gap: 2 }}>
                {g.name} x{mix[g.id].toFixed(2)}
                <input type="range" min={0} max={2} step={0.25} value={mix[g.id]} aria-label={`${g.name} population multiplier`}
                  onChange={(e) => setMix({ ...mix, [g.id]: Number(e.target.value) })} />
              </label>
            ))}
          </div>
          <button className="btn primary" onClick={() => optimize(budget, mix)} data-testid="optimize">Optimize</button>
          {res.data && <span className="runline">{res.data.run.run_id}</span>}
        </div>
        <div className="events" style={{ maxHeight: 130 }}>
          <p className="small" style={{ marginBottom: 6 }}>Select a bin to see the repairs it supports, or pick a repair type:</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {net.repair_types.map((rt) => (
              <button key={rt.id} className="btn small" aria-pressed={pickedRt === rt.id} data-testid={`rt-${rt.id}`}
                onClick={() => { setPickedRt(pickedRt === rt.id ? null : rt.id); setPicked(null); }}>
                {rt.name}
              </button>
            ))}
          </div>
        </div>
      </section>
      <aside className="dock">
        {res.error && <div className="error-box" role="alert"><span>{res.error}</span><button className="btn" onClick={res.retry}>Retry</button></div>}
        {(picked || pickedRt) && plan && (
          <section className="block" data-testid="pick-detail">
            <header><h3>{picked ? `${picked}: ${net.parts.find((p) => p.id === picked)?.name}` : rtName(pickedRt!)}</h3></header>
            {picked && <p className="small">Supports {focusRts.map(rtName).join(", ")}. {show === "cpsat" ? "CP-SAT" : "Baseline"} stocks {plan.units[picked] ?? 0} units.</p>}
            {focusRts.map((id) => (
              <p className="small" key={id}>{rtName(id)}: up to <b>{plan.max_complete_kits[id]}</b> complete kits from this stock. Coverage on held-out demand {pct(plan.evaluation.by_repair_type[id] ?? 0)}.</p>
            ))}
            {missingList.length > 0
              ? <div className="note warn" data-testid="missing-components">Missing kit component: {missingList.join(", ")} has no stock, so these repairs cannot start.</div>
              : <div className="note go">Every kit line for these repairs has stock.</div>}
          </section>
        )}
        {r && (
          <>
            <section className="block">
              <header><h3>Plan comparison on {r.inputs.eval_samples} held-out demand samples</h3></header>
              <table className="cmp" data-testid="opening-table">
                <thead><tr><th>Measure</th><th>CP-SAT</th><th>Part-by-part</th></tr></thead>
                <tbody>
                  <tr><td>Actual spend</td><td data-testid="spend-cpsat">{money(r.plans.cpsat.spend)}</td><td data-testid="spend-baseline">{money(r.plans.baseline.spend)}</td></tr>
                  <tr><td>Budget cap</td><td colSpan={2}>{money(r.inputs.budget)}</td></tr>
                  <tr><td>Storage used of {r.inputs.storage_capacity}</td><td>{num(r.plans.cpsat.storage_used, 1)}</td><td>{num(r.plans.baseline.storage_used, 1)}</td></tr>
                  <tr><td>Weighted repair coverage</td><td data-testid="cov-cpsat"><b>{pct(r.plans.cpsat.evaluation.weighted_coverage, 1)}</b></td><td data-testid="cov-baseline"><b>{pct(r.plans.baseline.evaluation.weighted_coverage, 1)}</b></td></tr>
                  <tr><td>Coverage, worst 10% of samples</td><td>{pct(r.plans.cpsat.evaluation.weighted_coverage_p10, 1)}</td><td>{pct(r.plans.baseline.evaluation.weighted_coverage_p10, 1)}</td></tr>
                  <tr><td>Jobs with complete kits (mean)</td><td>{num(r.plans.cpsat.evaluation.jobs_covered_mean, 1)} of {num(r.plans.cpsat.evaluation.jobs_demanded_mean, 1)}</td><td>{num(r.plans.baseline.evaluation.jobs_covered_mean, 1)}</td></tr>
                  <tr><td>Stock that cannot form a kit</td><td>{money(r.plans.cpsat.unpaired_stock_value)}</td><td>{money(r.plans.baseline.unpaired_stock_value)}</td></tr>
                </tbody>
              </table>
              <p className="small muted">Solver: {r.plans.cpsat.status}, {r.plans.cpsat.solve_seconds}s. Fit on {r.inputs.fit_samples} samples (seed {r.inputs.seed}), scored on seed {r.inputs.eval_seed}. Supply limits binding: {r.plans.cpsat.supply_binding_parts.join(", ") || "none"}.</p>
            </section>
            <section className="block">
              <header><h3>Coverage by repair type</h3></header>
              <table className="cmp">
                <thead><tr><th>Repair</th><th>Demand / 28d</th><th>CP-SAT</th><th>Baseline</th></tr></thead>
                <tbody>
                  {net.repair_types.map((rt) => (
                    <tr key={rt.id}><td>{rt.name}</td><td>{num(r.demand.jobs_per_horizon[rt.id], 1)}</td>
                      <td>{pct(r.plans.cpsat.evaluation.by_repair_type[rt.id] ?? 0)}</td><td>{pct(r.plans.baseline.evaluation.by_repair_type[rt.id] ?? 0)}</td></tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="block">
              <header><h3>Units by part</h3></header>
              <table className="cmp">
                <thead><tr><th>Part</th><th>Cost</th><th>Pack</th><th>CP-SAT</th><th>Baseline</th></tr></thead>
                <tbody>
                  {net.parts.map((p) => (
                    <tr key={p.id} className={picked === p.id ? "selected" : ""} onClick={() => setPicked(p.id)} style={{ cursor: "pointer" }}>
                      <td>{p.id}</td><td>{money(p.unit_cost)}</td><td>{p.pack_size}</td><td>{r.plans.cpsat.units[p.id]}</td><td>{r.plans.baseline.units[p.id]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="block" data-testid="pooling">
              <header><h3>Stock locally or pool at the DC</h3></header>
              <p className="small muted">{r.pooling.assumptions.rule as string}</p>
              <table className="cmp">
                <thead><tr><th>Part</th><th>Uses / wk</th><th>Local $/wk</th><th>Pooled $/wk</th><th>Decision</th></tr></thead>
                <tbody>
                  {r.pooling.parts.map((p) => (
                    <tr key={p.part} title={p.reason}>
                      <td>{p.part}</td><td>{num(p.uses_per_week, 2)}</td><td>{money(p.local_cost_per_week, 2)}</td><td>{money(p.pooled_cost_per_week, 2)}</td>
                      <td>{p.decision === "local" ? "local" : <span className="badge delay">pool at DC</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {r.pooling.parts.filter((p) => p.decision !== "local").map((p) => (
                <p key={p.part} className="note small">{p.part}: {p.reason} Pooling across three centers also needs {num(p.network_safety_stock_pooled_units, 2)} instead of {num(p.network_safety_stock_local_units, 2)} safety units.</p>
              ))}
            </section>
          </>
        )}
        {demand.data && (
          <section className="block" data-testid="batching">
            <header><h3>Demand is not the same as orders</h3></header>
            <p className="small muted">{demand.data.batching.part} at {demand.data.batching.center}, a comparable center. {demand.data.batching.order_rule}.</p>
            <LineChart
              x={demand.data.batching.weeks.map((w) => w.week)}
              height={180}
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
              Orders vary {demand.data.batching.summary.orders_cv} (coefficient of variation) against {demand.data.batching.summary.demand_cv} for requests. {demand.data.batching.summary.note}
            </p>
          </section>
        )}
        {r && (
          <details className="small">
            <summary>Model and assumptions</summary>
            <p style={{ margin: "6px 0" }}>{r.objective}</p>
            <ul style={{ paddingLeft: 18, margin: 0 }}>{r.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          </details>
        )}
      </aside>
    </div>
  );
}
