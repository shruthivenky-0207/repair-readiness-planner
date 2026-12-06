import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { BenchmarkSummary, CompareResponse, CompareRun, MetricName, Network, PolicyName } from "../api/types";
import { money, num, pct } from "../lib/format";
import type { CameraPreset, SceneModel, SceneShipment } from "../scene/NetworkScene";
import { useTimeline } from "../scene/Stage";
import { STATE_COLORS } from "../scene/geometry";
import { LineChart } from "../components/Charts";
import { MARKER_LEGEND, Timeline } from "../components/Timeline";
import { CompareNumbers, CompareStage, DifferencePanel, type CompareSide } from "../components/CompareStage";

export const POLICY_COLORS: Record<PolicyName, string> = {
  fixed_minmax: "#8c9aa5", adaptive_rule: "#3f6e9e", rolling_horizon: "#9a4d8f", q_learning: "#a0522d",
};
export const SHORT: Record<PolicyName, string> = {
  fixed_minmax: "Fixed min/max", adaptive_rule: "Adaptive + rule", rolling_horizon: "Rolling horizon", q_learning: "Q-learning",
};
const ORDER: PolicyName[] = ["fixed_minmax", "adaptive_rule", "rolling_horizon", "q_learning"];
const METRICS: { key: MetricName; label: string; fmt: (v: number) => string; better: "low" | "high" }[] = [
  { key: "total_cost", label: "Modeled operating cost", fmt: (v) => money(v), better: "low" },
  { key: "job_days", label: "Waiting job-days", fmt: (v) => num(v, 2), better: "low" },
  { key: "parts_ready_rate", label: "On-time parts-ready", fmt: (v) => pct(v, 1), better: "high" },
  { key: "freight", label: "Network freight", fmt: (v) => money(v), better: "low" },
  { key: "avg_inventory_value", label: "Avg kit inventory value", fmt: (v) => money(v), better: "low" },
  { key: "donor_shortage_job_days", label: "Donor shortage job-days", fmt: (v) => num(v, 2), better: "low" },
];
const BENCH_ROUTES = ["SC-PRR", "SC-CDH", "DC-TRN"];

export function buildBenchScene(net: Network, run: CompareRun, day: number): SceneModel {
  const f = run.frames[Math.min(day, run.frames.length - 1)];
  const ships = new Map<string, SceneShipment>();
  for (const fr of run.frames)
    for (const s of fr.shipments)
      ships.set(s.id, { id: s.id, source: s.source, destination: s.destination, dispatch: s.dispatch_day, eta: s.eta_day, qty: s.qty, part: s.part, delayed: s.delayed, mode: s.mode });
  const stock: SceneModel["stock"] = {}, labels: SceneModel["labels"] = {}, backlog: SceneModel["backlog"] = {};
  for (const [loc, v] of Object.entries(f.locations)) {
    const k = v.parts["KIT-DR"];
    const qty = k ? k.on_hand + k.reserved : 0;
    if (loc.startsWith("SC")) {
      stock[loc] = [{ part: "KIT-DR", qty, color: STATE_COLORS.kit, size: 0.17 }];
      backlog[loc] = { waiting: v.waiting, ready: v.ready };
      labels[loc] = `${qty} kits${v.waiting ? `, ${v.waiting} jobs waiting` : ""}`;
    } else labels[loc] = "";
  }
  const moving = [...ships.values()].filter((s) => s.dispatch <= day && day < s.eta);
  const routeOf = (s: SceneShipment) => net.routes.find((r) => r.source === s.source && r.destination === s.destination && r.mode === s.mode)?.id;
  return {
    locations: net.locations.filter((l) => BENCH_ROUTES.includes(l.id)),
    routes: net.routes.filter((r) => BENCH_ROUTES.includes(r.source) && ["SC-PRR", "SC-CDH"].includes(r.destination)),
    stock, labels, backlog, shipments: [...ships.values()],
    disruptedRoutes: moving.filter((s) => s.delayed).map(routeOf).filter((x): x is string => !!x),
    activeRoutes: moving.filter((s) => !s.delayed).map(routeOf).filter((x): x is string => !!x),
    focus: "SC-PRR", donor: "SC-CDH",
  };
}

export default function PolicyBenchmark({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const bench = useLatest<BenchmarkSummary>();
  const cmp = useLatest<CompareResponse>();
  const [seed, setSeed] = useState<number | null>(null);
  const [pair, setPair] = useState<[PolicyName, PolicyName]>(["adaptive_rule", "q_learning"]);
  const [metric, setMetric] = useState<MetricName>("total_cost");
  const [diffDay, setDiffDay] = useState<number | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const tl = useTimeline(59, reducedMotion);

  useEffect(() => {
    bench.run("bench", (s) => api.get<BenchmarkSummary>("/api/benchmarks/latest", s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback((s: number, p: [PolicyName, PolicyName]) => {
    setSeed(s);
    setPair(p);
    setDiffDay(null);
    tl.jump(0);
    const key = `${s}:${p[0]}:${p[1]}`;
    cmp.run(key, (sig) => api.get<CompareResponse>(`/api/benchmarks/compare?seed=${s}&a=${p[0]}&b=${p[1]}`, sig));
  }, [cmp, tl]);

  useEffect(() => {
    if (bench.data && seed === null) load(bench.data.featured_seeds.q_worst_vs_rule, pair);
  }, [bench.data, seed, pair, load]);

  const b = bench.data;
  // ignore a response that belongs to a superseded selection
  const c = cmp.data && cmp.data.seed === seed && cmp.data.a === pair[0] && cmp.data.b === pair[1] ? cmp.data : null;

  const sides: [CompareSide, CompareSide] | null = useMemo(() => {
    if (!c) return null;
    const side = (p: PolicyName, k: "a" | "b"): CompareSide => ({
      key: p, label: SHORT[p], color: POLICY_COLORS[p], model: buildBenchScene(net, c.runs[p], tl.day), series: c.series[k],
      modeledCost: c.runs[p].total_cost, costNote: `${c.runs[p].job_days} job-days, ${money(c.runs[p].freight)} freight, holding, donor`,
    });
    return [side(c.a, "a"), side(c.b, "b")];
  }, [c, net, tl.day]);

  const jump = useCallback((d: number | null | undefined) => {
    if (d === null || d === undefined) return;
    setDiffDay(d);
    tl.jump(d);
  }, [tl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey || !c) return;
      if (e.key === " ") { e.preventDefault(); tl.toggle(); }
      else if (e.key === "ArrowRight") tl.step(1);
      else if (e.key === "ArrowLeft") tl.step(-1);
      else if (e.key === "j" || e.key === "J") jump(c.first_difference?.day);
      else if (e.key === "n" || e.key === "N") jump(c.difference_days.find((d) => d > (diffDay ?? -1)));
      else return;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [c, tl, jump, diffDay]);

  if (bench.error) return <div className="empty"><div className="error-box" role="alert"><span>{bench.error}</span><button className="btn" onClick={bench.retry}>Retry</button></div></div>;
  if (!b) return <div className="empty">Loading saved benchmark</div>;
  const order = ORDER.filter((p) => b.summary[p]);
  const m = METRICS.find((x) => x.key === metric)!;
  const maxV = Math.max(...order.map((p) => b.summary[p][metric].mean + b.summary[p][metric].ci95));
  const detail = c && diffDay !== null ? c.details[String(diffDay)] ?? null : null;
  const nextDiff = c?.difference_days.find((d) => d > (diffDay ?? -1));

  return (
    <div className="view">
      <section className="stage" aria-label="Policy Benchmark" data-testid="benchmark-ready">
        <div className="stage-head">
          <div className="title">
            <h2>Same disruption, two policies</h2>
            <span className="muted small" data-testid="bench-meta">
              {b.benchmark_id}: {b.scenario_count} held-out scenarios (seeds {b.config.held_out_seeds[0]} to {b.config.held_out_seeds[1]}), Q-table {b.q_table_hash}
            </span>
          </div>
          <label className="small">Seed{" "}
            <select value={seed ?? ""} onChange={(e) => load(Number(e.target.value), pair)} data-testid="seed-select">
              {b.replay_seeds.map((s) => <option key={`f${s}`} value={s}>{s} {s === b.featured_seeds.q_worst_vs_rule ? "(Q-learning's worst vs rule)" : s === b.featured_seeds.q_best_vs_rule ? "(Q-learning's best vs rule)" : ""}</option>)}
              {b.held_out_seed_list.filter((s) => !b.replay_seeds.includes(s)).slice(0, 80).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          {[0, 1].map((i) => (
            <label key={i} className="small">{i === 0 ? "Left" : "Right"}{" "}
              <select value={pair[i]} data-testid={`policy-${i === 0 ? "a" : "b"}`}
                onChange={(e) => { const p = [...pair] as [PolicyName, PolicyName]; p[i] = e.target.value as PolicyName; if (seed !== null) load(seed, p); }}>
                {order.map((p) => <option key={p} value={p}>{SHORT[p]}</option>)}
              </select>
            </label>
          ))}
        </div>
        {c && (
          <div className="stage-bar">
            <button className="btn primary" onClick={() => jump(c.first_difference?.day)} disabled={!c.first_difference} data-testid="jump-difference">
              Jump to first decision difference<kbd>J</kbd>
            </button>
            {c.decisive_difference && c.decisive_difference.day !== c.first_difference?.day && (
              <button className="btn" onClick={() => jump(c.decisive_difference?.day)} data-testid="jump-decisive">
                Decision before waiting splits: day {c.decisive_difference.day}
              </button>
            )}
            <button className="btn" onClick={() => jump(nextDiff)} disabled={nextDiff === undefined} data-testid="next-difference">
              Next difference<kbd>N</kbd>
            </button>
            <span className="small muted">
              {c.difference_days.length} days with different decisions.
              {c.waiting_divergence_day !== null ? ` Waiting first differs on day ${c.waiting_divergence_day}.` : " Waiting never differs."}
            </span>
          </div>
        )}
        {cmp.loading && <div className="loading-bar" />}
        {cmp.error && <div className="error-box" role="alert"><span>{cmp.error}</span><button className="btn" onClick={cmp.retry}>Retry</button></div>}
        {sides && c ? (
          <CompareStage sides={sides} tl={tl} reducedMotion={reducedMotion} preset={preset} setPreset={setPreset}
            nonce={nonce} bumpNonce={() => setNonce((n) => n + 1)} presets={["network", "focus", "donor"]}
            runId={`${c.benchmark_id}:${c.seed}:${c.a}:${c.b}`} />
        ) : <div className="scene-wrap"><div className="empty">Loading replay</div></div>}
        {c && (
          <>
            <Timeline tl={tl} horizon={59} lanes={[{ label: SHORT[c.a], markers: c.markers.a }, { label: SHORT[c.b], markers: c.markers.b }]}
              differences={c.difference_days} onDifference={jump} />
            <div className="tl-foot">{MARKER_LEGEND}</div>
          </>
        )}
        {c && sides && (
          <div className="stage-detail">
            <p className="small" data-testid="scenario-line">
              Seed {c.seed}: {c.spec.conditions.join(", ")}
              {c.spec.route_delay && `; standard route ${c.spec.route_delay[2]} days slower on days ${c.spec.route_delay[0]} to ${c.spec.route_delay[1] - 1}`}
              {c.spec.spike && `; demand x${c.spec.spike[2]} on days ${c.spec.spike[0]} to ${c.spec.spike[1] - 1}`}
              {c.spec.donor_change && `; ${c.spec.donor_change[1]} donor jobs added on day ${c.spec.donor_change[0]}`}.
              {" "}Both policies face the same jobs and delays; only their decisions differ.
            </p>
            <CompareNumbers sides={sides} day={tl.day} costPerJobDay={b.config.reward_weights.job_day} />
            {detail ? (
              <DifferencePanel detail={detail} labels={[SHORT[c.a], SHORT[c.b]]} colors={[POLICY_COLORS[c.a], POLICY_COLORS[c.b]]}
                title={diffDay === c.first_difference?.day ? `First decision difference: day ${detail.day}` : `Decisions differ on day ${detail.day}`} />
            ) : (
              <p className="small muted hint">Press Jump to first decision difference, or click a diamond on the timeline.</p>
            )}
          </div>
        )}
      </section>
      <aside className="dock">
        <section className="block">
          <header><h3>Mean over {b.scenario_count} held-out scenarios</h3></header>
          <div className="seg" role="group" aria-label="Metric">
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
                    <line x1={((s.mean - s.ci95) / maxV) * 200} x2={((s.mean + s.ci95) / maxV) * 200} y1={7} y2={7} stroke="#17232d" strokeWidth={1.5} />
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
                const [a, cc] = k.split(" - ") as [PolicyName, PolicyName];
                return (
                  <tr key={k}><td>{SHORT[a]} vs {SHORT[cc]}</td><td>{money(v.total_cost.mean)}</td>
                    <td>{money(v.total_cost.mean - v.total_cost.ci95)} to {money(v.total_cost.mean + v.total_cost.ci95)}</td>
                    <td>{num(v.job_days.mean, 2)}</td><td>{pct(v.a_better_cost_share)}</td></tr>
                );
              })}
            </tbody>
          </table>
          <p className="small muted">First minus second, per scenario. Negative cost means the first policy was cheaper.</p>
        </section>
        <section className="block">
          <header><h3>By disruption condition (mean cost)</h3></header>
          <table className="cmp" data-testid="condition-table">
            <thead><tr><th>Condition</th><th>n</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}</tr></thead>
            <tbody>
              {Object.entries(b.by_condition).map(([cond, v]) => {
                const best = order.reduce((x, y) => (v[x].total_cost <= v[y].total_cost ? x : y));
                return (
                  <tr key={cond}><td>{cond}</td><td>{v.scenarios}</td>{order.map((p) => <td key={p} style={{ fontWeight: p === best ? 700 : 400 }}>{money(v[p].total_cost)}</td>)}</tr>
                );
              })}
            </tbody>
          </table>
        </section>
        <section className="block">
          <header><h3>Q-learning training</h3></header>
          <LineChart x={b.q_policy.learning_curve.map((x) => x.episode)} height={140} yLabel="Mean episode reward"
            series={[{ label: "reward", color: POLICY_COLORS.q_learning, values: b.q_policy.learning_curve.map((x) => x.mean_reward) }]} />
          <p className="small muted">{b.q_policy.algorithm}. {b.q_policy.states_visited} states visited.</p>
        </section>
        <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </aside>
    </div>
  );
}
