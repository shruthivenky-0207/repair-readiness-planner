import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { BenchmarkSummary, MetricName, Network, PolicyName, ReplayResponse } from "../api/types";
import { money, num, pct } from "../lib/format";
import type { CameraPreset, SceneModel, SceneShipment } from "../scene/NetworkScene";
import { Stage, useTimeline } from "../scene/Stage";
import { STATE_COLORS } from "../scene/geometry";
import { LineChart } from "../components/Charts";
import { Timeline } from "../components/Timeline";

const POLICY_COLORS: Record<PolicyName, string> = { fixed_minmax: "#7d8d98", adaptive_rule: "#2f7f8f", q_learning: "#6a4c93" };
const SHORT: Record<PolicyName, string> = { fixed_minmax: "Fixed", adaptive_rule: "Adaptive + rule", q_learning: "Q-learning" };
const METRICS: { key: MetricName; label: string; fmt: (v: number) => string; better: "low" | "high" }[] = [
  { key: "total_cost", label: "Total cost", fmt: (v) => money(v), better: "low" },
  { key: "job_days", label: "Job-days waiting", fmt: (v) => num(v, 2), better: "low" },
  { key: "parts_ready_rate", label: "On-time parts-ready", fmt: (v) => pct(v, 1), better: "high" },
  { key: "freight", label: "Network freight", fmt: (v) => money(v), better: "low" },
  { key: "avg_inventory_value", label: "Avg kit inventory value", fmt: (v) => money(v), better: "low" },
  { key: "donor_shortage_job_days", label: "Donor shortage job-days", fmt: (v) => num(v, 2), better: "low" },
];

export default function PolicyBenchmark({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const bench = useLatest<BenchmarkSummary>();
  const replay = useLatest<ReplayResponse>();
  const [seed, setSeed] = useState<number | null>(null);
  const [policy, setPolicy] = useState<PolicyName>("q_learning");
  const [metric, setMetric] = useState<MetricName>("total_cost");
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const tl = useTimeline(59, reducedMotion);

  useEffect(() => {
    bench.run("bench", (s) => api.get<BenchmarkSummary>("/api/benchmarks/latest", s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadReplay = useCallback((s: number) => {
    setSeed(s);
    tl.setT(0);
    replay.run(String(s), (sig) => api.get<ReplayResponse>(`/api/benchmarks/replay/${s}`, sig));
  }, [replay, tl]);

  useEffect(() => {
    if (bench.data && seed === null) loadReplay(bench.data.featured_seeds.q_worst_vs_rule);
  }, [bench.data, seed, loadReplay]);

  const b = bench.data;
  const rp = replay.data && replay.data.seed === seed ? replay.data : null;
  const row = rp?.policies[policy];
  const day = tl.day;

  const model: SceneModel | null = useMemo(() => {
    if (!row?.frames) return null;
    const f = row.frames[Math.min(day, row.frames.length - 1)];
    const ships = new Map<string, SceneShipment>();
    for (const fr of row.frames) for (const s of fr.shipments) ships.set(s.id, { id: s.id, source: s.source, destination: s.destination, dispatch: s.dispatch_day, eta: s.eta_day, qty: s.qty, part: s.part, delayed: s.delayed, mode: s.mode });
    const stock: SceneModel["stock"] = {}, labels: SceneModel["labels"] = {}, backlog: SceneModel["backlog"] = {};
    for (const [loc, v] of Object.entries(f.locations)) {
      const k = v.parts["KIT-DR"];
      const qty = k ? k.on_hand + k.reserved : 0;
      if (loc.startsWith("SC")) {
        stock[loc] = [{ part: "KIT-DR", qty, color: STATE_COLORS.kit, size: 0.17 }];
        backlog[loc] = { waiting: v.waiting, ready: v.ready };
      }
      labels[loc] = `${qty} kits${v.waiting ? `, ${v.waiting} waiting` : ""}`;
    }
    const delayed = [...ships.values()].filter((s) => s.delayed && s.dispatch <= day && day < s.eta).map(() => "R-TRN-PRR-STD");
    return {
      locations: net.locations.filter((l) => ["SC-PRR", "SC-CDH", "DC-TRN"].includes(l.id)),
      routes: net.routes.filter((r) => ["SC-PRR", "SC-CDH", "DC-TRN"].includes(r.source) && ["SC-PRR", "SC-CDH"].includes(r.destination)),
      stock, labels, backlog, shipments: [...ships.values()],
      disruptedRoutes: delayed, activeRoutes: [...ships.values()].filter((s) => s.dispatch <= day && day < s.eta && !s.delayed).map((s) => s.mode === "transfer" ? "R-CDH-PRR-XFR" : s.mode === "expedite" ? "R-TRN-PRR-EXP" : s.destination === "SC-CDH" ? "R-TRN-CDH-STD" : "R-TRN-PRR-STD"),
      focus: "SC-PRR", donor: "SC-CDH",
    };
  }, [row, day, net]);

  const decision = row?.decisions?.find((d) => d.day === day);
  const next = row?.decisions?.find((d) => d.day === day + 1);

  if (bench.error) return <div className="empty"><div className="error-box" role="alert"><span>{bench.error}</span><button className="btn" onClick={bench.retry}>Retry</button></div></div>;
  if (!b) return <div className="empty">Loading saved benchmark</div>;
  const order: PolicyName[] = ["fixed_minmax", "adaptive_rule", "q_learning"];
  const m = METRICS.find((x) => x.key === metric)!;
  const maxV = Math.max(...order.map((p) => b.summary[p][metric].mean + b.summary[p][metric].ci95));

  return (
    <div className="view">
      <section className="stage" aria-label="Policy Benchmark">
        <div className="stage-head">
          <div className="title">
            <h2>Policy Benchmark</h2>
            <span className="muted small" data-testid="bench-meta">
              {b.benchmark_id}, {b.scenario_count} held-out scenarios (seeds {b.config.held_out_seeds[0]} to {b.config.held_out_seeds[1]}), Q-table {b.q_table_hash}, trained {b.config.train.episodes} episodes on seeds {b.config.training_seeds[0]} to {b.config.training_seeds[1]}
            </span>
          </div>
          <label className="small">Replay seed{" "}
            <select value={seed ?? ""} onChange={(e) => loadReplay(Number(e.target.value))} data-testid="seed-select">
              {b.replay_seeds.map((s) => <option key={`f${s}`} value={s}>{s} {s === b.featured_seeds.q_worst_vs_rule ? "(Q worst vs rule)" : s === b.featured_seeds.q_best_vs_rule ? "(Q best vs rule)" : ""}</option>)}
              {b.held_out_seed_list.filter((s) => !b.replay_seeds.includes(s)).slice(0, 60).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <div className="seg" role="group" aria-label="Replay policy">
            {order.map((p) => <button key={p} aria-pressed={policy === p} onClick={() => setPolicy(p)} data-testid={`replay-${p}`}>{SHORT[p]}</button>)}
          </div>
        </div>
        {replay.loading && <div className="loading-bar" />}
        <Stage model={model} t={tl.t} selected={selected} onSelect={setSelected} reducedMotion={reducedMotion} preset={preset}
          setPreset={setPreset} presetNonce={nonce} bumpNonce={() => setNonce((n) => n + 1)} presets={["network", "focus", "donor"]} runId={rp ? `${b.benchmark_id}:${rp.seed}:${policy}` : undefined}
          legend={<div className="legend"><span><i style={{ background: STATE_COLORS.kit }} />Mounting kits</span><span><i style={{ background: STATE_COLORS.short }} />Waiting jobs, expedite</span><span><i style={{ background: STATE_COLORS.go }} />Transfer</span><span><i style={{ background: STATE_COLORS.delay }} />Delayed</span></div>}>
          <div className="empty">Loading replay</div>
        </Stage>
        {rp && <Timeline tl={tl} horizon={59} />}
        {rp && row && (
          <div className="events" style={{ maxHeight: 200 }} data-testid="decision-trace">
            <p className="small" style={{ marginBottom: 4 }}>
              Seed {rp.seed}: {rp.spec.conditions.join(", ")}
              {rp.spec.route_delay && `; standard route +${rp.spec.route_delay[2]} days on days ${rp.spec.route_delay[0]} to ${rp.spec.route_delay[1] - 1}`}
              {rp.spec.spike && `; demand x${rp.spec.spike[2]} on days ${rp.spec.spike[0]} to ${rp.spec.spike[1] - 1}`}
              {rp.spec.donor_change && `; ${rp.spec.donor_change[1]} donor jobs added on day ${rp.spec.donor_change[0]}`}.
              {" "}{SHORT[policy]} on this seed: cost {money(row.total_cost)}, {row.job_days} job-days, freight {money(row.freight)}.
            </p>
            {decision ? (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }} className="small">
                <div>
                  <b>Day {day} observation</b>
                  <div>Position {decision.obs.position} (free {decision.obs.unreserved}, inbound {decision.obs.inbound}, backorders {decision.obs.backorder}), {decision.obs.overdue_jobs} overdue, next receipt {decision.obs.days_to_next_receipt ?? "none"}{decision.obs.days_to_next_receipt !== null ? " days" : ""}, regime {decision.obs.regime}, donor can give {decision.obs.donor_feasible}, kits needed before receipt {decision.obs.need_before_receipt}.</div>
                  {decision.state && <div className="muted">Q state {JSON.stringify(decision.state)}</div>}
                  <div style={{ marginTop: 4 }}><b>Chose {decision.chosen}</b>{decision.detail ? ` (${decision.detail})` : ""}. Reason: {decision.reason}.</div>
                  {next && <div className="muted">Next day: {next.obs.overdue_jobs} overdue, position {next.obs.position}, day cost {money(next.day_cost, 2)}.</div>}
                </div>
                {decision.menu.length > 0 && (
                  <table className="cmp" data-testid="action-menu">
                    <thead><tr><th>Action</th><th>Feasible</th>{decision.q_values && <th>Q value</th>}<th>Freight</th></tr></thead>
                    <tbody>
                      {decision.menu.map((mm) => (
                        <tr key={mm.action} className={mm.action === decision.chosen ? "selected" : ""}>
                          <td>{mm.action}</td><td>{mm.feasible ? mm.detail || "yes" : "no"}</td>
                          {decision.q_values && <td>{mm.feasible ? num(decision.q_values[mm.action], 1) : ""}</td>}
                          <td>{mm.feasible ? money(mm.freight) : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            ) : <p className="small muted">No decision recorded for this day.</p>}
          </div>
        )}
      </section>
      <aside className="dock">
        <section className="block">
          <header><h3>Mean over {b.scenario_count} held-out scenarios</h3></header>
          <div className="seg" role="group" aria-label="Metric" style={{ flexWrap: "wrap" }}>
            {METRICS.map((x) => <button key={x.key} aria-pressed={metric === x.key} onClick={() => setMetric(x.key)}>{x.label}</button>)}
          </div>
          <div data-testid="bench-bars" style={{ display: "grid", gap: 6 }}>
            {order.map((p) => {
              const s = b.summary[p][metric];
              return (
                <div key={p} style={{ display: "grid", gridTemplateColumns: "118px 1fr 92px", gap: 8, alignItems: "center" }} className="small">
                  <span>{SHORT[p]}</span>
                  <svg viewBox="0 0 200 14" width="100%" height="14" aria-hidden>
                    <rect x={0} y={2} width={(s.mean / maxV) * 200} height={10} fill={POLICY_COLORS[p]} />
                    <line x1={((s.mean - s.ci95) / maxV) * 200} x2={((s.mean + s.ci95) / maxV) * 200} y1={7} y2={7} stroke="#1c2730" strokeWidth={1.5} />
                  </svg>
                  <span className="num" data-testid={`mean-${p}`}>{m.fmt(s.mean)}</span>
                </div>
              );
            })}
          </div>
          <p className="small muted">Bars show means; the black line is a 95% interval for the mean. {m.better === "low" ? "Lower" : "Higher"} is better.</p>
        </section>
        <section className="block">
          <header><h3>Exact values</h3></header>
          <table className="cmp" data-testid="bench-table">
            <thead><tr><th>Metric (mean, sd)</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}</tr></thead>
            <tbody>
              {METRICS.map((x) => (
                <tr key={x.key}><td>{x.label}</td>{order.map((p) => <td key={p}>{x.fmt(b.summary[p][x.key].mean)}<br /><span className="muted">{x.fmt(b.summary[p][x.key].sd)}</span></td>)}</tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="block">
          <header><h3>Paired differences on the same scenarios</h3></header>
          <table className="cmp" data-testid="paired-table">
            <thead><tr><th>Comparison</th><th>Cost diff</th><th>95% CI</th><th>Job-days</th><th>First wins</th></tr></thead>
            <tbody>
              {Object.entries(b.paired_differences).map(([k, v]) => {
                const [a, c] = k.split(" - ") as [PolicyName, PolicyName];
                return (
                  <tr key={k}><td>{SHORT[a]} vs {SHORT[c]}</td><td>{money(v.total_cost.mean)}</td>
                    <td>{money(v.total_cost.mean - v.total_cost.ci95)} to {money(v.total_cost.mean + v.total_cost.ci95)}</td>
                    <td>{num(v.job_days.mean, 2)}</td><td>{pct(v.a_better_cost_share)}</td></tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted">Differences are first minus second, per scenario. Negative cost means the first policy was cheaper. "First wins" is the share of scenarios where it had lower total cost.</p>
        </section>
        <section className="block">
          <header><h3>By disruption condition (mean total cost)</h3></header>
          <table className="cmp" data-testid="condition-table">
            <thead><tr><th>Condition</th><th>n</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}</tr></thead>
            <tbody>
              {Object.entries(b.by_condition).map(([c, v]) => {
                const best = order.reduce((x, y) => (v[x].total_cost <= v[y].total_cost ? x : y));
                return (
                  <tr key={c}><td>{c}</td><td>{v.scenarios}</td>{order.map((p) => <td key={p} style={{ fontWeight: p === best ? 700 : 400 }}>{money(v[p].total_cost)}</td>)}</tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted">A scenario can have several conditions, so rows overlap. Bold marks the lowest cost.</p>
        </section>
        <section className="block">
          <header><h3>Q-learning training</h3></header>
          <LineChart x={b.q_policy.learning_curve.map((c) => c.episode)} height={150} yLabel="Mean episode reward"
            series={[{ label: "reward", color: POLICY_COLORS.q_learning, values: b.q_policy.learning_curve.map((c) => c.mean_reward) }]} />
          <p className="small muted">{b.q_policy.algorithm}. {b.q_policy.states_visited} states visited, {b.q_policy.train_seconds}s to train. alpha {b.config.train.alpha}, gamma {b.config.train.gamma}, epsilon {b.config.train.epsilon_start} to {b.config.train.epsilon_end}.</p>
          <details className="small"><summary>State, actions, reward</summary>
            <ul style={{ paddingLeft: 18 }}>{Object.entries(b.q_policy.state).map(([k, v]) => <li key={k}>{v}</li>)}</ul>
            <p>Actions: {b.q_policy.actions.join(", ")}.</p>
            <p>{b.q_policy.reward}</p>
          </details>
        </section>
        <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </aside>
    </div>
  );
}
