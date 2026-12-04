import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { Envelope, Network, ReplenResult } from "../api/types";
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
  policy: "fixed" | "adaptive";
}

export default function Replenishment({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const res = useLatest<Envelope<ReplenResult>>();
  const [inputs, setInputs] = useState<Inputs>({ part: "KIT-DR", demand_multiplier: 1, lead_time_days: 3, policy: "adaptive" });
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const r = res.data?.result ?? null;
  const horizon = r ? r.inputs.horizon_days - 1 : 27;
  const tl = useTimeline(horizon, reducedMotion);

  const runReplen = useCallback(
    (next: Inputs) => {
      setInputs(next);
      const body = { location: "SC-PRR", ...next };
      res.run(JSON.stringify(body), (s) => api.post<Envelope<ReplenResult>>("/api/replenishment", body, s));
    },
    [res],
  );
  useEffect(() => {
    runReplen(inputs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const day = tl.day;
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
    };
  }, [r, day, net]);

  const dec = r ? r.decisions[Math.min(day, r.decisions.length - 1)] : null;

  return (
    <div className="view">
      <section className="stage" aria-label="Replenishment">
        <div className="stage-head">
          <div className="title">
            <h2>Replenishment at Prairie Ridge</h2>
            <span className="muted small">Daily min/max review with a synthetic job stream. Shipments from Trinity DC replay in 3D.</span>
          </div>
          <label className="small">Part{" "}
            <select value={inputs.part} onChange={(e) => runReplen({ ...inputs, part: e.target.value })} data-testid="replen-part">
              {net.parts.map((p) => <option key={p.id} value={p.id}>{p.id} {p.name}</option>)}
            </select>
          </label>
          <div className="seg" role="group" aria-label="Policy">
            {(["fixed", "adaptive"] as const).map((p) => (
              <button key={p} aria-pressed={inputs.policy === p} onClick={() => runReplen({ ...inputs, policy: p })} data-testid={`policy-${p}`}>
                {p === "fixed" ? "Fixed min/max" : "Adaptive min/max"}
              </button>
            ))}
          </div>
        </div>
        {res.loading && <div className="loading-bar" />}
        <Stage model={model} t={tl.t} selected={selected} onSelect={setSelected} reducedMotion={reducedMotion}
          preset={preset} setPreset={setPreset} presetNonce={nonce} bumpNonce={() => setNonce((n) => n + 1)}
          presets={["network", "focus", "dc"]} runId={res.data?.run.run_id}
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
          <button className="btn primary" onClick={() => runReplen(inputs)} data-testid="replen-run">Rerun recommendation</button>
        </div>
      </section>
      <aside className="dock">
        {res.error && <div className="error-box" role="alert"><span>{res.error}</span><button className="btn" onClick={res.retry}>Retry</button></div>}
        {r && res.data && dec && (
          <>
            <div className="runline">{res.data.run.run_id}, {r.policy} policy, {r.part}, demand x{r.inputs.demand_multiplier}, lead {r.inputs.lead_time_days} days, seed {r.inputs.seed}.</div>
            <section className="block" data-testid="replen-decision">
              <header><h3>Decision on day {dec.day}</h3>{dec.qty > 0 ? <span className="badge go">order {dec.qty}</span> : <span className="badge delay">no order</span>}</header>
              <div className="capacity">
                <span>Unreserved on hand</span><span className="num">{dec.position.unreserved_on_hand}</span>
                <span>Inbound in transit</span><span className="num">+ {dec.position.inbound}</span>
                <span>Backorders (due jobs without a kit)</span><span className="num">- {dec.position.backorder}</span>
                <span className="total">Inventory position</span><span className="total num">{dec.position.position}</span>
              </div>
              <p className="small muted">{dec.position.reserved} units already reserved for jobs are left out of both on-hand and backorders.</p>
              <p className="small">min {dec.params.min}, max {dec.params.max} from mu {dec.params.mu}/day, sigma {dec.params.sigma}, lead {dec.params.lead_days} days, z {dec.params.z}, pack {dec.params.pack}.</p>
              <div className="note go" data-testid="replen-reason">{dec.reason}</div>
              {dec.qty > 0 && <p className="small">Source {dec.source}, freight {money(dec.freight)}, DC has {dec.dc_available} available.</p>}
              {dec.jobs_at_risk.length > 0 ? (
                <div className="note warn" data-testid="at-risk">
                  {dec.jobs_at_risk.length} scheduled job{dec.jobs_at_risk.length > 1 ? "s" : ""} at risk before the next feasible receipt (day {dec.eta_day}):{" "}
                  {dec.jobs_at_risk.map((j) => `${j.job_id} on day ${j.requested_day}`).join(", ")}.
                </div>
              ) : <p className="small muted">No scheduled jobs at risk before the next feasible receipt.</p>}
            </section>
            <section className="block">
              <header><h3>Inventory timeline</h3></header>
              <LineChart
                x={r.series.map((s) => s.day)}
                cursor={tl.t}
                series={[
                  { label: "max", color: "#2e7d4f", values: r.series.map((s) => s.max), step: true, dashed: true, width: 1.5 },
                  { label: "min", color: "#b23a48", values: r.series.map((s) => s.min), step: true, dashed: true, width: 1.5 },
                  { label: "position", color: "#66747e", values: r.series.map((s) => s.position_before_order), step: true },
                  { label: "on hand", color: "#1c2730", values: r.series.map((s) => s.unreserved + s.reserved), step: true, width: 2.5 },
                ]}
                bars={{ values: r.series.map((s) => s.waiting_jobs), color: "#b23a48", label: "waiting jobs" }}
                markers={[
                  ...r.series.filter((s) => s.order_qty > 0).map((s) => ({ x: s.day, y: s.position_before_order, color: "#2f7f8f", label: `Order ${s.order_qty}`, shape: "up" as const })),
                  ...r.series.filter((s) => s.receipt_qty > 0).map((s) => ({ x: s.day, y: s.unreserved + s.reserved, color: "#c2861a", label: `Receipt ${s.receipt_qty}`, shape: "down" as const })),
                ]}
              />
              <p className="small muted">Up triangles: orders placed. Down triangles: receipts. Bars: jobs waiting past their requested day.</p>
            </section>
            <section className="block">
              <header><h3>Run results over {r.inputs.horizon_days} days</h3></header>
              <table className="cmp">
                <tbody>
                  <tr><td>Jobs needing {r.part}</td><td>{r.metrics.jobs}</td></tr>
                  <tr><td>Job-days waiting for parts</td><td data-testid="replen-jobdays">{r.metrics.job_days_waiting}</td></tr>
                  <tr><td>On-time parts-ready</td><td>{pct(r.metrics.parts_ready_rate)}</td></tr>
                  <tr><td>Orders placed</td><td>{r.metrics.orders}</td></tr>
                  <tr><td>Freight</td><td>{money(r.metrics.freight)}</td></tr>
                  <tr><td>Average on-hand value</td><td>{money(r.metrics.avg_on_hand_value)}</td></tr>
                  <tr><td>Unresolved backlog at end</td><td>{r.metrics.unresolved_backlog}</td></tr>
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
