import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { BenchmarkSummary, CompareResponse, CompareRun, DatasetName, MetricName, Network, PolicyName } from "../api/types";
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
  { key: "holding_cost", label: "Holding cost", fmt: (v) => money(v), better: "low" },
  { key: "donor_shortage_job_days", label: "Donor shortage job-days", fmt: (v) => num(v, 2), better: "low" },
  { key: "unresolved_backlog", label: "Backlog at day 60", fmt: (v) => num(v, 2), better: "low" },
];
const DATASET_LABEL: Record<DatasetName, string> = { synthetic: "Interview Scenario", external: "External Benchmark" };
const DATASET_NOTE: Record<DatasetName, string> = {
  synthetic: "Synthetic demand with spikes, route delays, and donor changes.",
  external: "Monthly demand shape from public car parts sales; network and disruptions synthetic.",
};
type DockTab = "daily" | "lifecycle" | "data";
const monthLabel = (i: number) => `${1998 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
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
  const [dataset, setDataset] = useState<DatasetName>("synthetic");
  const [tab, setTab] = useState<DockTab>("daily");
  const [seed, setSeed] = useState<number | null>(null);
  const [pair, setPair] = useState<[PolicyName, PolicyName]>(["adaptive_rule", "q_learning"]);
  const [metric, setMetric] = useState<MetricName>("total_cost");
  const [diffDay, setDiffDay] = useState<number | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const tl = useTimeline(59, reducedMotion);

  useEffect(() => {
    setSeed(null);
    bench.run(dataset, (s) => api.get<BenchmarkSummary>(`/api/benchmarks/latest?dataset=${dataset}`, s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset]);

  const load = useCallback((s: number, p: [PolicyName, PolicyName], ds: DatasetName) => {
    setSeed(s);
    setPair(p);
    setDiffDay(null);
    tl.jump(0);
    const key = `${ds}:${s}:${p[0]}:${p[1]}`;
    cmp.run(key, (sig) => api.get<CompareResponse>(`/api/benchmarks/compare?dataset=${ds}&seed=${s}&a=${p[0]}&b=${p[1]}`, sig));
  }, [cmp, tl]);

  // a summary for a dataset that is no longer selected is never shown
  const b = bench.data && bench.data.dataset === dataset ? bench.data : null;
  useEffect(() => {
    if (b && seed === null) load(b.result.featured_seeds.q_worst_vs_rule, pair, dataset);
  }, [b, seed, pair, load, dataset]);

  // ignore a response that belongs to a superseded selection
  const c = cmp.data && cmp.key === `${dataset}:${seed}:${pair[0]}:${pair[1]}` ? cmp.data : null;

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
  const R = b.result;
  const order = ORDER.filter((p) => R.summary[p]);
  const m = METRICS.find((x) => x.key === metric)!;
  const maxV = Math.max(...order.map((p) => R.summary[p][metric].mean + R.summary[p][metric].ci95));
  const fs = R.featured_seeds;
  const best = R.ranking_by_mean_cost[0], second = R.ranking_by_mean_cost[1];
  const bestPair = R.paired_differences[`${best} - ${second}`];
  const seedLabel = (s: number) => s === fs.top_policy_worst.seed ? `(${SHORT[best]}'s worst vs ${SHORT[second]})`
    : s === fs.q_worst_vs_rule ? "(Q-learning's worst vs rule)" : s === fs.q_best_vs_rule ? "(Q-learning's best vs rule)" : "";
  const featuredSeeds = [...new Set([fs.top_policy_worst.seed, fs.q_worst_vs_rule, fs.q_best_vs_rule])];
  const detail = c && diffDay !== null ? c.details[String(diffDay)] ?? null : null;
  const nextDiff = c?.difference_days.find((d) => d > (diffDay ?? -1));

  return (
    <div className="view">
      <section className="stage" aria-label="Policy Benchmark" data-testid={c ? "benchmark-ready" : "benchmark-loading"}>
        <div className="stage-head">
          <div className="title">
            <h2>Same disruption, two policies</h2>
            <span className="muted small" data-testid="bench-meta">
              {DATASET_LABEL[dataset]}: {R.scenario_count} held-out scenarios (seeds {b.config.held_out_seeds[0]} to {b.config.held_out_seeds[1]}), {b.benchmark_id}, Q-table {b.q_table_hash}
            </span>
          </div>
          <div className="seg" role="group" aria-label="Dataset">
            {b.available_datasets.map((d) => (
              <button key={d} aria-pressed={dataset === d} onClick={() => setDataset(d)} data-testid={`dataset-${d}`} title={DATASET_NOTE[d]}>{DATASET_LABEL[d]}</button>
            ))}
          </div>
          <label className="small">Seed{" "}
            <select value={seed ?? ""} onChange={(e) => load(Number(e.target.value), pair, dataset)} data-testid="seed-select">
              {featuredSeeds.map((s) => <option key={`f${s}`} value={s}>{s} {seedLabel(s)}</option>)}
              {R.held_out_seed_list.filter((s) => !featuredSeeds.includes(s)).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          {[0, 1].map((i) => (
            <label key={i} className="small">{i === 0 ? "Left" : "Right"}{" "}
              <select value={pair[i]} data-testid={`policy-${i === 0 ? "a" : "b"}`}
                onChange={(e) => { const p = [...pair] as [PolicyName, PolicyName]; p[i] = e.target.value as PolicyName; if (seed !== null) load(seed, p, dataset); }}>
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
              {c.spec.series && c.spec.start_month != null && `; demand shape from car parts series ${c.spec.series}, ${monthLabel(c.spec.start_month)} and ${monthLabel(c.spec.start_month + 1)}`}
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
        <section className="block recommend" data-testid="recommendation">
          <header><h3>Recommendation for {DATASET_LABEL[dataset]}</h3></header>
          <p><b>{SHORT[best]}</b> has the lowest mean modeled cost, {money(R.summary[best].total_cost.mean)} per 60-day scenario.
            {bestPair && <> Against {SHORT[second]} on the same {R.scenario_count} scenarios it is {money(Math.abs(bestPair.total_cost.mean))} {bestPair.total_cost.mean < 0 ? "cheaper" : "dearer"}{" "}
              (95% CI {money(bestPair.total_cost.mean - bestPair.total_cost.ci95)} to {money(bestPair.total_cost.mean + bestPair.total_cost.ci95)}) and cheaper in {pct(bestPair.a_better_cost_share)} of them.</>}
          </p>
          <p className="small">It still loses some scenarios. The worst is seed {fs.top_policy_worst.seed}, {money(fs.top_policy_worst.cost_gap)} above {SHORT[second]}.</p>
          <button className="btn" data-testid="loss-case" onClick={() => load(fs.top_policy_worst.seed, [second, best], dataset)}>Replay the loss case</button>
        </section>
        <div className="seg dock-tabs" role="tablist" aria-label="Experiment">
          {([["daily", "Daily operations"], ["lifecycle", "Opening plus operations"], ["data", "Data and setup"]] as [DockTab, string][]).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} aria-pressed={tab === k} onClick={() => setTab(k)} data-testid={`bench-tab-${k}`}>{l}</button>
          ))}
        </div>
        {tab === "daily" && (
          <>
            <section className="block">
              <header><h3>Mean over {R.scenario_count} held-out scenarios</h3></header>
              <div className="seg wrap" role="group" aria-label="Metric">
                {METRICS.map((x) => <button key={x.key} aria-pressed={metric === x.key} onClick={() => setMetric(x.key)}>{x.label}</button>)}
              </div>
              <div data-testid="bench-bars" style={{ display: "grid", gap: 6 }}>
                {order.map((p) => {
                  const st = R.summary[p][metric];
                  return (
                    <div key={p} style={{ display: "grid", gridTemplateColumns: "118px 1fr 92px", gap: 8, alignItems: "center" }} className="small">
                      <span>{SHORT[p]}</span>
                      <svg viewBox="0 0 200 14" width="100%" height="14" aria-hidden>
                        <rect x={0} y={2} width={maxV > 0 ? (st.mean / maxV) * 200 : 0} height={10} fill={POLICY_COLORS[p]} />
                        {maxV > 0 && <line x1={((st.mean - st.ci95) / maxV) * 200} x2={((st.mean + st.ci95) / maxV) * 200} y1={7} y2={7} stroke="#17232d" strokeWidth={1.5} />}
                      </svg>
                      <span className="num" data-testid={`mean-${p}`}>{m.fmt(st.mean)}</span>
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
                    <tr key={x.key}><td>{x.label}</td>{order.map((p) => <td key={p}>{x.fmt(R.summary[p][x.key].mean)}<br /><span className="muted">{x.fmt(R.summary[p][x.key].sd)}</span></td>)}</tr>
                  ))}
                  <tr className="group"><td colSpan={order.length + 1}>Modeled cost by component (mean)</td></tr>
                  {(["waiting", "freight", "holding", "donor"] as const).map((k) => (
                    <tr key={k}><td>{{ waiting: "Prairie Ridge waiting", freight: "Freight", holding: "Holding", donor: "Donor shortage" }[k]}</td>
                      {order.map((p) => <td key={p}>{money(R.cost_parts_mean[p][k])}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section className="block">
              <header><h3>Paired differences on the same scenarios</h3></header>
              <table className="cmp" data-testid="paired-table">
                <thead><tr><th>Comparison</th><th>Cost diff</th><th>95% CI</th><th>Job-days</th><th>First wins</th></tr></thead>
                <tbody>
                  {Object.entries(R.paired_differences).map(([k, v]) => {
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
              <header><h3>Normal and disrupted scenarios (mean cost)</h3></header>
              <table className="cmp" data-testid="condition-table">
                <thead><tr><th>Scenarios</th><th>n</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}</tr></thead>
                <tbody>
                  {Object.entries(R.normal_vs_disrupted).map(([name, v]) => (
                    <tr key={name}><td>{name}</td><td>{v.scenarios}</td>{order.map((p) => <td key={p}>{v[p] === null ? "" : money(v[p] as number)}</td>)}</tr>
                  ))}
                  <tr className="group"><td colSpan={order.length + 2}>By condition (scenarios can have several)</td></tr>
                  {Object.entries(R.by_condition).map(([cond, v]) => {
                    const top = order.reduce((x, y) => (v[x].total_cost <= v[y].total_cost ? x : y));
                    return (
                      <tr key={cond}><td>{cond}</td><td>{v.scenarios}</td>{order.map((p) => <td key={p} style={{ fontWeight: p === top ? 700 : 400 }}>{money(v[p].total_cost)}</td>)}</tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <section className="block">
              <header><h3>If a waiting job-day cost something else</h3></header>
              <table className="cmp" data-testid="sensitivity-table">
                <thead><tr><th>$ per job-day</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}<th>Best</th></tr></thead>
                <tbody>
                  {R.job_day_sensitivity.map((row) => (
                    <tr key={row.job_day_cost} className={row.job_day_cost === b.config.reward_weights.job_day ? "selected" : ""}>
                      <td>{money(row.job_day_cost)}</td>{order.map((p) => <td key={p}>{money(row.mean_cost[p])}</td>)}<td>{SHORT[row.ranking[0]]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="small muted">Same runs, re-priced. Policies were tuned and trained at {money(b.config.reward_weights.job_day)}, the highlighted row.</p>
            </section>
            <section className="block">
              <header><h3>Decision time</h3></header>
              <table className="cmp" data-testid="latency-table">
                <thead><tr><th>Policy</th><th>Mean ms per day</th><th>p95 ms</th></tr></thead>
                <tbody>
                  {order.map((p) => <tr key={p}><td>{SHORT[p]}</td><td>{num(R.decision_latency[p].mean_ms, 3)}</td><td>{num(R.decision_latency[p].p95_ms, 3)}</td></tr>)}
                </tbody>
              </table>
              <p className="small muted">{b.config.setup}. Rolling horizon looks {b.config.rolling_horizon.lookahead_days} days ahead, chosen on training seeds {b.config.rolling_horizon.tuning_seeds[0]} to {b.config.rolling_horizon.tuning_seeds[1]} ({Object.entries(b.config.rolling_horizon.mean_cost_by_lookahead).map(([h, v]) => `${h} days ${money(v)}`).join(", ")}).</p>
            </section>
          </>
        )}
        {tab === "lifecycle" && (b.lifecycle ? (
          <section className="block" data-testid="lifecycle">
            <header><h3>Opening plan times operating policy, {b.lifecycle.scenario_count} scenarios</h3></header>
            <p className="small muted">The opening plan sets Prairie Ridge's starting mounting kits (ABC rule {b.lifecycle.start_kits.abc}, CP-SAT {b.lifecycle.start_kits.cpsat}, from the default opening comparison). Then each policy runs the same 60 days. {DATASET_LABEL[b.lifecycle.dataset]} demand.</p>
            <table className="cmp lifecycle-matrix" data-testid="lifecycle-matrix">
              <thead><tr><th>Operating policy</th>
                {Object.keys(b.lifecycle.start_kits).map((plan) => <th key={plan}>{plan === "abc" ? "ABC rule" : "CP-SAT"} start<div className="muted small">{b.lifecycle!.start_kits[plan]} kits</div></th>)}
                {b.lifecycle.paired_opening_effect && <th>CP-SAT minus ABC<div className="muted small">paired, 95% CI</div></th>}</tr></thead>
              <tbody>
                {ORDER.map((p) => {
                  const e = b.lifecycle!.paired_opening_effect?.[p];
                  return (
                    <tr key={p}><td>{SHORT[p]}</td>
                      {Object.keys(b.lifecycle!.start_kits).map((plan) => {
                        const k = `${plan}|${p}`;
                        const st = b.lifecycle!.summary[k];
                        return <td key={plan} className={b.lifecycle!.ranking_by_mean_cost[0] === k ? "best" : ""}>{money(st.total_cost.mean)}<div className="muted small">{num(st.job_days.mean, 1)} job-days</div></td>;
                      })}
                      {e && <td>{money(e.total_cost.mean)}<div className="muted small">{money(e.total_cost.mean - e.total_cost.ci95)} to {money(e.total_cost.mean + e.total_cost.ci95)}</div></td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="small muted">Mean modeled operating cost over the same scenarios. The shaded cell is the cheapest of the eight combinations.</p>
            <p className="small muted">Opening spend is not in these costs; see Opening Stock for spend and coverage. Only the mounting kit at Prairie Ridge carries over: kits that CP-SAT pools at Trinity DC are not added, because the simulated DC already holds ample stock. That favors the ABC start, which keeps every kit local.</p>
          </section>
        ) : <p className="small muted">No lifecycle results saved. Run make opening, then make benchmark.</p>)}
        {tab === "data" && (
          <>
            {b.provenance ? (
              <section className="block" data-testid="provenance">
                <header><h3>External data provenance</h3></header>
                <dl className="kv wide">
                  <div><dt>Dataset</dt><dd><a href={b.provenance.source.url} target="_blank" rel="noreferrer">{b.provenance.source.name}</a></dd></div>
                  <div><dt>Creators</dt><dd>{b.provenance.source.creators.join(", ")}</dd></div>
                  <div><dt>License</dt><dd><a href={b.provenance.source.license_url} target="_blank" rel="noreferrer">{b.provenance.source.license}</a></dd></div>
                  <div><dt>Version</dt><dd>{b.provenance.source.version}, DOI {b.provenance.source.doi}</dd></div>
                  <div><dt>Retrieved</dt><dd>{b.provenance.source.retrieved}</dd></div>
                  <div><dt>SHA-256</dt><dd className="hash">{b.provenance.source.zip_sha256}</dd></div>
                  <div><dt>Rows</dt><dd>{num(b.provenance.rows_in_source)} series-months, {b.provenance.date_range[0]} to {b.provenance.date_range[1]}</dd></div>
                  <div><dt>Kept</dt><dd>{b.provenance.selection.series_kept} series: {b.provenance.selection.rule}</dd></div>
                  <div><dt>Split</dt><dd>train {b.provenance.split.train_range.join(" to ")}, held out {b.provenance.split.held_out_range.join(" to ")}</dd></div>
                  <div><dt>From the data</dt><dd>{b.provenance.fields_original.join(", ")}</dd></div>
                  <div><dt>Generated</dt><dd>{b.provenance.fields_generated.join("; ")}</dd></div>
                </dl>
                <div className="note warn small">{b.provenance.caveat}</div>
                <p className="small muted">{b.provenance.source.attribution}</p>
              </section>
            ) : (
              <section className="block">
                <header><h3>Interview Scenario data</h3></header>
                <p className="small">All inputs are synthetic: fictional facilities, generated repair jobs, route delays, demand spikes, and donor schedule changes. Switch to External Benchmark to see public-data provenance.</p>
              </section>
            )}
            {b.historical_v1 && (
              <section className="block" data-testid="historical-v1">
                <header><h3>Earlier benchmark, kept for reference</h3></header>
                <p className="small">{b.historical_v1.benchmark_id}, Q-table {b.historical_v1.q_table_hash}, {b.historical_v1.scenario_count} scenarios: {Object.entries(b.historical_v1.mean_total_cost).map(([p, v]) => `${SHORT[p as PolicyName] ?? p} ${money(v, 2)}`).join(", ")}.</p>
                <p className="small muted">{b.historical_v1.note}</p>
              </section>
            )}
            <section className="block">
              <header><h3>Q-learning training</h3></header>
              <LineChart x={b.q_policy.learning_curve.map((x) => x.episode)} height={140} yLabel="Mean episode reward"
                series={[{ label: "reward", color: POLICY_COLORS.q_learning, values: b.q_policy.learning_curve.map((x) => x.mean_reward) }]} />
              <p className="small muted">{b.q_policy.algorithm}. {b.q_policy.states_visited} states visited. Trained on synthetic seeds {b.config.training_seeds[0]} to {b.config.training_seeds[1]} only.</p>
            </section>
            <ul className="small muted" style={{ paddingLeft: 18, margin: 0 }}>{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </>
        )}
      </aside>
    </div>
  );
}
