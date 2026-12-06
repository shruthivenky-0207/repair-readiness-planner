import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { Envelope, InterviewRequest, InterviewResult, Network, OptionResult } from "../api/types";
import { money, pct, shortName } from "../lib/format";
import type { CameraPreset, SceneModel, SceneShipment } from "../scene/NetworkScene";
import { Stage, useTimeline } from "../scene/Stage";
import { STATE_COLORS } from "../scene/geometry";
import ExplainPanel from "../components/ExplainPanel";
import { EventLog, MARKER_LEGEND, Timeline } from "../components/Timeline";
import { CompareNumbers, CompareStage, DifferencePanel, detailAt, differenceDays, type CompareSide } from "../components/CompareStage";

type OptionId = OptionResult["id"];
export const DEFAULT_INPUTS: InterviewRequest = { delay_days: 5, donor_extra_job: false, demand_extra_jobs: 0, job_day_cost: 15 };
const OPTION_NAME: Record<OptionId, string> = { wait: "Wait", transfer: "Transfer", expedite: "Expedite" };
export const OPTION_COLOR: Record<OptionId, string> = { wait: "#8c9aa5", transfer: STATE_COLORS.transfer, expedite: STATE_COLORS.expedite };
const WINDOW = 7;

export function buildInterviewScene(net: Network, res: InterviewResult, opt: OptionResult, day: number): SceneModel {
  const frame = opt.frames[Math.min(day, opt.frames.length - 1)];
  const ships = new Map<string, SceneShipment>();
  for (const f of opt.frames)
    for (const s of f.shipments)
      ships.set(s.id, { id: s.id, source: s.source, destination: s.destination, dispatch: s.dispatch_day, eta: s.eta_day,
        qty: s.qty, part: s.part, delayed: s.delayed, mode: s.mode });
  const stock: SceneModel["stock"] = {};
  const labels: SceneModel["labels"] = {};
  const backlog: SceneModel["backlog"] = {};
  for (const loc of net.locations) {
    const fl = frame.locations[loc.id];
    const qty = (p: string) => (fl?.parts[p] ? fl.parts[p].on_hand + fl.parts[p].reserved : 0);
    const act = qty("ACT-DR"), kit = qty(res.snapshot.focus_part);
    if (loc.kind === "service_center" && (act || kit || loc.id === res.snapshot.focus_location)) {
      stock[loc.id] = [
        { part: "ACT-DR", qty: act, color: STATE_COLORS.actuator, size: 0.24 },
        { part: "KIT-DR", qty: kit, color: STATE_COLORS.kit, size: 0.17 },
      ];
    }
    if (loc.id === res.snapshot.focus_location && fl) labels[loc.id] = `${fl.ready + fl.completed} of ${res.snapshot.focus_jobs} jobs parts-ready, ${kit} kit${kit === 1 ? "" : "s"}`;
    else if (loc.kind === "service_center") labels[loc.id] = act || kit ? `${act} actuators, ${kit} kits` : "";
    else labels[loc.id] = kit ? `${kit} kits` : "";
    if (fl && loc.kind === "service_center") backlog[loc.id] = { waiting: fl.open, ready: fl.ready };
  }
  const inMotion = [...ships.values()].filter((s) => s.dispatch <= day && day < s.eta);
  const routeOf = (s: SceneShipment) => net.routes.find((r) => r.source === s.source && r.destination === s.destination && r.mode === s.mode)?.id;
  return {
    locations: net.locations,
    routes: net.routes,
    stock,
    backlog,
    labels,
    shipments: [...ships.values()],
    disruptedRoutes: inMotion.filter((s) => s.delayed).map(routeOf).filter((x): x is string => !!x),
    activeRoutes: inMotion.filter((s) => !s.delayed).map(routeOf).filter((x): x is string => !!x),
    focus: res.snapshot.focus_location,
    donor: res.snapshot.donor_location,
  };
}

export default function DisruptionLab({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const res = useLatest<Envelope<InterviewResult>>();
  const [inputs, setInputs] = useState<InterviewRequest>(DEFAULT_INPUTS);
  const [optionId, setOptionId] = useState<OptionId>("transfer");
  const [mode, setMode] = useState<"single" | "compare">("single");
  const [pair, setPair] = useState<[OptionId, OptionId]>(["transfer", "expedite"]);
  const [diffDay, setDiffDay] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const result = res.data?.result ?? null;
  const horizon = result ? result.inputs.horizon_days - 1 : 9;
  const tl = useTimeline(horizon, reducedMotion);
  const bump = () => setNonce((n) => n + 1);

  const submit = useCallback(
    (next: InterviewRequest) => {
      setInputs(next);
      res.run(JSON.stringify(next), (signal) => api.post<Envelope<InterviewResult>>("/api/scenarios/interview/run", next, signal));
    },
    [res],
  );

  const resetFixture = useCallback(() => {
    setOptionId("transfer");
    setDiffDay(null);
    tl.jump(0);
    setPreset("network");
    bump();
    submit(DEFAULT_INPUTS);
  }, [submit, tl]);

  // the first screen opens on the interview fixture, no click needed
  useEffect(() => {
    submit(DEFAULT_INPUTS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleDonor = useCallback(() => {
    if (!result) return;
    setPreset("donor");
    bump();
    submit({ ...inputs, donor_extra_job: !inputs.donor_extra_job });
  }, [inputs, result, submit]);

  const optA = result?.options.find((o) => o.id === pair[0]) ?? null;
  const optB = result?.options.find((o) => o.id === pair[1]) ?? null;
  const diffs = useMemo(() => (optA && optB ? differenceDays(optA.decisions, optB.decisions) : []), [optA, optB]);
  const readinessSplit = useMemo(() => {
    if (!optA || !optB) return null;
    const i = optA.series.findIndex((p, k) => p.parts_ready !== optB.series[k]?.parts_ready);
    return i >= 0 ? optA.series[i].day : null;
  }, [optA, optB]);

  const jumpFirstDifference = useCallback(() => {
    if (!diffs.length) return;
    setMode("compare");
    setDiffDay(diffs[0]);
    tl.jump(diffs[0]);
  }, [diffs, tl]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "l" || e.key === "L") resetFixture();
      else if (!result) return;
      else if (e.key === "1") setOptionId("wait");
      else if (e.key === "2") setOptionId("transfer");
      else if (e.key === "3") setOptionId("expedite");
      else if (e.key === "d" || e.key === "D") toggleDonor();
      else if (e.key === "c" || e.key === "C") setMode((m) => (m === "single" ? "compare" : "single"));
      else if (e.key === "j" || e.key === "J") jumpFirstDifference();
      else if (e.key === " ") { e.preventDefault(); tl.toggle(); }
      else if (e.key === "ArrowRight") tl.step(1);
      else if (e.key === "ArrowLeft") tl.step(-1);
      else if (e.key === "r" || e.key === "R") { setPreset("network"); bump(); }
      else return;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resetFixture, toggleDonor, jumpFirstDifference, result, tl]);

  const opt = result?.options.find((o) => o.id === optionId) ?? null;
  const model = useMemo(() => (result && opt ? buildInterviewScene(net, result, opt, tl.day) : null), [net, result, opt, tl.day]);
  const frame = opt ? opt.frames[Math.min(tl.day, opt.frames.length - 1)] : null;
  const locName = (id: string) => shortName(net.locations.find((l) => l.id === id)?.name ?? id);

  const sides: [CompareSide, CompareSide] | null = useMemo(() => {
    if (!result || !optA || !optB) return null;
    const side = (o: OptionResult): CompareSide => ({
      key: o.id, label: OPTION_NAME[o.id], color: OPTION_COLOR[o.id],
      model: buildInterviewScene(net, result, o, tl.day), series: o.series, modeledCost: o.score, costNote: o.score_arithmetic,
    });
    return [side(optA), side(optB)];
  }, [result, optA, optB, net, tl.day]);

  const detail = result && optA && optB && diffDay !== null
    ? detailAt(optA.decisions, optB.decisions, optA.series, optB.series, diffDay, WINDOW) : null;

  const facilityCard = selected && frame ? (
    <div className="facility-card" data-testid="facility-card">
      <header>
        <h3>{net.locations.find((l) => l.id === selected)?.name}</h3>
        <button className="btn ghost" onClick={() => setSelected(null)} aria-label="Close facility detail">Close</button>
      </header>
      <p className="muted small">Day {tl.day} of the {OPTION_NAME[optionId].toLowerCase()} replay, {res.data?.run.run_id}</p>
      <table>
        <thead><tr><td>Part</td><td>Free</td><td>Reserved</td><td>Inbound</td></tr></thead>
        <tbody>
          {Object.entries(frame.locations[selected]?.parts ?? {}).map(([p, v]) => (
            <tr key={p}><td>{p}</td><td>{v.on_hand}</td><td>{v.reserved}</td><td>{v.inbound}</td></tr>
          ))}
        </tbody>
      </table>
      {frame.locations[selected] && (
        <p className="small">
          Open jobs {frame.locations[selected].open}, waiting past request {frame.locations[selected].waiting}, parts-ready {frame.locations[selected].ready}, completed {frame.locations[selected].completed}
        </p>
      )}
    </div>
  ) : null;

  const legend = (
    <div className="legend">
      <span><i style={{ background: STATE_COLORS.actuator }} />Actuator</span>
      <span><i style={{ background: STATE_COLORS.kit }} />Mounting kit</span>
      <span><i style={{ background: STATE_COLORS.short }} />Job waiting</span>
      <span><i style={{ background: STATE_COLORS.go }} />Job parts-ready</span>
      <span><i style={{ background: STATE_COLORS.delay }} />Late shipment</span>
      <span><i style={{ background: STATE_COLORS.transfer }} />Transfer</span>
      <span><i style={{ background: STATE_COLORS.expedite }} />Expedite</span>
    </div>
  );

  const lanes = mode === "compare" && optA && optB
    ? [{ label: OPTION_NAME[optA.id], markers: optA.markers }, { label: OPTION_NAME[optB.id], markers: optB.markers }]
    : opt ? [{ label: "Prairie Ridge", markers: opt.markers }] : [];

  return (
    <div className="lab">
      {result ? <StatusStrip result={result} locName={locName} stale={res.loading} /> : <div className="lab-status placeholder" />}
      <div className="lab-controls" role="group" aria-label="Scenario inputs">
        <label>
          Kit shipment delay
          <select value={inputs.delay_days} disabled={!result} data-testid="delay-select"
            onChange={(e) => submit({ ...inputs, delay_days: Number(e.target.value) })}>
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </label>
        <label>
          Walk-in jobs
          <select value={inputs.demand_extra_jobs ?? 0} disabled={!result} data-testid="spike-select"
            onChange={(e) => submit({ ...inputs, demand_extra_jobs: Number(e.target.value) })}>
            {[0, 1, 2, 3].map((d) => <option key={d} value={d}>+{d}</option>)}
          </select>
        </label>
        <label>
          Cost of one waiting job-day
          <select value={inputs.job_day_cost ?? 15} disabled={!result} data-testid="jobday-select"
            onChange={(e) => submit({ ...inputs, job_day_cost: Number(e.target.value) })}>
            {[5, 10, 15, 20, 30].map((d) => <option key={d} value={d}>${d}</option>)}
          </select>
        </label>
        <button className="btn warn" aria-pressed={inputs.donor_extra_job} disabled={!result} onClick={toggleDonor} data-testid="add-donor-repair">
          {inputs.donor_extra_job ? "Remove donor repair" : "Add donor repair"}<kbd>D</kbd>
        </button>
        <button className="btn" onClick={resetFixture} data-testid="load-interview" title="Reset to the original interview fixture (L)">
          Reset to original fixture<kbd>L</kbd>
        </button>
        <span className="runline" data-testid="run-line" data-loading={String(res.loading)} style={{ opacity: res.loading ? 0.5 : 1 }}>
          {res.data ? <>{res.data.run.run_id}, inputs {res.data.run.input_hash}, engine {res.data.run.engine_version}</> : "Loading the interview fixture"}
        </span>
      </div>
      {res.loading && <div className="loading-bar" aria-label="Loading" />}
      <div className="lab-body">
        <section className="lab-stage" aria-label="Network replay">
          <div className="stage-bar">
            <div className="seg" role="group" aria-label="View mode">
              <button aria-pressed={mode === "single"} onClick={() => setMode("single")} data-testid="mode-single">One option</button>
              <button aria-pressed={mode === "compare"} onClick={() => setMode("compare")} data-testid="mode-compare">Side by side<kbd>C</kbd></button>
            </div>
            {mode === "single" && result && (
              <div className="seg" role="group" aria-label="Replay option">
                {result.options.map((o, i) => (
                  <button key={o.id} aria-pressed={optionId === o.id} onClick={() => setOptionId(o.id)} data-testid={`option-${o.id}`}>
                    <i className="sw" style={{ background: OPTION_COLOR[o.id] }} />{OPTION_NAME[o.id]}<kbd>{i + 1}</kbd>
                  </button>
                ))}
              </div>
            )}
            {mode === "compare" && result && (
              <>
                {[0, 1].map((side) => (
                  <label key={side} className="small">
                    {side === 0 ? "Left" : "Right"}
                    <select value={pair[side]} data-testid={`pair-${side === 0 ? "a" : "b"}`}
                      onChange={(e) => { const p = [...pair] as [OptionId, OptionId]; p[side] = e.target.value as OptionId; setPair(p); setDiffDay(null); }}>
                      {result.options.map((o) => <option key={o.id} value={o.id}>{OPTION_NAME[o.id]}</option>)}
                    </select>
                  </label>
                ))}
                <button className="btn primary" onClick={jumpFirstDifference} disabled={!diffs.length} data-testid="jump-difference">
                  Jump to first decision difference<kbd>J</kbd>
                </button>
                {readinessSplit !== null && (
                  <button className="btn" onClick={() => tl.jump(readinessSplit)} data-testid="jump-readiness">
                    First day readiness differs: day {readinessSplit}
                  </button>
                )}
              </>
            )}
          </div>
          {mode === "single" || !sides ? (
            <Stage model={model} t={tl.t} selected={selected} onSelect={setSelected} reducedMotion={reducedMotion}
              preset={preset} setPreset={setPreset} presetNonce={nonce} bumpNonce={bump}
              facilityCard={facilityCard} legend={legend} runId={res.data?.run.run_id}>
              <div className="empty">{res.error ? "" : "Loading the interview fixture"}</div>
            </Stage>
          ) : (
            <CompareStage sides={sides} tl={tl} reducedMotion={reducedMotion} preset={preset} setPreset={setPreset}
              nonce={nonce} bumpNonce={bump} presets={["network", "focus", "donor", "dc"]} runId={res.data?.run.run_id} />
          )}
          {result && (
            <Timeline tl={tl} horizon={horizon} lanes={lanes}
              differences={mode === "compare" ? diffs : undefined}
              onDifference={(d) => { setDiffDay(d); tl.jump(d); }} />
          )}
          {result && <div className="tl-foot">{MARKER_LEGEND}</div>}
          <div className="stage-detail">
            {mode === "compare" && sides && result && (
              <>
                <CompareNumbers sides={sides} day={tl.day} costPerJobDay={result.inputs.job_day_cost} />
                {detail ? (
                  <DifferencePanel detail={detail} labels={[sides[0].label, sides[1].label]} colors={[sides[0].color, sides[1].color]}
                    title={`${sides[0].label} and ${sides[1].label} first differ on day ${detail.day}`} />
                ) : (
                  <p className="small muted hint">Press Jump to first decision difference to see what each option knew, chose, and caused.</p>
                )}
              </>
            )}
            {mode === "single" && opt && <EventLog events={opt.events} t={tl.t} locName={locName} />}
          </div>
        </section>
        <aside className="dock" aria-label="Decision panel">
          {res.error && (
            <div className="error-box" role="alert">
              <span>{res.error}</span>
              <button className="btn" onClick={res.retry}>Retry</button>
            </div>
          )}
          {result && res.data && (
            <LabDock env={res.data} result={result} optionId={mode === "single" ? optionId : null} setOptionId={setOptionId}
              day={tl.day} locName={locName} onDonor={toggleDonor} />
          )}
        </aside>
      </div>
    </div>
  );
}

function StatusStrip({ result, locName, stale }: { result: InterviewResult; locName: (id: string) => string; stale: boolean }) {
  const s = result.snapshot;
  const d = s.delayed_shipment;
  const wait = result.options.find((o) => o.id === "wait")!;
  const t = result.options.find((o) => o.id === "transfer")!;
  const e = result.options.find((o) => o.id === "expedite")!;
  const missing = s.focus_jobs - s.jobs_parts_ready_day0;
  const change = result.donor_capacity_change;
  return (
    <div className="lab-status" style={{ opacity: stale ? 0.6 : 1 }} aria-label="Situation on day 0">
      <div className="status-cell late" data-testid="status-late">
        <span className="k">Late route</span>
        <b>Trinity DC to {locName(s.focus_location)}</b>
        <span>{d.id}, {d.qty} mounting kits: due day {d.original_eta_day}, now day {d.eta_day}{d.delay_days ? ` (${d.delay_days} days late)` : ""}</span>
      </div>
      <div className="status-cell short" data-testid="status-missing">
        <span className="k">Jobs missing parts</span>
        <b>{missing} of {s.focus_jobs} jobs</b>
        <span>{s.actuators_on_hand} actuators and {s.kits_on_hand} kit on the shelf, so {s.jobs_parts_ready_day0} job is parts-ready</span>
      </div>
      <div className="status-cell act" data-testid="status-options">
        <span className="k">Planner can</span>
        <b>Wait, transfer {t.action.qty}, or expedite {e.action.qty}</b>
        <span>
          <span className="donor-pill-inline" data-testid="donor-pill">
            {locName(result.donor_capacity.donor)} can transfer {change && <s>{change.before_qty}</s>} <b className={change ? "changed" : ""}>{result.donor_capacity.feasible_qty}</b> kits
          </span>
          . Waiting costs {wait.metrics.job_days_waiting} job-days.
        </span>
      </div>
    </div>
  );
}

function LabDock({ env, result, optionId, setOptionId, day, locName, onDonor }: {
  env: Envelope<InterviewResult>;
  result: InterviewResult;
  optionId: OptionId | null;
  setOptionId: (o: OptionId) => void;
  day: number;
  locName: (id: string) => string;
  onDonor: () => void;
}) {
  const cap = result.donor_capacity;
  const change = result.donor_capacity_change;
  const rec = result.ranking.recommended as OptionId;
  const shown = result.options.find((o) => o.id === (optionId ?? rec))!;
  const focusJobs = shown.jobs.filter((j) => j.location === result.snapshot.focus_location);
  const readyNow = focusJobs.filter((j) => j.ready_day !== null && j.ready_day <= day).length;
  const pw = result.ranking.pairwise;
  const cost = result.inputs.job_day_cost;
  const sourceName = (o: OptionResult) => (o.action.source ? locName(o.action.source) : "none");
  return (
    <>
      <section className="block decision" aria-label="Recovery options">
        <header>
          <h3>Wait, transfer, or expedite</h3>
          <span className="small muted">At {money(cost)} per waiting job-day</span>
        </header>
        <table className="cmp options" data-testid="options-table">
          <thead>
            <tr>
              <th />
              {result.options.map((o) => (
                <th key={o.id} className={`${o.id === rec ? "rec" : ""}${optionId === o.id ? " shown" : ""}`}>
                  <button className="col-btn" onClick={() => setOptionId(o.id)} aria-pressed={optionId === o.id}>
                    <i className="sw" style={{ background: OPTION_COLOR[o.id] }} />{OPTION_NAME[o.id]}
                  </button>
                  {o.id === rec && <div className="badge go">recommended</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr><td>Kits sent</td>{result.options.map((o) => <td key={o.id} data-testid={`qty-${o.id}`}>{o.action.qty}</td>)}</tr>
            <tr><td>From</td>{result.options.map((o) => <td key={o.id}>{o.id === "wait" ? "" : sourceName(o)}</td>)}</tr>
            <tr><td>Arrive</td>{result.options.map((o) => <td key={o.id} data-testid={`eta-${o.id}`}>day {o.action.eta_day ?? result.snapshot.delayed_shipment.eta_day}</td>)}</tr>
            <tr><td>Added freight</td>{result.options.map((o) => <td key={o.id} data-testid={`freight-${o.id}`}>{money(o.incremental_freight_vs_wait)}</td>)}</tr>
            <tr><td>Jobs ready sooner</td>{result.options.map((o) => <td key={o.id} data-testid={`earlier-${o.id}`}><b>{o.jobs_ready_earlier_count}</b></td>)}</tr>
            <tr><td>Waiting job-days</td>{result.options.map((o) => <td key={o.id} data-testid={`jobdays-${o.id}`}>{o.metrics.job_days_waiting}</td>)}</tr>
            <tr><td>Job-days avoided</td>{result.options.map((o) => <td key={o.id} data-testid={`avoided-${o.id}`}>{o.job_days_avoided}</td>)}</tr>
            <tr><td>Donor kits left</td>{result.options.map((o) => <td key={o.id}>{o.donor_kits_after_day0}</td>)}</tr>
            <tr><td>Donor jobs short (days)</td>{result.options.map((o) => <td key={o.id}>{o.metrics.donor_shortage_job_days}</td>)}</tr>
            <tr className="score-row">
              <td>Score<div className="muted arith">freight + {cost} × job-days</div></td>
              {result.options.map((o) => (
                <td key={o.id} data-testid={`score-${o.id}`}><b>{o.score.toLocaleString()}</b><div className="muted arith">{o.score_arithmetic.replace(/ x /g, " × ").split(" = ")[0]}</div></td>
              ))}
            </tr>
          </tbody>
        </table>
        {pw && (
          <p className="small" data-testid="pairwise">
            Expedite costs <b>{money(pw.extra_freight_expedite_vs_transfer)}</b> more than transfer. That buys {pw.extra_jobs_ready_earlier} more
            jobs ready on day 1 and {pw.extra_job_days_avoided} fewer waiting job-days
            {pw.break_even_job_day_cost !== null && <>, so it pays off above <b>{money(pw.break_even_job_day_cost, 2)}</b> per job-day</>}.
          </p>
        )}
        <div className="note go" data-testid="recommendation">{result.ranking.reason}</div>
        {change && (
          <div className="note warn" data-testid="recommendation-change">
            <b>Donor repair {change.added_job} changed the answer.</b> Transfer went from {change.before.transfer.score_arithmetic} to{" "}
            {result.options.find((o) => o.id === "transfer")!.score_arithmetic}. Break-even fell from {money(change.before_break_even ?? 0, 2)} to{" "}
            {money(pw?.break_even_job_day_cost ?? 0, 2)}, so the recommendation moved from {OPTION_NAME[change.before_recommended as OptionId]} to{" "}
            {OPTION_NAME[change.after_recommended as OptionId]}.
          </div>
        )}
      </section>

      <section className="block" aria-label="Donor capacity" data-testid="donor-capacity">
        <header>
          <h3>What {locName(cap.donor)} can transfer</h3>
          <button className="btn warn small-btn" aria-pressed={result.inputs.donor_extra_job} onClick={onDonor} data-testid="add-donor-repair-dock">
            {result.inputs.donor_extra_job ? "Remove donor repair" : "Add donor repair"}
          </button>
        </header>
        <div className="capacity">
          <span>Unreserved kits on the shelf</span><span className="num">{cap.unreserved_on_hand}</span>
          <span>Committed to its own repairs through day {cap.window_end_day}</span>
          <span className={`num${change ? " changed" : ""}`}>minus {cap.committed_qty}{change && <s className="was">{change.before_committed}</s>}</span>
          <span>Protected reserve</span><span className="num">minus {cap.protected_qty}</span>
          <span className="total">Can transfer now</span>
          <span className="total num" data-testid="donor-feasible">{change && <s className="was">{change.before_qty}</s>}{cap.feasible_qty} kits</span>
        </div>
        <ul className="commitments small">
          {cap.commitments.map((c) => (
            <li key={c.job_id} className={change && c.job_id === change.added_job ? "added" : ""}>
              {c.job_id}, day {c.requested_day}: {c.qty} kit{c.qty > 1 ? "s" : ""}{change && c.job_id === change.added_job ? " (added)" : ""}
            </li>
          ))}
        </ul>
        {change && (
          <div className="note warn" data-testid="donor-change">
            Adding {change.added_job} on day {change.added_job_day} raised commitments from {change.before_committed} to {change.after_committed},
            so the transferable quantity fell from {change.before_qty} to {change.after_qty}: {cap.formula}.
          </div>
        )}
      </section>

      <section className="block" aria-label="Job readiness">
        <header>
          <h3>Prairie Ridge jobs, day {day}</h3>
          <span className="small" data-testid="ready-count"><b>{readyNow}</b> of {focusJobs.length} jobs parts-ready ({OPTION_NAME[shown.id].toLowerCase()})</span>
        </header>
        <table className="cmp jobs">
          <thead><tr><th>Job</th>{result.options.map((o) => <th key={o.id}>{OPTION_NAME[o.id]}</th>)}</tr></thead>
          <tbody>
            {result.options[0].jobs.filter((j) => j.location === result.snapshot.focus_location).map((j) => (
              <tr key={j.id}>
                <td>{j.id}</td>
                {result.options.map((o) => {
                  const jj = o.jobs.find((x) => x.id === j.id)!;
                  const ready = jj.ready_day !== null && jj.ready_day <= day;
                  return (
                    <td key={o.id} className={ready ? "ready" : "waiting"}>
                      {jj.ready_day === null ? "not ready" : `day ${jj.ready_day}`}
                      {jj.waiting_days ? <span className="muted"> ({jj.waiting_days}d late)</span> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small muted">
          Parts-ready means the actuator and the kit are both reserved for the job. On-time parts-ready:{" "}
          {result.options.map((o) => `${OPTION_NAME[o.id]} ${pct(o.metrics.parts_ready_rate)}`).join(", ")}.
          Technician capacity and repair completion are outside this measure.
        </p>
      </section>

      <ExplainPanel runId={env.run.run_id} />
      <details className="small rule"><summary>Ranking rule</summary><p>{result.ranking.rule}</p></details>
    </>
  );
}
