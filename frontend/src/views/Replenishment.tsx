import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { Network, ReplenResult, ReplenishmentCompare } from "../api/types";
import { money, pct } from "../lib/format";
import type { CameraPreset, SceneModel } from "../scene/NetworkScene";
import { Stage, useTimeline } from "../scene/Stage";
import { STATE_COLORS } from "../scene/geometry";
import { LineChart } from "../components/Charts";
import { Timeline } from "../components/Timeline";

interface Inputs {
  part: string;
  demand_multiplier: number;
  lead_time_days: number;
}
type Pol = "fixed" | "adaptive";
const POL_LABEL: Record<Pol, string> = { fixed: "Fixed min/max", adaptive: "Adaptive min/max" };
const POL_COLOR: Record<Pol, string> = { fixed: "#8a6d3b", adaptive: "#2f7f8f" };

export default function Replenishment({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const res = useLatest<ReplenishmentCompare>();
  const [inputs, setInputs] = useState<Inputs>({ part: "KIT-DR", demand_multiplier: 1, lead_time_days: 3 });
  const [shown, setShown] = useState<Pol>("adaptive");
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("focus");
  const [nonce, setNonce] = useState(0);
  const r: ReplenResult | null = res.data?.runs[shown] ?? null;
  const horizon = r ? r.inputs.horizon_days - 1 : 27;
  const tl = useTimeline(horizon, reducedMotion);

  const runReplen = useCallback(
    (next: Inputs) => {
      setInputs(next);
      const body = { location: "SC-PRR", ...next };
      res.run(JSON.stringify(body), (s) => api.post<ReplenishmentCompare>("/api/replenishment/compare", body, s));
    },
    [res],
  );
  useEffect(() => {
    runReplen(inputs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const day = tl.day;
  const ran = res.data?.inputs;
  const stale = !!ran && (ran.part !== inputs.part || ran.demand_multiplier !== inputs.demand_multiplier || ran.lead_time_days !== inputs.lead_time_days);
  const decOf = (x: ReplenResult | undefined) => (x ? x.decisions[Math.min(day, x.decisions.length - 1)] : null);
  const dec = decOf(r ?? undefined);
  const both = res.data ? ([["fixed", res.data.runs.fixed], ["adaptive", res.data.runs.adaptive]] as [Pol, ReplenResult][]) : [];
  const model: SceneModel | null = useMemo(() => {
    if (!r) return null;
    const row = r.series[Math.min(day, r.series.length - 1)];
    const part = net.parts.find((p) => p.id === r.part)!;
    const delayed = r.inputs.lead_time_days > r.inputs.quoted_lead_days;
    return {
      locations: net.locations,
      routes: net.routes.filter((x) => x.destination === r.location || x.source === r.location),
      stock: { [r.location]: [{ part: r.part, qty: row.unreserved + row.reserved, color: part.color, size: 0.15 }] },
      backlog: { [r.location]: { waiting: row.waiting_jobs, ready: 0 } },
      labels: { [r.location]: `${row.unreserved + row.reserved} ${r.part}, position ${row.position_before_order}` },
      shipments: r.shipments.map((s) => ({ ...s, delayed })),
      disruptedRoutes: delayed ? r.shipments.map((s) => s.route) : [],
      activeRoutes: r.shipments.filter((s) => s.dispatch <= day && day < s.eta).map((s) => s.route),
      focus: r.location,
      highlight: dec && dec.qty > 0 ? [r.location, ...(dec.source ? [dec.source] : [])] : [r.location],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r, day, net]);

  return (
    <div className="view" data-testid={res.data && !res.loading ? "replenishment-ready" : "replenishment-loading"}>
      <section className="stage" aria-label="Replenishment">
        <div className="stage-head">
          <div className="title">
            <h2>Replenishment at Prairie Ridge: fixed or adaptive min/max</h2>
            <span className="muted small">Both policies face the same synthetic job stream and lead time. The 3D view replays one of them.</span>
          </div>
          <label className="small">Part{" "}
            <select value={inputs.part} onChange={(e) => runReplen({ ...inputs, part: e.target.value })} data-testid="replen-part">
              {net.parts.map((p) => <option key={p.id} value={p.id}>{p.id} {p.name}</option>)}
            </select>
          </label>
          <div className="seg" role="group" aria-label="Policy shown in 3D">
            {(["fixed", "adaptive"] as const).map((p) => (
              <button key={p} aria-pressed={shown === p} onClick={() => setShown(p)} data-testid={`policy-${p}`}>
                {POL_LABEL[p]}
              </button>
            ))}
          </div>
        </div>
        {res.loading && <div className="loading-bar" />}
        <Stage model={model} t={tl.t} selected={selected} onSelect={setSelected} reducedMotion={reducedMotion}
          preset={preset} setPreset={setPreset} presetNonce={nonce} bumpNonce={() => setNonce((n) => n + 1)}
          presets={["network", "focus", "dc"]} runId={res.key ?? undefined}
          legend={<div className="legend">
            <span><i style={{ background: STATE_COLORS.stock }} />Replenishment in transit</span>
            <span><i style={{ background: STATE_COLORS.delay }} />Slower than quoted lead time</span>
            <span><i style={{ background: STATE_COLORS.short }} />Job waiting for parts</span>
          </div>}>
          <div className="empty">Loading replenishment run</div>
        </Stage>
        {r && <Timeline tl={tl} horizon={horizon} />}
        <div className="timeline" style={{ gridTemplateColumns: "1fr 1fr auto" }}>
          <label className="small" style={{ display: "grid" }}>
            Demand x{inputs.demand_multiplier.toFixed(2)}
            <input type="range" min={0.5} max={3} step={0.25} value={inputs.demand_multiplier} data-testid="replen-demand"
              onChange={(e) => setInputs({ ...inputs, demand_multiplier: Number(e.target.value) })} />
          </label>
          <label className="small" style={{ display: "grid" }}>
            Actual lead time {inputs.lead_time_days} days {r && `(quoted ${r.inputs.quoted_lead_days})`}
            <input type="range" min={1} max={10} step={1} value={inputs.lead_time_days} data-testid="replen-lead"
              onChange={(e) => setInputs({ ...inputs, lead_time_days: Number(e.target.value) })} />
          </label>
          <button className="btn primary" onClick={() => runReplen(inputs)} data-testid="replen-run" disabled={res.loading}
            title={res.loading ? "A run is in progress" : undefined}>
            {stale ? "Rerun with new inputs" : "Rerun both policies"}
          </button>
        </div>
      </section>
      <aside className="dock">
        {res.error && <div className="error-box" role="alert"><span>{res.error}</span><button className="btn" onClick={res.retry}>Retry</button></div>}
        {r && res.data && dec && (
          <>
            <div className="runline">{r.part}, demand x{r.inputs.demand_multiplier}, lead {r.inputs.lead_time_days} days (quoted {r.inputs.quoted_lead_days}), seed {r.inputs.seed}. Showing day {dec.day}.</div>
            <section className="block" data-testid="replen-decision">
              <header><h3>Day {dec.day}: what each policy sees and orders</h3></header>
              <table className="cmp replen-cmp">
                <thead><tr><th />{both.map(([k]) => <th key={k}><i className="sw" style={{ background: POL_COLOR[k] }} />{POL_LABEL[k]}</th>)}</tr></thead>
                <tbody>
                  {([
                    ["Unreserved on hand", (x) => x.position.unreserved_on_hand],
                    ["Inbound in transit", (x) => x.position.inbound],
                    ["Committed to due jobs (backorders)", (x) => x.position.backorder],
                    ["Inventory position", (x) => x.position.position],
                    ["min / max", (x) => `${x.params.min} / ${x.params.max}`],
                    ["Forecast jobs per day", (x) => x.params.mu],
                    ["Lead time used", (x) => `${x.params.lead_days} days`],
                    ["Order, rounded to packs of " + dec.params.pack, (x) => (x.qty > 0 ? x.qty : "none")],
                    ["Source and ETA", (x) => (x.qty > 0 ? `${x.source}, day ${x.eta_day}` : "")],
                    ["Jobs at risk before next receipt", (x) => x.jobs_at_risk.length],
                  ] as [string, (x: NonNullable<typeof dec>) => string | number][]).map(([label, f]) => (
                    <tr key={label}><td>{label}</td>{both.map(([k, run]) => {
                      const v = f(decOf(run)!);
                      const o = f(decOf(both.find(([kk]) => kk !== k)![1])!);
                      return <td key={k} className={v !== o ? "changed" : ""}>{v}</td>;
                    })}</tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">Inventory position = unreserved on hand + inbound - backorders. {dec.position.reserved} units already reserved for jobs are left out of both sides.</p>
              <div className="note go" data-testid="replen-reason"><b>{POL_LABEL[shown]}:</b> {dec.reason}</div>
              {dec.jobs_at_risk.length > 0 && (
                <div className="note warn" data-testid="at-risk">
                  {dec.jobs_at_risk.length} scheduled job{dec.jobs_at_risk.length > 1 ? "s" : ""} at risk before the next feasible receipt (day {dec.eta_day}):{" "}
                  {dec.jobs_at_risk.map((j) => `${j.job_id} on day ${j.requested_day}`).join(", ")}.
                </div>
              )}
            </section>
            <section className="block">
              <header><h3>Kits on hand, both policies</h3></header>
              <ReplenReadout both={both} day={day} />
              <LineChart
                x={r.series.map((s) => s.day)}
                cursor={tl.t}
                onScrub={(d) => tl.scrub(d)}
                scrubLabel="Day shown in the chart, the 3D view, and the readout"
                series={[
                  ...both.map(([k, run]) => ({ label: `${POL_LABEL[k]} min`, color: POL_COLOR[k], values: run.series.map((s) => s.min), step: true, dashed: true, width: 1.2 })),
                  ...both.map(([k, run]) => ({ label: `${POL_LABEL[k]} on hand`, color: POL_COLOR[k], values: run.series.map((s) => s.unreserved + s.reserved), step: true, width: 2.5 })),
                ]}
                bars={{ values: r.series.map((s) => s.waiting_jobs), color: "#b23a48", label: `waiting jobs, ${POL_LABEL[shown].toLowerCase()}` }}
                markers={both.flatMap(([k, run]) => run.series.filter((s) => s.order_qty > 0).map((s) => ({ x: s.day, y: s.position_before_order, color: POL_COLOR[k], label: `${POL_LABEL[k]} orders ${s.order_qty}`, shape: "up" as const })))}
              />
              <p className="small muted">Solid: kits on hand. Dashed: each policy's min (the order trigger). Triangles: orders placed. Click or drag the chart to pick a day.</p>
            </section>
            <section className="block">
              <header><h3>Results over {r.inputs.horizon_days} days</h3></header>
              <table className="cmp" data-testid="replen-results">
                <thead><tr><th />{both.map(([k]) => <th key={k}>{POL_LABEL[k]}</th>)}</tr></thead>
                <tbody>
                  <tr><td>Jobs needing {r.part}</td>{both.map(([k, x]) => <td key={k}>{x.metrics.jobs}</td>)}</tr>
                  <tr><td>Job-days waiting for parts</td>{both.map(([k, x]) => <td key={k} data-testid={k === shown ? "replen-jobdays" : undefined}>{x.metrics.job_days_waiting}</td>)}</tr>
                  <tr><td>On-time parts-ready</td>{both.map(([k, x]) => <td key={k}>{x.metrics.parts_ready_rate === null ? "No jobs due" : pct(x.metrics.parts_ready_rate)}</td>)}</tr>
                  <tr><td>Orders placed</td>{both.map(([k, x]) => <td key={k}>{x.metrics.orders}</td>)}</tr>
                  <tr><td>Freight</td>{both.map(([k, x]) => <td key={k}>{money(x.metrics.freight)}</td>)}</tr>
                  <tr><td>Average on-hand value</td>{both.map(([k, x]) => <td key={k}>{money(x.metrics.avg_on_hand_value)}</td>)}</tr>
                  <tr><td>Unresolved backlog at end</td>{both.map(([k, x]) => <td key={k}>{x.metrics.unresolved_backlog}</td>)}</tr>
                </tbody>
              </table>
            </section>
            <details className="small">
              <summary>Rules used</summary>
              <ul style={{ paddingLeft: 18 }}>{Object.values(r.rules).map((v) => <li key={v}>{v}</li>)}</ul>
            </details>
          </>
        )}
      </aside>
    </div>
  );
}

/** Same-day numbers for both policies, driven by the chart scrub and the timeline. */
function ReplenReadout({ both, day }: { both: [Pol, ReplenResult][]; day: number }) {
  return (
    <table className="cmp readout" data-testid="replen-readout">
      <thead><tr><th>Day {day}</th>{both.map(([k]) => <th key={k}><i className="sw" style={{ background: POL_COLOR[k] }} />{POL_LABEL[k]}</th>)}</tr></thead>
      <tbody>
        {([
          ["On hand", (s) => s.unreserved + s.reserved],
          ["Committed to jobs", (s) => s.reserved],
          ["Incoming", (s) => s.inbound],
          ["Order trigger (min)", (s) => s.min],
          ["Jobs at risk", (s) => s.jobs_at_risk],
        ] as [string, (s: ReplenResult["series"][number]) => number][]).map(([label, f]) => (
          <tr key={label}><td>{label}</td>{both.map(([k, run]) => {
            const row = run.series[Math.min(day, run.series.length - 1)];
            return <td key={k} data-testid={`readout-${k}-${label.split(" ")[0].toLowerCase()}`}>{f(row)}</td>;
          })}</tr>
        ))}
      </tbody>
    </table>
  );
}
