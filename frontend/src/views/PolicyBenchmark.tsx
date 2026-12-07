import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ignoreHotkey } from "../lib/keys";
import { api, useLatest } from "../api/client";
import type { BenchmarkSummary, CompareResponse, CompareRun, DatasetBlock, DatasetName, Network, OpeningGrid, PolicyName } from "../api/types";
import { money, num, pct } from "../lib/format";
import type { CameraPreset, SceneModel, SceneShipment } from "../scene/NetworkScene";
import { CameraTools, Viewport, useTimeline } from "../scene/Stage";
import { STATE_COLORS } from "../scene/geometry";
import { LineChart } from "../components/Charts";
import { ChartCard, DotRows, Legend, LinesChart, ScatterChart, type Shape } from "../components/DashCharts";
import { MARKER_LEGEND, Timeline } from "../components/Timeline";
import { CompareNumbers, CompareStage, DifferencePanel, versus, type CompareSide } from "../components/CompareStage";
import { Def, KPI } from "../lib/kpi";
import { copyLink, setViewParams } from "../lib/links";

/** Validated as a set (all pairs, light surface): worst CVD separation 12.6, normal-vision 16.5. */
export const POLICY_COLORS: Record<PolicyName, string> = {
  fixed_minmax: "#5c6b75", adaptive_rule: "#257de0", rolling_horizon: "#f47230", q_learning: "#00b894",
};
/** A second encoding beside color, so a policy is never identified by hue alone. */
export const POLICY_SHAPE: Record<PolicyName, Shape> = {
  fixed_minmax: "square", adaptive_rule: "circle", rolling_horizon: "diamond", q_learning: "triangle",
};
export const SHORT: Record<PolicyName, string> = {
  fixed_minmax: "Fixed min/max", adaptive_rule: "Adaptive + rule", rolling_horizon: "Rolling horizon", q_learning: "Q-learning",
};
const ORDER: PolicyName[] = ["fixed_minmax", "adaptive_rule", "rolling_horizon", "q_learning"];
const DEFAULT_BASELINE: PolicyName = "adaptive_rule";
const DATASET_LABEL: Record<DatasetName, string> = { synthetic: "Interview Scenario", external: "External Benchmark" };
const DATASET_NOTE: Record<DatasetName, string> = {
  synthetic: "Synthetic demand with spikes, route delays, and donor changes.",
  external: "Monthly demand shape from public car parts sales; network, jobs, lead times, and disruptions synthetic.",
};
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

/* ---------- paired comparison against a chosen baseline ---------- */

/** Paired statistics of `p` minus `base`. Stored keys follow ranking order, so flip when needed. */
export function pairVs(R: DatasetBlock, p: PolicyName, base: PolicyName) {
  const direct = R.paired_differences[`${p} - ${base}`];
  const rev = R.paired_differences[`${base} - ${p}`];
  const v = direct ?? rev;
  if (!v) return null;
  const sgn = direct ? 1 : -1;
  const mean = sgn * v.total_cost.mean;
  const o = v.outcomes;
  // stored interval ends are computed before rounding; flip them with the orientation
  const lo0 = v.total_cost.lo ?? v.total_cost.mean - v.total_cost.ci95, hi0 = v.total_cost.hi ?? v.total_cost.mean + v.total_cost.ci95;
  return {
    mean, lo: direct ? lo0 : -hi0, hi: direct ? hi0 : -lo0, n: v.total_cost.n ?? o.scenarios,
    lower: direct ? o.a_lower : o.b_lower, tie: o.tie, higher: direct ? o.b_lower : o.a_lower, scenarios: o.scenarios, tieRule: o.tie_rule,
  };
}
export type PairStats = NonNullable<ReturnType<typeof pairVs>>;

const bound = (v: number) => (Math.abs(v) < 0.005 ? "$0" : `${money(Math.abs(v), 2)} ${v < 0 ? "lower" : "higher"}`);
/** "$43.05 to $64.57 lower" when both ends agree, "$42.95 lower to $2.72 higher" when the interval crosses zero. */
export function ciText(lo: number, hi: number): string {
  if (lo < 0 && hi < 0) return `${money(Math.abs(hi), 2)} to ${money(Math.abs(lo), 2)} lower`;
  if (lo > 0 && hi > 0) return `${money(lo, 2)} to ${money(hi, 2)} higher`;
  return `${bound(lo)} to ${bound(hi)}`;
}
/** "$53.81 lower per scenario (95% CI $43.05 to $64.57 lower)", with the uncertainty stated when the interval crosses zero. */
export function diffSentence(d: PairStats, baseLabel: string): { text: string; uncertain: boolean } {
  const crosses = d.lo < 0 && d.hi > 0;
  const ci = `95% CI ${ciText(d.lo, d.hi)}`;
  if (Math.abs(d.mean) < 0.005) return { text: `Same mean cost as ${baseLabel} (${ci})`, uncertain: true };
  const dir = d.mean < 0 ? "lower" : "higher";
  return crosses
    ? { text: `${money(Math.abs(d.mean), 2)} ${dir} observed mean cost than ${baseLabel} on the same seeds (${ci}); the interval crosses zero, so the advantage is uncertain`, uncertain: true }
    : { text: `${money(Math.abs(d.mean), 2)} ${dir} mean cost than ${baseLabel} on the same seeds (${ci})`, uncertain: false };
}

interface Link { dataset: DatasetName | null; seed: number | null; a: PolicyName | null; b: PolicyName | null; day: number | null }
/** A copied address restores dataset, seed, baseline (a), compared policy (b), and day on first load. */
function linkParams(): Link {
  const q = new URLSearchParams(window.location.search);
  const pol = (v: string | null) => (v && v in SHORT ? (v as PolicyName) : null);
  const ds = q.get("dataset");
  const int = (k: string) => (q.get(k) !== null && Number.isFinite(Number(q.get(k))) ? Math.round(Number(q.get(k))) : null);
  return {
    dataset: ds === "external" || ds === "synthetic" ? (ds as DatasetName) : null,
    seed: int("seed"), a: pol(q.get("a")) ?? pol(q.get("baseline")), b: pol(q.get("b")), day: int("bday"),
  };
}
export function replayLink(ds: DatasetName, seed: number, a: PolicyName, b: PolicyName, day: number | null) {
  const q = new URLSearchParams({ view: "forecast", sec: "benchmark", dataset: ds, seed: String(seed), a, b });
  if (day !== null) q.set("bday", String(day));
  return `${window.location.pathname}?${q}`;
}

export default function PolicyBenchmark({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const link = useMemo(linkParams, []);
  const bench = useLatest<BenchmarkSummary>();
  const cmp = useLatest<CompareResponse>();
  const grid = useLatest<OpeningGrid>();
  const [dataset, setDataset] = useState<DatasetName>(link.dataset ?? "synthetic");
  const [baseline, setBaseline] = useState<PolicyName>(link.a ?? DEFAULT_BASELINE);
  const [compared, setCompared] = useState<PolicyName | null>(link.b && link.b !== (link.a ?? DEFAULT_BASELINE) ? link.b : null);
  const [seed, setSeed] = useState<number | null>(link.seed);
  const [pendingDay, setPendingDay] = useState<number | null>(link.day);
  const [diffDay, setDiffDay] = useState<number | null>(null);
  const [shown, setShown] = useState<"a" | "b">("b");
  const [sideBySide, setSideBySide] = useState(false);
  const [basis, setBasis] = useState<"ops" | "opening">("ops");
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const [copied, setCopied] = useState<null | boolean>(null);
  const tl = useTimeline(59, reducedMotion);

  const loadedDataset = useRef(dataset);
  useEffect(() => {
    // a linked seed survives the first load; a dataset switch starts from that dataset's example
    if (loadedDataset.current !== dataset) setSeed(null);
    loadedDataset.current = dataset;
    bench.run(dataset, (s) => api.get<BenchmarkSummary>(`/api/benchmarks/latest?dataset=${dataset}`, s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset]);

  const b = bench.data && bench.data.dataset === dataset ? bench.data : null;
  const R = b?.result ?? null;
  // compared policy: the one with the lowest observed mean cost unless that is the baseline
  const other = useMemo<PolicyName | null>(() => {
    if (!R) return null;
    if (compared && compared !== baseline) return compared;
    return R.ranking_by_mean_cost.find((p) => p !== baseline) ?? null;
  }, [R, compared, baseline]);
  const pair: [PolicyName, PolicyName] | null = other ? [baseline, other] : null;
  const examples = R && other ? R.pair_examples[`${other}|${baseline}`] : null;

  const load = useCallback((s: number, p: [PolicyName, PolicyName], ds: DatasetName, day: number | null = null) => {
    setSeed(s);
    setDiffDay(null);
    setPendingDay(day);
    tl.jump(0);
    cmp.run(`${ds}:${s}:${p[0]}:${p[1]}`, (sig) => api.get<CompareResponse>(`/api/benchmarks/compare?dataset=${ds}&seed=${s}&a=${p[0]}&b=${p[1]}`, sig));
  }, [cmp, tl]);

  // (re)load the replay whenever the scenario or the pair changes
  const want = pair && seed !== null ? `${dataset}:${seed}:${pair[0]}:${pair[1]}` : null;
  useEffect(() => {
    if (!R || !pair) return;
    if (seed === null) {
      const ex = R.pair_examples[`${pair[1]}|${pair[0]}`];
      load(ex?.largest_win?.seed ?? R.featured_seeds.top_policy_worst.seed, pair, dataset);
    } else if (cmp.key !== want) load(seed, pair, dataset, pendingDay);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [R, want]);

  // ignore a response that belongs to a superseded selection
  const c = cmp.data && cmp.key === want ? cmp.data : null;
  const lastDay = c ? c.horizon_days - 1 : 59;

  // land on the linked day once its replay is loaded
  useEffect(() => {
    if (!c || pendingDay === null) return;
    const d = Math.max(0, Math.min(lastDay, pendingDay));
    setPendingDay(null);
    setDiffDay(c.details[String(d)] ? d : null);
    tl.jump(d);
  }, [c, pendingDay, tl, lastDay]);

  // the address always describes the screen, so a copied link reopens it
  useEffect(() => {
    if (seed === null || !pair) return;
    setViewParams("forecast", { sec: "benchmark", dataset, seed, a: pair[0], b: pair[1], bday: tl.day, baseline: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset, seed, pair?.[0], pair?.[1], tl.day]);

  const sides: [CompareSide, CompareSide] | null = useMemo(() => {
    if (!c) return null;
    const side = (p: PolicyName, k: "a" | "b"): CompareSide => ({
      key: p, label: SHORT[p], color: POLICY_COLORS[p], model: buildBenchScene(net, c.runs[p], tl.day), series: c.series[k],
      modeledCost: c.runs[p].total_cost,
      costNote: `${money(c.runs[p].cost_parts?.waiting ?? 0)} waiting + ${money(c.runs[p].cost_parts?.freight ?? 0)} freight + ${money(c.runs[p].cost_parts?.holding ?? 0)} holding + ${money(c.runs[p].cost_parts?.donor ?? 0)} donor`,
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
      if (ignoreHotkey(e) || !c) return;
      if (e.key === " ") { e.preventDefault(); tl.toggle(); }
      else if (e.key === "ArrowRight") tl.step(1);
      else if (e.key === "ArrowLeft") tl.step(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [c, tl]);

  useEffect(() => {
    if (basis === "opening" && !grid.data && !grid.loading) grid.run("grid", (s) => api.get<OpeningGrid>("/api/opening/grid", s));
  }, [basis, grid]);

  if (bench.error) return <div className="empty"><div className="error-box" role="alert"><span>{bench.error}</span><button className="btn" onClick={bench.retry}>Retry</button></div></div>;
  if (!b || !R || !pair || !other) return <div className="empty">Loading saved benchmark</div>;
  const order = ORDER.filter((p) => R.summary[p]);
  const best = R.ranking_by_mean_cost[0];
  const runnerUp = R.ranking_by_mean_cost[1];
  const detail = c && diffDay !== null ? c.details[String(diffDay)] ?? null : null;
  const nextDiff = c?.difference_days.find((d) => d > (diffDay ?? -1));
  const featured = [...new Set([examples?.largest_win?.seed, examples?.largest_loss?.seed, R.featured_seeds.top_policy_worst.seed, 50008].filter((x): x is number => typeof x === "number" && R.held_out_seed_list.includes(x)))];
  const seedNote = (s: number) => s === examples?.largest_win?.seed ? `(${SHORT[other]}'s largest win vs ${SHORT[baseline]})`
    : s === examples?.largest_loss?.seed ? `(${SHORT[other]}'s costliest loss vs ${SHORT[baseline]})` : "";
  const shownSide = sides ? sides[shown === "a" ? 0 : 1] : null;

  return (
    <div className="lab ld bm" data-testid={c ? "benchmark-ready" : "benchmark-loading"}>
      <div className="bm-head">
        <div className="bm-title">
          <h2>Which replenishment policy to run</h2>
          <span className="small muted" data-testid="bench-meta">
            {DATASET_LABEL[dataset]}: {DATASET_NOTE[dataset]} Portfolio demo with fictional sites.
          </span>
        </div>
        <div className="seg" role="group" aria-label="Dataset">
          {b.available_datasets.map((d) => (
            <button key={d} aria-pressed={dataset === d} onClick={() => setDataset(d)} data-testid={`dataset-${d}`} title={DATASET_NOTE[d]}>{DATASET_LABEL[d]}</button>
          ))}
        </div>
        <label className="small">Baseline{" "}
          <select value={baseline} data-testid="baseline-select" onChange={(e) => { const nb = e.target.value as PolicyName; setBaseline(nb); if (compared === nb) setCompared(null); }}>
            {order.map((p) => <option key={p} value={p}>{SHORT[p]}</option>)}
          </select>
        </label>
        <button className="btn" data-testid="copy-link" onClick={async () => { const ok = await copyLink(); setCopied(ok); setTimeout(() => setCopied(null), 2500); }}>Copy link to this view</button>
        <span className="small muted" aria-live="polite">{copied === true ? "Link copied" : copied === false ? "Copy failed: use the address bar" : ""}</span>
      </div>

      <Scorecard b={b} R={R} order={order} baseline={baseline} best={best} runnerUp={runnerUp}
        onReplay={(s, p) => { setCompared(p); setSeed(s); load(s, [baseline, p], dataset); document.getElementById("bm-scenario")?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "start" }); }} />

      <section className="bm-scope" id="bm-scenario" aria-labelledby="scope-scenario">
        <header className="bm-scope-head">
          <h3 id="scope-scenario">Selected 60-day scenario, day 0 through day {lastDay}</h3>
          <label className="small">Seed{" "}
            <select value={seed ?? ""} onChange={(e) => load(Number(e.target.value), pair, dataset)} data-testid="seed-select">
              {featured.map((s) => <option key={`f${s}`} value={s}>{s} {seedNote(s)}</option>)}
              {R.held_out_seed_list.filter((s) => !featured.includes(s)).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label className="small">Compared policy{" "}
            <select value={other} data-testid="policy-b" onChange={(e) => setCompared(e.target.value as PolicyName)}>
              {order.filter((p) => p !== baseline).map((p) => <option key={p} value={p}>{SHORT[p]}</option>)}
            </select>
          </label>
          <span className="small muted">against {SHORT[baseline]} (baseline)</span>
        </header>
        {cmp.loading && <div className="loading-bar" />}
        {cmp.error && <div className="error-box" role="alert"><span>{cmp.error}</span><button className="btn" onClick={cmp.retry}>Retry</button></div>}
        {c ? (
          <div className="bm-scenario">
            <div>
              <p className="small" data-testid="scenario-line">
                Seed {c.seed}: {c.spec.conditions.join(", ") || "no disruption"}
                {c.spec.series && c.spec.start_month != null && `; demand shape from car parts series ${c.spec.series}, ${monthLabel(c.spec.start_month)} and ${monthLabel(c.spec.start_month + 1)}`}
                {c.spec.route_delay && `; standard route ${c.spec.route_delay[2]} days slower on days ${c.spec.route_delay[0]} to ${c.spec.route_delay[1] - 1}`}
                {c.spec.spike && `; demand x${c.spec.spike[2]} on days ${c.spec.spike[0]} to ${c.spec.spike[1] - 1}`}
                {c.spec.donor_change && `; ${c.spec.donor_change[1]} donor jobs added on day ${c.spec.donor_change[0]}`}.
                {" "}Both policies face the same jobs and delays; only their decisions differ.
              </p>
              <Reconcile c={c} />
            </div>
            <div>
              {c.first_difference ? (
                <details className="ld-more" data-testid="first-difference">
                  <summary>Where they first differ: day {c.first_difference.day}</summary>
                  <DifferencePanel detail={c.first_difference} labels={[SHORT[c.a], SHORT[c.b]]} colors={[POLICY_COLORS[c.a], POLICY_COLORS[c.b]]}
                    title={`First decision difference: day ${c.first_difference.day}`} />
                </details>
              ) : <p className="small muted" data-testid="no-difference">The two policies make the same decision every day of this scenario.</p>}
            </div>
          </div>
        ) : <div className="empty small">Loading scenario</div>}
      </section>

      {c && sides && shownSide && (
        <section className="bm-scope ld-replay" aria-labelledby="scope-day">
          <div className="stage-bar">
            <h3 id="scope-day">Selected replay day: close of day {tl.day}</h3>
            {!sideBySide && (
              <div className="seg" role="group" aria-label="Policy shown on the map">
                {(["a", "b"] as const).map((k, i) => (
                  <button key={k} aria-pressed={shown === k} onClick={() => setShown(k)} data-testid={`show-${k}`}>
                    <i className="sw" style={{ background: sides[i].color }} />{sides[i].label}{k === "a" ? " (baseline)" : ""}
                  </button>
                ))}
              </div>
            )}
            <label className="small"><input type="checkbox" checked={sideBySide} onChange={(e) => setSideBySide(e.target.checked)} data-testid="side-by-side" /> Side by side</label>
            <button className="btn" onClick={() => jump(c.first_difference?.day)} disabled={!c.first_difference} data-testid="jump-difference">First decision difference</button>
            <button className="btn" onClick={() => jump(nextDiff)} disabled={nextDiff === undefined} data-testid="next-difference">Next difference</button>
          </div>
          {sideBySide ? (
            <CompareStage sides={sides} tl={tl} reducedMotion={reducedMotion} preset={preset} setPreset={setPreset}
              nonce={nonce} bumpNonce={() => setNonce((n) => n + 1)} presets={["network", "focus", "donor"]} runId={`${c.benchmark_id}:${c.seed}:${c.a}:${c.b}`} />
          ) : (
            <div className="scene-wrap bm-scene" data-testid="scene" data-run={`${c.benchmark_id}:${c.seed}:${c.a}:${c.b}`}>
              {shownSide.model && <Viewport model={shownSide.model} t={tl.t} selected={null} onSelect={() => undefined} reducedMotion={reducedMotion}
                preset={preset} presetNonce={nonce} ariaLabel={`3D network, ${shownSide.label}, day ${tl.day}`} />}
              <CameraTools presets={["network", "focus", "donor"]} preset={preset} setPreset={setPreset} bumpNonce={() => setNonce((n) => n + 1)} />
              <span className="bm-scene-label"><i className="sw" style={{ background: shownSide.color }} />{shownSide.label}, close of day {tl.day}</span>
            </div>
          )}
          <Timeline tl={tl} horizon={lastDay} lanes={[{ label: SHORT[c.a], markers: c.markers.a }, { label: SHORT[c.b], markers: c.markers.b }]}
            differences={c.difference_days} onDifference={jump} />
          <div className="tl-foot">{MARKER_LEGEND}</div>
          <div className="stage-detail">
            <CompareNumbers sides={sides} day={tl.day} costPerJobDay={b.config.reward_weights.job_day} lastDay={lastDay} costLabel="Modeled operating cost" />
            {detail && detail.day !== c.first_difference?.day ? (
              <DifferencePanel detail={detail} labels={[SHORT[c.a], SHORT[c.b]]} colors={[POLICY_COLORS[c.a], POLICY_COLORS[c.b]]} title={`Decisions differ on day ${detail.day}`} />
            ) : null}
          </div>
        </section>
      )}

      <section className="bm-scope ld-foot">
        <details data-testid="more-results">
          <summary>More results: conditions, waiting-cost sensitivity, decision time, opening plus operations</summary>
          <MoreResults b={b} R={R} order={order} basis={basis} setBasis={setBasis} grid={grid.data} />
        </details>
        <details data-testid="data-methods">
          <summary>Data and methods</summary>
          <Methods b={b} R={R} c={c} dataset={dataset} />
        </details>
      </section>
    </div>
  );
}

/* ---------- dashboard charts ---------- */

const usd0 = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
const seriesOf = (order: PolicyName[]) => order.map((p) => ({ id: p, label: SHORT[p], color: POLICY_COLORS[p], shape: POLICY_SHAPE[p] }));

function TradeoffChart({ R, order, baseline, best }: { R: DatasetBlock; order: PolicyName[]; baseline: PolicyName; best: PolicyName }) {
  const pts = order.filter((p) => R.service[p].pooled_on_time_rate !== null).map((p) => {
    const t = R.summary[p].total_cost;
    return {
      id: p, label: SHORT[p] + (p === baseline ? " (baseline)" : ""), color: POLICY_COLORS[p], shape: POLICY_SHAPE[p],
      x: R.service[p].pooled_on_time_rate! * 100, y: t.mean, lo: t.lo ?? undefined, hi: t.hi ?? undefined,
      tip: <>
        <b>{SHORT[p]}{p === best ? ", lowest cost" : ""}</b>
        <div className="dc-tip-row">Mean cost<span className="tnum">{money(t.mean, 2)}</span></div>
        <div className="dc-tip-row">95% CI<span className="tnum">{money(t.lo ?? t.mean, 0)} to {money(t.hi ?? t.mean, 0)}</span></div>
        <div className="dc-tip-row">On time<span className="tnum">{pct(R.service[p].pooled_on_time_rate!, 1)}</span></div>
        <div className="dc-tip-row">Waiting job-days<span className="tnum">{num(R.summary[p].job_days.mean, 2)}</span></div>
      </>,
    };
  });
  if (pts.length < 2) return null;
  return (
    <ChartCard title="Cost against service" testId="chart-tradeoff"
      note="Mean modeled cost per scenario, with its 95% interval, against the share of due jobs made parts-ready on time.">
      <ScatterChart points={pts} fx={(v) => `${+v.toFixed(1)}%`} fy={usd0} xTitle="On-time parts-ready rate" yTitle="Mean cost per scenario" better="Lower and further right is better" xCap={100} />
    </ChartCard>
  );
}

function ScoreCharts({ b, R, order }: { b: BenchmarkSummary; R: DatasetBlock; order: PolicyName[] }) {
  const series = seriesOf(order);
  const sens = R.job_day_sensitivity;
  const jd = b.config.reward_weights.job_day;
  const leader = sens.find((r) => r.job_day_cost === jd)?.ranking[0];
  const conds = Object.entries(R.by_condition).sort((x, y) => (x[0] === "no disruption" ? -1 : y[0] === "no disruption" ? 1 : x[0].localeCompare(y[0])));
  const parts = [
    { k: "freight", label: "Freight" }, { k: "holding", label: "Holding stock" },
    { k: "waiting", label: "Prairie Ridge waiting" }, { k: "donor", label: "Cedar Hollow waiting" },
  ] as const;
  return (
    <div className="dc-grid" data-testid="bench-charts">
      <ChartCard title="Which policy wins as waiting gets more expensive" testId="chart-sensitivity"
        note={<>Mean cost per scenario at each price of a waiting job-day. The benchmark uses {money(jd)}{leader ? <>, where {SHORT[leader]} is lowest</> : null}.</>}>
        <LinesChart x={sens.map((r) => r.job_day_cost)} xTitle="Cost of one waiting job-day" fx={(v) => `$${v}`} fy={usd0} zero={false}
          tipTitle={(v) => `At $${v} per job-day`} cursor={jd} cursorLabel={`$${jd} used`}
          series={order.map((p) => ({ id: p, label: SHORT[p], color: POLICY_COLORS[p], values: sens.map((r) => r.mean_cost[p]) }))} />
      </ChartCard>
      <ChartCard title="Cost by disruption type" testId="chart-conditions"
        note="Mean cost per scenario among scenarios with that disruption. A scenario can have more than one, so the groups overlap.">
        <Legend items={series} />
        <DotRows series={series} fx={usd0} xTitle="Mean cost per scenario"
          rows={conds.map(([c, v]) => ({ label: c[0].toUpperCase() + c.slice(1), sub: `${v.scenarios} scenarios`, values: Object.fromEntries(order.map((p) => [p, v[p].total_cost])) }))} />
      </ChartCard>
      <ChartCard title="Where the cost comes from" testId="chart-components"
        note="Mean per scenario. The four parts add up to each policy's mean cost.">
        <Legend items={series} />
        <DotRows series={series} fx={usd0} xTitle="Mean cost per scenario" zero
          rows={parts.map(({ k, label }) => ({ label, values: Object.fromEntries(order.map((p) => [p, R.cost_parts_mean[p][k]])) }))} />
      </ChartCard>
    </div>
  );
}

/* ---------- scope 1: across held-out scenarios ---------- */

function Scorecard({ b, R, order, baseline, best, runnerUp, onReplay }: {
  b: BenchmarkSummary; R: DatasetBlock; order: PolicyName[]; baseline: PolicyName; best: PolicyName; runnerUp: PolicyName;
  onReplay: (seed: number, policy: PolicyName) => void;
}) {
  const n = R.scenario_count;
  const svc = R.service;
  const vsBase = best !== baseline ? pairVs(R, best, baseline) : null;
  const vsRunner = runnerUp !== baseline && best !== runnerUp ? pairVs(R, best, runnerUp) : null;
  const ex = best !== baseline ? R.pair_examples[`${best}|${baseline}`] : null;
  const rate = (p: PolicyName) => svc[p].pooled_on_time_rate;
  const rateText = (p: PolicyName) => rate(p) === null ? "no jobs due" : pct(rate(p)!, 1);
  return (
    <section className="bm-scope" aria-labelledby="scope-all" data-testid="scorecard">
      <header className="bm-scope-head"><h3 id="scope-all">Across {n} held-out scenarios</h3>
        <span className="small muted">{DATASET_LABEL[b.dataset]}, seeds {b.config.held_out_seeds[0]} to {b.config.held_out_seeds[1]}, never used in training or tuning</span></header>
      <div className="bm-top">
      <div className="bm-verdict" data-testid="recommendation">
        <span className="ld-rec-k">Lowest observed mean <Def id="operating_cost">modeled operating cost</Def></span>
        <h2 data-testid="bench-best">{SHORT[best]}: {money(R.summary[best].total_cost.mean, 2)} per 60-day scenario</h2>
        {vsBase ? (
          <p data-testid="verdict-baseline">
            Versus the baseline: {diffSentence(vsBase, SHORT[baseline]).text}. Cheaper in {vsBase.lower} of {vsBase.scenarios} scenarios.
          </p>
        ) : <p data-testid="verdict-baseline">The baseline, {SHORT[baseline]}, has the lowest observed mean itself.</p>}
        {vsRunner && <p data-testid="verdict-runner">Versus the runner-up: {diffSentence(vsRunner, SHORT[runnerUp]).text}.</p>}
        <p data-testid="verdict-service">
          Ranked on cost only. On-time rate: {SHORT[best]} {rateText(best)}{best !== baseline && <>, {SHORT[baseline]} {rateText(baseline)}</>}.
        </p>
        {ex && (
          <div className="row-actions">
            {ex.largest_win && <button className="btn" data-testid="example-win" onClick={() => onReplay(ex.largest_win!.seed, best)}>Replay a meaningful difference: seed {ex.largest_win.seed}, {money(Math.abs(ex.largest_win.gap), 2)} lower</button>}
            {ex.largest_loss && ex.largest_loss.gap > 0 && <button className="btn" data-testid="loss-case" onClick={() => onReplay(ex.largest_loss!.seed, best)}>Replay the costliest loss: seed {ex.largest_loss.seed}, {money(ex.largest_loss.gap, 2)} higher</button>}
          </div>
        )}
      </div>
      <TradeoffChart R={R} order={order} baseline={baseline} best={best} />
      </div>
      <ScoreCharts b={b} R={R} order={order} />
      <div className="bm-table-wrap">
        <table className="cmp bm-card" data-testid="bench-table">
          <thead>
            <tr><th scope="col">Per 60-day scenario</th>{order.map((p) => (
              <th key={p} scope="col" className={p === baseline ? "base" : p === best ? "rec" : ""}>
                <i className="sw" style={{ background: POLICY_COLORS[p] }} />{SHORT[p]}
                {p === baseline && <div className="badge">baseline</div>}{p === best && <div className="badge go">lowest cost</div>}
              </th>))}</tr>
          </thead>
          <tbody>
            <tr><th scope="row"><Def id="on_time_rate">On-time parts-ready rate</Def></th>
              {order.map((p) => <td key={p} data-testid={`ontime-${p}`}>{rate(p) === null ? "No jobs due" : pct(rate(p)!, 1)}</td>)}</tr>
            <tr><th scope="row"><Def id="waiting_job_days">Waiting job-days</Def></th>
              {order.map((p) => <td key={p} data-testid={`jobdays-${p}`}>{num(R.summary[p].job_days.mean, 2)}</td>)}</tr>
            <tr className="score-row"><th scope="row"><Def id="operating_cost">Mean modeled operating cost</Def></th>
              {order.map((p) => <td key={p} data-testid={`mean-${p}`}><b>{money(R.summary[p].total_cost.mean, 2)}</b></td>)}</tr>
            <tr><th scope="row"><Def id="paired_difference">Versus {SHORT[baseline]}, same seeds</Def></th>
              {order.map((p) => {
                if (p === baseline) return <td key={p} className="muted">baseline</td>;
                const d = pairVs(R, p, baseline)!;
                const s = diffSentence(d, SHORT[baseline]);
                return <td key={p} data-testid={`paired-${p}`} className={s.uncertain ? "uncertain" : ""}>
                  <span className={d.mean < 0 ? "pos" : "neg"}>{money(Math.abs(d.mean), 2)} {d.mean < 0 ? "lower" : "higher"}</span>
                  {s.uncertain && <span className="muted small"> (uncertain)</span>}</td>;
              })}</tr>
          </tbody>
        </table>
      </div>
      <details className="ld-more" data-testid="full-scorecard">
        <summary>Full scorecard: spread, overdue jobs, donor impact, and cost breakdown</summary>
        <div className="bm-table-wrap">
          <table className="cmp bm-card" data-testid="full-table">
            <thead>
              <tr><th scope="col">Per 60-day scenario</th>{order.map((p) => <th key={p} scope="col"><i className="sw" style={{ background: POLICY_COLORS[p] }} />{SHORT[p]}</th>)}</tr>
            </thead>
            <tbody>
              <tr><th scope="row">On-time jobs, pooled</th>
                {order.map((p) => <td key={p} data-testid={`ontime-jobs-${p}`}>{rate(p) === null ? "No jobs due" : `${num(svc[p].on_time_jobs)} of ${num(svc[p].jobs_due)} jobs`}</td>)}</tr>
              <tr><th scope="row">Waiting job-days, 90th percentile</th>
                {order.map((p) => <td key={p} data-testid={`jobdays-p90-${p}`}>{num(R.summary[p].job_days.p90, 1)}</td>)}</tr>
              <tr><th scope="row"><Def id="overdue_at_close">Scenarios ending with overdue jobs</Def></th>
                {order.map((p) => <td key={p} data-testid={`overdue-${p}`}>{svc[p].scenarios_ending_overdue} of {n}</td>)}</tr>
              <tr><th scope="row"><Def id="donor_job_days">Cedar Hollow waiting job-days</Def></th>
                {order.map((p) => <td key={p} data-testid={`donor-${p}`}>{num(R.summary[p].donor_shortage_job_days.mean, 3)}</td>)}</tr>
              <tr><th scope="row">Mean cost, 95% CI half-width</th>
                {order.map((p) => <td key={p} data-testid={`mean-ci-${p}`}>{money(R.summary[p].total_cost.ci95, 2)}</td>)}</tr>
              <tr><th scope="row">Paired difference, 95% CI</th>
                {order.map((p) => {
                  if (p === baseline) return <td key={p} className="muted">baseline</td>;
                  const d = pairVs(R, p, baseline)!;
                  return <td key={p} data-testid={`paired-ci-${p}`}>{ciText(d.lo, d.hi)}</td>;
                })}</tr>
              <tr><th scope="row"><Def id="wins_ties_losses">Lower, tie, higher vs {SHORT[baseline]}</Def></th>
                {order.map((p) => {
                  if (p === baseline) return <td key={p} className="muted">baseline</td>;
                  const d = pairVs(R, p, baseline)!;
                  return <td key={p} data-testid={`outcomes-${p}`}>{d.lower} / {d.tie} / {d.higher}</td>;
                })}</tr>
              <tr className="group"><td colSpan={order.length + 1}>Cost breakdown, mean per scenario</td></tr>
              {(["waiting", "freight", "holding", "donor"] as const).map((k) => (
                <tr key={k}><th scope="row">{{ waiting: `Prairie Ridge waiting job-days x ${money(b.config.reward_weights.job_day)}`, freight: "Total simulated freight x 1", holding: `Holding, kit-days x ${money(b.config.reward_weights.holding_per_kit_day, 2)}`, donor: `Cedar Hollow waiting job-days x ${money(b.config.reward_weights.donor_job_day)}` }[k]}</th>
                  {order.map((p) => <td key={p} data-testid={`part-${k}-${p}`}>{money(R.cost_parts_mean[p][k], 2)}</td>)}</tr>
              ))}
              <tr className="sum-row"><th scope="row">Sum, equals the mean cost</th>
                {order.map((p) => {
                  const sum = Object.values(R.cost_parts_mean[p]).reduce((x, y) => x + y, 0);
                  const ok = Math.abs(sum - R.summary[p].total_cost.mean) < 0.005;
                  return <td key={p} data-testid={`part-sum-${p}`} className={ok ? "" : "neg"}>{money(sum, 2)}{ok ? "" : " (does not reconcile)"}</td>;
                })}</tr>
            </tbody>
          </table>
        </div>
        <p className="small muted">Paired results compare the two policies seed by seed. {R.paired_differences[Object.keys(R.paired_differences)[0]]?.outcomes.tie_rule.replace(/^./, (x) => x.toUpperCase())}. Interval: {R.ci_method}.</p>
      </details>
    </section>
  );
}

/* ---------- scope 2: one scenario, every charge reconciled with the engine ---------- */

function Reconcile({ c }: { c: CompareResponse }) {
  const w = c.weights;
  const A = c.runs[c.a], B = c.runs[c.b];
  const la = SHORT[c.a], lb = SHORT[c.b];
  const parts = (r: CompareRun) => r.cost_parts ?? { waiting: 0, freight: 0, holding: 0, donor: 0 };
  const rows: { key: string; label: React.ReactNode; f: (r: CompareRun) => number; fmt: (v: number) => string; sub?: (r: CompareRun) => string; nouns?: [string, string] }[] = [
    { key: "waiting", label: <>Prairie Ridge waiting: job-days x {money(w.job_day)}</>, f: (r) => parts(r).waiting, fmt: (v) => money(v, 2), sub: (r) => `${r.job_days} job-days` },
    { key: "freight", label: <>Total simulated freight x {w.freight}</>, f: (r) => parts(r).freight, fmt: (v) => money(v, 2), sub: (r) => `Prairie Ridge orders ${money(r.focus_freight ?? 0)}, rest of network ${money(r.freight - (r.focus_freight ?? 0))}` },
    { key: "holding", label: <>Holding: kit-days x {money(w.holding_per_kit_day, 2)}</>, f: (r) => parts(r).holding, fmt: (v) => money(v, 2), sub: (r) => `${num(r.kit_days ?? 0)} kit-days` },
    { key: "donor", label: <>Cedar Hollow waiting: job-days x {money(w.donor_job_day)}</>, f: (r) => parts(r).donor, fmt: (v) => money(v, 2), sub: (r) => `${r.donor_shortage_job_days} job-days` },
  ];
  const total = (r: CompareRun) => rows.reduce((s, x) => s + x.f(r), 0);
  const delta = Math.round((B.total_cost - A.total_cost) * 100) / 100;
  const pieces = rows.map((x) => ({ x, d: Math.round((x.f(B) - x.f(A)) * 100) / 100 })).filter((p) => Math.abs(p.d) >= 0.005);
  const svcText = (r: CompareRun) => !r.jobs_due ? "No jobs due" : `${pct((r.on_time_jobs ?? 0) / r.jobs_due, 1)} (${r.on_time_jobs} of ${r.jobs_due})`;
  const vs = (x: number, y: number, f: (v: number) => string) => versus(x, y, f).text;
  return (
    <>
      <table className="cmp compare-table bm-reconcile" data-testid="reconcile">
        <thead><tr><th>Full run, day 0 through day {c.horizon_days - 1}</th><th><i className="sw" style={{ background: POLICY_COLORS[c.a] }} />{la}</th><th><i className="sw" style={{ background: POLICY_COLORS[c.b] }} />{lb}</th><th>{lb} vs {la}</th></tr></thead>
        <tbody>
          <tr><td>Prairie Ridge jobs requested</td><td>{A.jobs ?? 0}</td><td>{B.jobs ?? 0}</td><td className="muted">same demand</td></tr>
          <tr><td><Def id="on_time_rate">On-time parts-ready</Def></td><td data-testid="rec-ontime-a">{svcText(A)}</td><td data-testid="rec-ontime-b">{svcText(B)}</td><td /></tr>
          {rows.map((x) => (
            <tr key={x.key} data-testid={`rec-${x.key}`}>
              <td>{x.label}</td>
              <td>{x.fmt(x.f(A))}{x.sub && <div className="muted small">{x.sub(A)}</div>}</td>
              <td>{x.fmt(x.f(B))}{x.sub && <div className="muted small">{x.sub(B)}</div>}</td>
              <td>{vs(x.f(A), x.f(B), (v) => money(v, 2))}</td>
            </tr>
          ))}
          <tr className="score-row" data-testid="rec-total">
            <td><Def id="operating_cost">Modeled operating cost</Def></td>
            <td><b>{money(A.total_cost, 2)}</b>{Math.abs(total(A) - A.total_cost) > 0.01 && <div className="neg small">components sum to {money(total(A), 2)}</div>}</td>
            <td><b>{money(B.total_cost, 2)}</b>{Math.abs(total(B) - B.total_cost) > 0.01 && <div className="neg small">components sum to {money(total(B), 2)}</div>}</td>
            <td><b>{vs(A.total_cost, B.total_cost, (v) => money(v, 2))}</b></td>
          </tr>
        </tbody>
      </table>
      <p className="small" data-testid="reconcile-text">
        {Math.abs(delta) < 0.005 ? `${lb} and ${la} cost the same in this scenario.`
          : `${lb} costs ${money(Math.abs(delta), 2)} ${delta < 0 ? "less" : "more"} than ${la}: ${pieces.map((p) => `${money(Math.abs(p.d), 2)} ${p.d < 0 ? "less" : "more"} ${({ waiting: "Prairie Ridge waiting", freight: "freight", holding: "holding", donor: "Cedar Hollow waiting" } as Record<string, string>)[p.x.key]}`).reduce((acc, t, i, arr) => (i === 0 ? t : i === arr.length - 1 ? `${acc} and ${t}` : `${acc}, ${t}`), "")}.`}
        {!A.jobs && !B.jobs ? " No Prairie Ridge jobs are requested in this scenario, so zero waiting job-days says nothing about service here; the difference is ordering and holding only." : ""}
      </p>
    </>
  );
}

/* ---------- secondary results and methods ---------- */

function MoreResults({ b, R, order, basis, setBasis, grid }: {
  b: BenchmarkSummary; R: DatasetBlock; order: PolicyName[]; basis: "ops" | "opening"; setBasis: (v: "ops" | "opening") => void; grid: OpeningGrid | null;
}) {
  const L = b.lifecycle;
  const spend = grid ? { abc: grid.entries[grid.default_key]?.plans.abc.spend, cpsat: grid.entries[grid.default_key]?.plans.cpsat.spend } : null;
  return (
    <div className="ld-methods small">
      <section className="block">
        <header><h4>Normal and disrupted scenarios, mean modeled operating cost</h4></header>
        <table className="cmp" data-testid="condition-table">
          <thead><tr><th>Scenarios</th><th>n</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}</tr></thead>
          <tbody>
            {Object.entries(R.normal_vs_disrupted).map(([name, v]) => (
              <tr key={name}><td>{name}</td><td>{v.scenarios}</td>{order.map((p) => <td key={p}>{v[p] === null ? "" : money(v[p] as number)}</td>)}</tr>
            ))}
            <tr className="group"><td colSpan={order.length + 2}>By condition (a scenario can have several)</td></tr>
            {Object.entries(R.by_condition).map(([cond, v]) => (
              <tr key={cond}><td>{cond}</td><td>{v.scenarios}</td>{order.map((p) => <td key={p}>{money(v[p].total_cost)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="block">
        <header><h4>If a waiting job-day cost something else</h4></header>
        <table className="cmp" data-testid="sensitivity-table">
          <thead><tr><th>$ per job-day</th>{order.map((p) => <th key={p}>{SHORT[p]}</th>)}<th>Lowest mean</th></tr></thead>
          <tbody>
            {R.job_day_sensitivity.map((row) => (
              <tr key={row.job_day_cost} className={row.job_day_cost === b.config.reward_weights.job_day ? "selected" : ""}>
                <td>{money(row.job_day_cost)}</td>{order.map((p) => <td key={p}>{money(row.mean_cost[p])}</td>)}<td>{SHORT[row.ranking[0]]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted">Same runs, re-priced. Policies were tuned and trained at {money(b.config.reward_weights.job_day)}, the highlighted row.</p>
      </section>
      <section className="block">
        <header><h4>Decision time</h4></header>
        <table className="cmp" data-testid="latency-table">
          <thead><tr><th>Policy</th><th>Mean ms per day</th><th>p95 ms</th></tr></thead>
          <tbody>{order.map((p) => <tr key={p}><td>{SHORT[p]}</td><td>{num(R.decision_latency[p].mean_ms, 3)}</td><td>{num(R.decision_latency[p].p95_ms, 3)}</td></tr>)}</tbody>
        </table>
        <p className="muted">{b.config.setup}.</p>
      </section>
      {L && (
        <section className="block" data-testid="lifecycle">
          <header>
            <h4>Opening plan times operating policy, {L.scenario_count} {DATASET_LABEL[L.dataset]} scenarios</h4>
            <div className="seg" role="group" aria-label="Cost basis">
              <button aria-pressed={basis === "ops"} onClick={() => setBasis("ops")} data-testid="basis-ops">Operations only</button>
              <button aria-pressed={basis === "opening"} onClick={() => setBasis("opening")} data-testid="basis-opening">Opening plus operations</button>
            </div>
          </header>
          <p data-testid="basis-formula">
            {basis === "ops"
              ? "Modeled operating cost = waiting + freight + holding + Cedar Hollow waiting over 60 days. Opening inventory spend is not included."
              : spend ? `Opening plus operations = one-time opening inventory spend (ABC ${money(spend.abc)}, CP-SAT ${money(spend.cpsat)}, network-wide, all parts) + mean modeled operating cost over 60 days.` : "Loading opening spend"}
          </p>
          <table className="cmp lifecycle-matrix" data-testid="lifecycle-matrix">
            <thead><tr><th>Operating policy</th>{Object.keys(L.start_kits).map((plan) => <th key={plan}>{plan === "abc" ? "ABC rule" : "CP-SAT"} start<div className="muted small">{L.start_kits[plan]} kits at Prairie Ridge</div></th>)}</tr></thead>
            <tbody>
              {ORDER.map((p) => (
                <tr key={p}><td>{SHORT[p]}</td>
                  {Object.keys(L.start_kits).map((plan) => {
                    const st = L.summary[`${plan}|${p}`];
                    const add = basis === "opening" && spend ? (spend as Record<string, number>)[plan] ?? 0 : 0;
                    return <td key={plan}>{money(st.total_cost.mean + add)}<div className="muted small">{num(st.job_days.mean, 1)} job-days</div></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">Only the mounting kit at Prairie Ridge carries over into operations: kits that CP-SAT pools at Trinity DC are not added, because the simulated DC already holds ample stock.</p>
        </section>
      )}
    </div>
  );
}

function Methods({ b, R, c, dataset }: { b: BenchmarkSummary; R: DatasetBlock; c: CompareResponse | null; dataset: DatasetName }) {
  return (
    <div className="ld-methods small">
      <dl className="kv wide">
        <div><dt>Benchmark</dt><dd>{b.benchmark_id}, created {b.created_at}</dd></div>
        <div><dt>Q-table</dt><dd className="hash">{b.q_table_hash}</dd></div>
        <div><dt>Held-out seeds</dt><dd>{b.config.held_out_seeds[0]} to {b.config.held_out_seeds[1]} ({R.scenario_count} scenarios)</dd></div>
        <div><dt>Training seeds</dt><dd>{b.config.training_seeds[0]} to {b.config.training_seeds[1]}, synthetic only</dd></div>
        <div><dt>Rolling horizon</dt><dd>{b.config.rolling_horizon.lookahead_days}-day lookahead, chosen on seeds {b.config.rolling_horizon.tuning_seeds[0]} to {b.config.rolling_horizon.tuning_seeds[1]}</dd></div>
        <div><dt>Interval</dt><dd>{R.ci_method}</dd></div>
        <div><dt>Cost weights</dt><dd>{money(b.config.reward_weights.job_day)} per Prairie Ridge waiting job-day, freight x {b.config.reward_weights.freight}, {money(b.config.reward_weights.holding_per_kit_day, 2)} per kit-day, {money(b.config.reward_weights.donor_job_day)} per Cedar Hollow waiting job-day</dd></div>
        {c && <div><dt>Selected replay</dt><dd>seed {c.seed}{c.spec.series ? `, demand series ${c.spec.series}, months ${monthLabel(c.spec.start_month ?? 0)} and ${monthLabel((c.spec.start_month ?? 0) + 1)}` : ""}, {c.benchmark_id}</dd></div>}
      </dl>
      <p><b>What is synthetic.</b> Every facility, part, route, lead time, repair job, disruption, and cost weight is fictional. {dataset === "external"
        ? "On the External Benchmark only the demand shape comes from data: two consecutive months of one public car parts sales series set the daily Prairie Ridge job rate. Sales are a stand-in for repair demand, not repair records."
        : "On the Interview Scenario demand is synthetic too."} This is an independent portfolio project and makes no claim about any company's systems, data, or policies.</p>
      <dl className="ld-defs">
        {["on_time_rate", "waiting_job_days", "overdue_at_close", "operating_cost", "paired_difference", "wins_ties_losses", "donor_job_days"].map((k) => (
          <div key={k}><dt>{KPI[k].label}</dt><dd>{KPI[k].definition}</dd></div>
        ))}
      </dl>
      {b.provenance && (
        <section className="block" data-testid="provenance">
          <header><h4>External data provenance</h4></header>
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
          <div className="note warn">{b.provenance.caveat}</div>
          <p className="muted">{b.provenance.source.attribution}</p>
        </section>
      )}
      {dataset === "synthetic" && b.historical_v1 && R.summary.q_learning && <Leakage b={b} />}
      {b.historical_v1 && (
        <p className="muted" data-testid="historical-v1">Earlier benchmark, kept for reference: {b.historical_v1.benchmark_id}, Q-table {b.historical_v1.q_table_hash}, {b.historical_v1.scenario_count} scenarios. {b.historical_v1.note}</p>
      )}
      <section className="block">
        <header><h4>Q-learning training</h4></header>
        <LineChart x={b.q_policy.learning_curve.map((x) => x.episode)} height={120} yLabel="Mean episode reward"
          series={[{ label: "reward", color: POLICY_COLORS.q_learning, values: b.q_policy.learning_curve.map((x) => x.mean_reward) }]} />
        <p className="muted">{b.q_policy.algorithm}. {b.q_policy.states_visited} states visited.</p>
      </section>
      <ul className="muted" style={{ paddingLeft: 18, margin: 0 }}>{b.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  );
}

/** Why Q-learning's number got worse: the first version read a value a planner never sees. */
function Leakage({ b }: { b: BenchmarkSummary }) {
  const v1 = b.historical_v1!;
  const before = v1.mean_total_cost.q_learning;
  const after = b.result.summary.q_learning.total_cost.mean;
  const rank = b.result.ranking_by_mean_cost.indexOf("q_learning") + 1;
  return (
    <section className="block" data-testid="leakage">
      <header><h4>Why Q-learning got worse after the fix</h4></header>
      <p>
        The first benchmark ({v1.benchmark_id}) scored Q-learning at <b>{money(before, 2)}</b>, the best of three. Its state included the demand regime
        read straight from the scenario generator, a label a planner never sees on the day. That is leakage: the policy was told whether a spike was coming.
      </p>
      <p>
        Retrained with the regime estimated from bookings seen in the last 7 days, it averages <b>{money(after, 2)}</b> and ranks {rank} of{" "}
        {b.result.ranking_by_mean_cost.length}. The earlier number is kept for reference, not as a result.
      </p>
    </section>
  );
}
