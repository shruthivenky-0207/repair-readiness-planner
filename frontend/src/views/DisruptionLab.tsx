import { useCallback, useEffect, useMemo, useState } from "react";
import { api, useLatest } from "../api/client";
import type { Envelope, InterviewRequest, InterviewResult, Network, OptionResult } from "../api/types";
import { money, pct, shortName } from "../lib/format";
import type { CameraPreset, SceneModel, SceneShipment } from "../scene/NetworkScene";
import { Stage, useTimeline } from "../scene/Stage";
import { STATE_COLORS } from "../scene/geometry";
import ExplainPanel from "../components/ExplainPanel";
import { EventLog, Timeline } from "../components/Timeline";

type OptionId = OptionResult["id"];
const DEFAULT_INPUTS: InterviewRequest = { delay_days: 5, donor_extra_job: false, demand_extra_jobs: 0 };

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
    labels[loc.id] = act || kit ? `${act} actuators, ${kit} kits` : "";
    if (fl && loc.kind === "service_center") backlog[loc.id] = { waiting: fl.open, ready: fl.ready };
  }
  const delayedRoutes = frame.shipments.filter((s) => s.delayed).map((s) => s.route);
  return {
    locations: net.locations,
    routes: net.routes,
    stock,
    backlog,
    labels,
    shipments: [...ships.values()],
    disruptedRoutes: delayedRoutes,
    activeRoutes: opt.action.route ? [opt.action.route] : [],
    focus: res.snapshot.focus_location,
    donor: res.snapshot.donor_location,
  };
}

export default function DisruptionLab({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  const res = useLatest<Envelope<InterviewResult>>();
  const [inputs, setInputs] = useState<InterviewRequest>(DEFAULT_INPUTS);
  const [optionId, setOptionId] = useState<OptionId>("transfer");
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<CameraPreset>("network");
  const [nonce, setNonce] = useState(0);
  const result = res.data?.result ?? null;
  const horizon = result ? result.inputs.horizon_days - 1 : 9;
  const tl = useTimeline(horizon, reducedMotion);

  const submit = useCallback(
    (next: InterviewRequest) => {
      setInputs(next);
      res.run(JSON.stringify(next), (signal) => api.post<Envelope<InterviewResult>>("/api/scenarios/interview/run", next, signal));
    },
    [res],
  );

  const loadInterview = useCallback(() => {
    setOptionId("transfer");
    tl.setT(0);
    tl.setPlaying(false);
    setPreset("network");
    setNonce((n) => n + 1);
    submit(DEFAULT_INPUTS);
  }, [submit, tl]);

  const toggleDonor = useCallback(() => {
    if (!result) return;
    setPreset("donor");
    setNonce((n) => n + 1);
    submit({ ...inputs, donor_extra_job: !inputs.donor_extra_job });
  }, [inputs, result, submit]);

  // keyboard controls for the core walkthrough
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "l" || e.key === "L") loadInterview();
      else if (!result) return;
      else if (e.key === "1") setOptionId("wait");
      else if (e.key === "2") setOptionId("transfer");
      else if (e.key === "3") setOptionId("expedite");
      else if (e.key === "d" || e.key === "D") toggleDonor();
      else if (e.key === " ") { e.preventDefault(); tl.toggle(); }
      else if (e.key === "ArrowRight") tl.setT(Math.floor(tl.t) + 1);
      else if (e.key === "ArrowLeft") tl.setT(Math.ceil(tl.t) - 1);
      else if (e.key === "r" || e.key === "R") { setPreset("network"); setNonce((n) => n + 1); }
      else return;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loadInterview, toggleDonor, result, tl]);

  const opt = result?.options.find((o) => o.id === optionId) ?? null;
  const model = useMemo(() => (result && opt ? buildInterviewScene(net, result, opt, tl.day) : null), [net, result, opt, tl.day]);
  const frame = opt ? opt.frames[Math.min(tl.day, opt.frames.length - 1)] : null;
  const locName = (id: string) => shortName(net.locations.find((l) => l.id === id)?.name ?? id);

  const facilityCard = selected && frame ? (
    <div className="facility-card" data-testid="facility-card">
      <header style={{ display: "flex", justifyContent: "space-between" }}>
        <h3>{net.locations.find((l) => l.id === selected)?.name}</h3>
        <button className="btn" style={{ padding: "0 6px" }} onClick={() => setSelected(null)} aria-label="Close facility detail">x</button>
      </header>
      <p className="muted small">Day {tl.day} of the {optionId} replay, {res.data?.run.run_id}</p>
      <table>
        <thead><tr><td>Part</td><td>Free</td><td>Reserved</td><td>Inbound</td></tr></thead>
        <tbody>
          {Object.entries(frame.locations[selected]?.parts ?? {}).map(([p, v]) => (
            <tr key={p}><td>{p}</td><td>{v.on_hand}</td><td>{v.reserved}</td><td>{v.inbound}</td></tr>
          ))}
        </tbody>
      </table>
      {frame.locations[selected] && (
        <p className="small" style={{ marginTop: 6 }}>
          Open jobs {frame.locations[selected].open}, waiting past request {frame.locations[selected].waiting}, parts-ready {frame.locations[selected].ready}, completed {frame.locations[selected].completed}
        </p>
      )}
    </div>
  ) : null;

  const legend = (
    <div className="legend">
      <span><i style={{ background: STATE_COLORS.actuator }} />Actuator</span>
      <span><i style={{ background: STATE_COLORS.kit }} />Mounting kit</span>
      <span><i style={{ background: STATE_COLORS.short }} />Job waiting for parts</span>
      <span><i style={{ background: STATE_COLORS.go }} />Job parts-ready</span>
      <span><i style={{ background: STATE_COLORS.delay }} />Delayed shipment</span>
    </div>
  );

  return (
    <div className="view">
      <section className="stage" aria-label="Network and Disruption Lab">
        <div className="stage-head">
          <div className="title">
            <h2>Network and Disruption Lab</h2>
            <span className="muted small">Mounting kit shortage at Prairie Ridge. Synthetic data.</span>
          </div>
          <button className="btn primary" onClick={loadInterview} data-testid="load-interview">
            Load interview scenario<kbd>L</kbd>
          </button>
          <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
            Kit shipment delay
            <select value={inputs.delay_days} disabled={!result} data-testid="delay-select"
              onChange={(e) => submit({ ...inputs, delay_days: Number(e.target.value) })}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((d) => <option key={d} value={d}>{d} days</option>)}
            </select>
          </label>
          <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
            Walk-in spike
            <select value={inputs.demand_extra_jobs ?? 0} disabled={!result} data-testid="spike-select"
              onChange={(e) => submit({ ...inputs, demand_extra_jobs: Number(e.target.value) })}>
              {[0, 1, 2, 3].map((d) => <option key={d} value={d}>+{d} jobs</option>)}
            </select>
          </label>
          <button className="btn warn" aria-pressed={inputs.donor_extra_job} disabled={!result} onClick={toggleDonor}
            data-testid="add-donor-repair">
            {inputs.donor_extra_job ? "Remove donor repair" : "Add donor repair"}<kbd>D</kbd>
          </button>
          {result && (
            <span className={`donor-pill${result.donor_capacity_change ? " changed" : ""}`} data-testid="donor-pill" aria-live="polite">
              Cedar Hollow can transfer{" "}
              {result.donor_capacity_change && <s>{result.donor_capacity_change.before_qty}</s>}{" "}
              <b>{result.donor_capacity.feasible_qty}</b> kits
            </span>
          )}
        </div>
        {res.loading && <div className="loading-bar" aria-label="Loading" />}
        <Stage model={model} t={tl.t} selected={selected} onSelect={setSelected} reducedMotion={reducedMotion}
          preset={preset} setPreset={setPreset} presetNonce={nonce} bumpNonce={() => setNonce((n) => n + 1)}
          facilityCard={facilityCard} legend={legend} runId={res.data?.run.run_id}>
          <div className="empty">
            <div>
              <h2>Six actuators on the shelf, one mounting kit</h2>
              <p className="muted" style={{ maxWidth: 460, marginTop: 8 }}>
                Load the interview scenario to see which repairs can start, what happens when the kit shipment slips five days,
                and whether to wait, transfer, or expedite.
              </p>
            </div>
            <button className="btn primary" onClick={loadInterview}>Load interview scenario</button>
          </div>
        </Stage>
        {result && opt && (
          <div>
            <Timeline tl={tl} horizon={horizon} />
            <EventLog events={opt.events} t={tl.t} locName={locName} />
          </div>
        )}
      </section>
      <aside className="dock" aria-label="Option comparison">
        {res.error && (
          <div className="error-box" role="alert">
            <span>{res.error}</span>
            <button className="btn" onClick={res.retry}>Retry</button>
          </div>
        )}
        {!result && !res.error && <p className="muted">No scenario loaded yet. Press Load interview scenario or the L key.</p>}
        {result && opt && res.data && (
          <LabDock env={res.data} result={result} opt={opt} optionId={optionId} setOptionId={setOptionId} day={tl.day}
            locName={locName} stale={res.loading} />
        )}
      </aside>
    </div>
  );
}

function LabDock({
  env, result, opt, optionId, setOptionId, day, locName, stale,
}: {
  env: Envelope<InterviewResult>;
  result: InterviewResult;
  opt: OptionResult;
  optionId: OptionId;
  setOptionId: (o: OptionId) => void;
  day: number;
  locName: (id: string) => string;
  stale: boolean;
}) {
  const cap = result.donor_capacity;
  const change = result.donor_capacity_change;
  const rec = result.ranking.recommended;
  const focusJobs = opt.jobs.filter((j) => j.location === result.snapshot.focus_location);
  const readyNow = focusJobs.filter((j) => j.ready_day !== null && j.ready_day <= day).length;
  const kitsNeeded = focusJobs.length;
  const pw = result.ranking.pairwise;
  return (
    <>
      <div className="runline" data-testid="run-line" style={{ opacity: stale ? 0.5 : 1 }}>
        {env.run.run_id}, inputs {env.run.input_hash}, engine {env.run.engine_version}. Delay {result.inputs.delay_days} days,
        donor repair {result.inputs.donor_extra_job ? "added" : "not added"}, job-day cost {money(result.inputs.job_day_cost)}.
      </div>

      <section className="block" aria-label="Kit pairing at Prairie Ridge">
        <header>
          <h3>Prairie Ridge on day {day}</h3>
          <span className="small" data-testid="ready-count"><b>{readyNow}</b> of {kitsNeeded} jobs parts-ready</span>
        </header>
        <div className="pairing" style={{ ["--n" as string]: focusJobs.length }}>
          {focusJobs.map((j) => {
            const ready = j.ready_day !== null && j.ready_day <= day;
            return (
              <div key={j.id} className={`pair${ready ? " ready" : ""}`} title={`${j.id}: ${j.label}`}>
                <div className="a" />
                <div className={`k${ready ? "" : " missing"}`} />
                <span>{ready ? `ready d${j.ready_day}` : j.ready_day !== null ? `d${j.ready_day}` : "no kit"}</span>
              </div>
            );
          })}
        </div>
        <p className="small muted">
          Each job needs one actuator and one mounting kit, reserved together. Started with {result.snapshot.actuators_on_hand} actuators
          and {result.snapshot.kits_on_hand} kit, so {result.snapshot.jobs_parts_ready_day0} job was parts-ready. Shipment {result.snapshot.delayed_shipment.id} of {result.snapshot.delayed_shipment.qty} kits
          moved from day {result.snapshot.delayed_shipment.original_eta_day} to day {result.snapshot.delayed_shipment.eta_day}.
        </p>
      </section>

      <section className="block" aria-label="Options">
        <header><h3>Recovery options</h3><span className="small muted">Click a column to replay it (keys 1, 2, 3)</span></header>
        <div className="seg" role="group" aria-label="Replay option">
          {result.options.map((o, i) => (
            <button key={o.id} aria-pressed={optionId === o.id} onClick={() => setOptionId(o.id)} data-testid={`option-${o.id}`}>
              {o.id === "wait" ? "Wait" : o.id === "transfer" ? "Transfer" : "Expedite"} <span className="muted small">{i + 1}</span>
            </button>
          ))}
        </div>
        <table className="cmp" data-testid="options-table">
          <thead>
            <tr><th>Measure</th>{result.options.map((o) => (
              <th key={o.id} onClick={() => setOptionId(o.id)} style={{ cursor: "pointer" }}>
                {o.id === "wait" ? "Wait" : o.id === "transfer" ? "Transfer" : "Expedite"}
                {o.id === rec && <><br /><span className="badge go">recommended</span></>}
              </th>))}
            </tr>
          </thead>
          <tbody>
            <tr><td>Kits sent</td>{result.options.map((o) => <td key={o.id} data-testid={`qty-${o.id}`}>{o.action.qty}</td>)}</tr>
            <tr><td>Arrives</td>{result.options.map((o) => <td key={o.id}>{o.action.eta_day !== null ? `day ${o.action.eta_day}` : `day ${result.snapshot.delayed_shipment.eta_day}`}</td>)}</tr>
            <tr><td>Freight</td>{result.options.map((o) => <td key={o.id} data-testid={`freight-${o.id}`}>{money(o.metrics.freight)}</td>)}</tr>
            <tr><td>Jobs parts-ready earlier</td>{result.options.map((o) => <td key={o.id} data-testid={`earlier-${o.id}`}><b>{o.jobs_ready_earlier_count}</b></td>)}</tr>
            <tr><td>Job-days waiting</td>{result.options.map((o) => <td key={o.id}>{o.metrics.job_days_waiting}</td>)}</tr>
            <tr><td>Job-days avoided</td>{result.options.map((o) => <td key={o.id} data-testid={`avoided-${o.id}`}>{o.job_days_avoided}</td>)}</tr>
            <tr><td>On-time parts-ready</td>{result.options.map((o) => <td key={o.id}>{pct(o.metrics.parts_ready_rate)}</td>)}</tr>
            <tr><td>Donor shortage job-days</td>{result.options.map((o) => <td key={o.id}>{o.metrics.donor_shortage_job_days}</td>)}</tr>
            <tr><td>Kits left at horizon</td>{result.options.map((o) => <td key={o.id}>{o.metrics.focus_kits_on_hand_end}</td>)}</tr>
            <tr><td>Score</td>{result.options.map((o) => <td key={o.id} data-testid={`score-${o.id}`}>{o.score.toLocaleString()}</td>)}</tr>
          </tbody>
        </table>
        {pw && (
          <p className="small" data-testid="pairwise">
            Expediting costs <b>{money(pw.extra_freight_expedite_vs_transfer)}</b> more than transferring and gets {pw.extra_jobs_ready_earlier} more
            jobs parts-ready earlier, avoiding {pw.extra_job_days_avoided} more job-days.
            {pw.break_even_job_day_cost !== null && <> Break-even: {money(pw.break_even_job_day_cost, 2)} per job-day.</>}
          </p>
        )}
        <div className="note go" data-testid="recommendation">{result.ranking.reason}</div>
        <details className="small"><summary>Ranking rule</summary><p style={{ marginTop: 6 }}>{result.ranking.rule}</p></details>
      </section>

      <section className="block" aria-label="Donor capacity" data-testid="donor-capacity">
        <header><h3>What {locName(cap.donor)} can transfer</h3></header>
        <div className="capacity-big" data-testid="donor-feasible">
          {change && <s>{change.before_qty}</s>}
          {cap.feasible_qty} kits
        </div>
        {change && (
          <div className="note warn" data-testid="donor-change">
            Added donor repair {change.added_job} on day {change.added_job_day}. Donor commitments rose from {change.before_committed} to {change.after_committed},
            so the transferable quantity fell from {change.before_qty} to {change.after_qty}.
          </div>
        )}
        <div className="capacity">
          <span>Unreserved kits on hand</span><span className="num">{cap.unreserved_on_hand}</span>
          <span>Committed to scheduled donor repairs</span><span className={`num${change ? " changed" : ""}`}>- {cap.committed_qty}</span>
          <span>Protected reserve</span><span className="num">- {cap.protected_qty}</span>
          <span className="total">Transferable now</span><span className="total num">{cap.feasible_qty}</span>
        </div>
        <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          {cap.commitments.map((c) => <li key={c.job_id}>{c.job_id} on day {c.requested_day}: {c.qty} kit{c.qty > 1 ? "s" : ""} ({c.label})</li>)}
        </ul>
      </section>

      <section className="block" aria-label="Job replay">
        <header><h3>When each job becomes parts-ready</h3></header>
        <table className="cmp">
          <thead><tr><th>Job</th>{result.options.map((o) => <th key={o.id}>{o.id}</th>)}</tr></thead>
          <tbody>
            {result.options[0].jobs.map((j) => (
              <tr key={j.id}>
                <td>{j.id}</td>
                {result.options.map((o) => {
                  const jj = o.jobs.find((x) => x.id === j.id)!;
                  return <td key={o.id}>{jj.ready_day === null ? "not ready" : `day ${jj.ready_day}`}{jj.waiting_days ? <span className="muted"> ({jj.waiting_days}d late)</span> : null}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <ExplainPanel runId={env.run.run_id} />
    </>
  );
}
