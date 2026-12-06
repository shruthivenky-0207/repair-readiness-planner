import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, useLatest } from "../api/client";
import type { Envelope, InterviewRequest, InterviewResult, Network, OptionResult } from "../api/types";
import { shortName } from "../lib/format";
import type { SceneModel, SceneShipment } from "../scene/NetworkScene";
import { useTimeline, webglAvailable } from "../scene/Stage";
import Fallback2D from "../scene/Fallback2D";
import type { LabSceneModel, LabShipment, LabView } from "../scene/LabScene";
import { BayBoard, JobTrace, WaitingCost, baysAt } from "../components/LabPanels";
import { ignoreHotkey } from "../lib/keys";
import { STATE_COLORS, modeColor } from "../scene/geometry";
import ExplainPanel from "../components/ExplainPanel";
import { EventLog, Timeline, milestonesFrom } from "../components/Timeline";
import { DonorBlock, JobsTable, OptionsTable, RecommendationCard, SituationStrip, listIds, tradeOffText } from "../components/LabDecision";
import { KPI } from "../lib/kpi";
import { copyLink, setViewParams } from "../lib/links";

type OptionId = OptionResult["id"];
export const DEFAULT_INPUTS: InterviewRequest = { delay_days: 5, donor_extra_job: false, demand_extra_jobs: 0, job_day_cost: 15 };
const OPTION_NAME: Record<OptionId, string> = { wait: "Wait", transfer: "Transfer", expedite: "Expedite" };
export const OPTION_COLOR: Record<OptionId, string> = { wait: "#8c9aa5", transfer: STATE_COLORS.transfer, expedite: STATE_COLORS.expedite };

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

interface Saved {
  inputs: InterviewRequest;
  optionId: OptionId | null;
  view: LabView;
  selectedBay: string | null;
  day: number;
}
const STORE = "rrp.lab.v3";
function loadSaved(): Partial<Saved> {
  try { return JSON.parse(sessionStorage.getItem(STORE) ?? "{}"); } catch { return {}; }
}
const OPTION_IDS: OptionId[] = ["wait", "transfer", "expedite"];
/** Lab state from the address bar. A shared link wins over the tab's saved state. */
function fromUrl(): Partial<Saved> | null {
  const q = new URLSearchParams(window.location.search);
  if (!["delay", "donor", "cost", "walkins", "option", "day", "bay"].some((k) => q.has(k))) return null;
  const n = (k: string, lo: number, hi: number, d: number) => {
    const v = Number(q.get(k));
    return q.has(k) && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;
  };
  const opt = q.get("option") as OptionId | null;
  return {
    inputs: {
      delay_days: Math.round(n("delay", 0, 8, DEFAULT_INPUTS.delay_days)),
      donor_extra_job: q.get("donor") === "1",
      demand_extra_jobs: Math.round(n("walkins", 0, 3, 0)),
      job_day_cost: n("cost", 0, 200, DEFAULT_INPUTS.job_day_cost ?? 15),
    },
    optionId: opt && OPTION_IDS.includes(opt) ? opt : null,
    day: Math.round(n("day", 0, 60, 0)),
    selectedBay: q.get("bay"),
  };
}

const VIEW_NAME: Record<LabView, string> = { network: "Network", service: "Service center", donor: "Donor" };
const LabScene = lazy(() => import("../scene/LabScene"));
const roadKey = (a: string, b: string) => [a, b].sort().join("|");

export default function DisruptionLab({ net, reducedMotion }: { net: Network; reducedMotion: boolean }) {
  // a shared link wins; otherwise the state survives a trip to another tab and back
  const saved = useMemo<Partial<Saved>>(() => fromUrl() ?? loadSaved(), []);
  const res = useLatest<Envelope<InterviewResult>>();
  const [inputs, setInputs] = useState<InterviewRequest>(saved.inputs ?? DEFAULT_INPUTS);
  const [optionChoice, setOptionChoice] = useState<OptionId | null>(saved.optionId ?? null);
  const [view, setViewRaw] = useState<LabView>(saved.view ?? "network");
  const [viewNonce, setViewNonce] = useState(0);
  const [selectedBay, setSelectedBay] = useState<string | null>(saved.selectedBay ?? null);
  const [inspect, setInspect] = useState(false);
  const [followId, setFollowId] = useState<string | null>(null);
  const [facility, setFacility] = useState<string | null>(null);
  const [copied, setCopied] = useState<null | boolean>(null);
  const result = res.data?.result ?? null;
  const runId = res.data?.run.run_id;
  const horizon = result ? result.inputs.horizon_days - 1 : 9;
  const tl = useTimeline(horizon, reducedMotion);

  /** Every camera move goes through here, so a button press always re-frames even if the view is unchanged. */
  const setView = useCallback((v: LabView) => { setViewRaw(v); setViewNonce((n) => n + 1); setFollowId(null); }, []);

  const submit = useCallback(
    (next: InterviewRequest) => {
      setInputs(next);
      res.run(JSON.stringify(next), (signal) => api.post<Envelope<InterviewResult>>("/api/scenarios/interview/run", next, signal));
    },
    [res],
  );

  const resetFixture = useCallback(() => {
    setOptionChoice(null);
    setSelectedBay(null);
    setInspect(false);
    setFacility(null);
    tl.reset();
    setView("network");
    submit(DEFAULT_INPUTS);
  }, [submit, tl, setView]);

  // the first screen opens on the interview fixture (or the linked or saved state), no click needed
  const restored = useRef(false);
  useEffect(() => {
    submit(saved.inputs ?? DEFAULT_INPUTS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (result && !restored.current) {
      restored.current = true;
      if (saved.day) tl.jump(saved.day);
    }
  }, [result, saved.day, tl]);

  const rec = (result?.ranking.recommended ?? "transfer") as OptionId;
  const shownId: OptionId = optionChoice ?? rec;
  useEffect(() => {
    const s: Saved = { inputs, optionId: optionChoice, view, selectedBay, day: tl.day };
    sessionStorage.setItem(STORE, JSON.stringify(s));
    // the address always describes this screen, so a copied link reopens it
    setViewParams("lab", {
      delay: inputs.delay_days, donor: inputs.donor_extra_job ? 1 : 0, cost: inputs.job_day_cost ?? 15,
      walkins: inputs.demand_extra_jobs ?? 0, option: shownId, day: tl.day, bay: selectedBay,
    });
  }, [inputs, optionChoice, shownId, view, selectedBay, tl.day]);

  const toggleDonor = useCallback(() => {
    if (!result) return;
    submit({ ...inputs, donor_extra_job: !inputs.donor_extra_job });
  }, [inputs, result, submit]);

  const setCost = useCallback((c: number) => submit({ ...inputs, job_day_cost: c }), [inputs, submit]);

  const opt = result?.options.find((o) => o.id === shownId) ?? null;

  const shipments = useMemo(() => {
    const m = new Map<string, LabShipment>();
    for (const f of opt?.frames ?? [])
      for (const s of f.shipments)
        m.set(s.id, { id: s.id, source: s.source, destination: s.destination, dispatch: s.dispatch_day, eta: s.eta_day, qty: s.qty, mode: s.mode, delayed: s.delayed });
    return [...m.values()];
  }, [opt]);
  const actionShipment = shipments.find((s) => s.mode === "transfer" || s.mode === "expedite") ?? shipments.find((s) => s.delayed) ?? null;
  const affected = useMemo(() => opt?.jobs_ready_earlier ?? [], [opt]);

  const followShipment = useCallback(() => {
    if (!actionShipment) return;
    setViewRaw("network");
    setFollowId(actionShipment.id);
    tl.jump(Math.max(0, actionShipment.dispatch));
    tl.setPlaying(true);
  }, [actionShipment, tl]);
  // stop following once the truck has arrived, paused on the arrival day so the bay changes are visible
  useEffect(() => {
    const s = shipments.find((x) => x.id === followId);
    if (!followId) return;
    if (!s) setFollowId(null);
    else if (tl.t >= s.eta) { tl.jump(s.eta); setFollowId(null); }
  }, [followId, shipments, tl]);

  const toggleInspect = useCallback(() => {
    setInspect((v) => {
      if (!v) setView("service");
      return !v;
    });
  }, [setView]);

  const changeOption = useCallback((o: OptionId) => { setOptionChoice(o); setFollowId(null); }, []);

  // playback keys only; every other action has one visible control
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreHotkey(e) || !result) return;
      if (e.key === " ") { e.preventDefault(); tl.toggle(); }
      else if (e.key === "ArrowRight") tl.step(1);
      else if (e.key === "ArrowLeft") tl.step(-1);
      else if (e.key === "Escape") { setSelectedBay(null); setInspect(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [result, tl]);

  const frame = opt ? opt.frames[Math.min(tl.day, opt.frames.length - 1)] : null;
  const locName = useCallback((id: string) => shortName(net.locations.find((l) => l.id === id)?.name ?? id), [net]);
  const bays = useMemo(() => (result && opt ? baysAt(result, opt, tl.day) : []), [result, opt, tl.day]);
  useEffect(() => {
    if (selectedBay && bays.length && !bays.some((b) => b.id === selectedBay)) setSelectedBay(null);
  }, [bays, selectedBay]);

  const labModel: LabSceneModel | null = useMemo(() => {
    if (!result || !opt || !frame) return null;
    const cap = result.donor_capacity;
    const focus = frame.locations[result.snapshot.focus_location]?.parts ?? {};
    const xfer = opt.id === "transfer" && opt.action.qty > 0 ? shipments.find((s) => s.mode === "transfer") : undefined;
    const roads: Record<string, string> = {};
    const tracing = selectedBay !== null && bays.find((b) => b.id === selectedBay)?.status !== "done" && (bays.find((b) => b.id === selectedBay)?.readyDay ?? 1) > 0;
    if (tracing) {
      const transfer = result.options.find((o) => o.id === "transfer");
      if (transfer && transfer.action.qty > 0) roads[roadKey("SC-CDH", "SC-PRR")] = STATE_COLORS.transfer;
      roads[roadKey("DC-TRN", "SC-PRR")] = opt.id === "expedite" ? STATE_COLORS.expedite : STATE_COLORS.delay;
    }
    // the selected option's own route stays lit for the whole replay
    if (actionShipment) roads[roadKey(actionShipment.source, actionShipment.destination)] = modeColor(actionShipment.mode, actionShipment.delayed);
    if (followId) {
      const s = shipments.find((x) => x.id === followId);
      if (s) roads[roadKey(s.source, s.destination)] = modeColor(s.mode, s.delayed);
    }
    return {
      t: tl.t,
      bays,
      shelf: { act: focus["ACT-DR"]?.on_hand ?? 0, kit: focus[result.snapshot.focus_part]?.on_hand ?? 0 },
      donor: {
        onHand: cap.unreserved_on_hand,
        committed: cap.committed_qty,
        protectedQty: cap.protected_qty,
        shipped: xfer && tl.t >= xfer.dispatch ? xfer.qty : 0,
        addedIndex: result.donor_capacity_change ? cap.committed_qty - 1 : null,
      },
      shipments,
      highlightRoads: roads,
      highlightBays: inspect ? affected : [],
      selectedBay,
      followId,
    };
  }, [result, opt, frame, shipments, actionShipment, tl.t, bays, selectedBay, inspect, affected, followId]);

  // the 2D fallback keeps the network map model
  const fallbackModel = useMemo(() => (result && opt ? buildInterviewScene(net, result, opt, tl.day) : null), [net, result, opt, tl.day]);
  const milestones = useMemo(() => (result && opt ? milestonesFrom(opt.markers, locName, result.snapshot.focus_location) : []), [result, opt, locName]);

  const facilityCard = facility && frame ? (
    <div className="facility-card" data-testid="facility-card">
      <header>
        <h3>{net.locations.find((l) => l.id === facility)?.name}</h3>
        <button className="btn ghost" onClick={() => setFacility(null)} aria-label="Close facility detail">Close</button>
      </header>
      <p className="muted small">Close of day {tl.day}, {OPTION_NAME[shownId].toLowerCase()} replay</p>
      <table>
        <thead><tr><td>Part</td><td>Free</td><td>Reserved</td><td>Inbound</td></tr></thead>
        <tbody>
          {Object.entries(frame.locations[facility]?.parts ?? {}).map(([p, v]) => (
            <tr key={p}><td>{p}</td><td>{v.on_hand}</td><td>{v.reserved}</td><td>{v.inbound}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : null;

  const readyCount = bays.filter((b) => b.status === "ready" || b.status === "done").length;
  const moving = shipments.filter((s) => tl.t >= s.dispatch && tl.t < s.eta);
  const point = opt?.series[Math.min(tl.day, opt.series.length - 1)];

  // the selected route, quantity, ETA, and the bays it changes, stated once above the scene
  const routeLine = result && opt ? (() => {
    const s = actionShipment;
    const changed = opt.id === "wait" ? opt.by_deadline.missing_jobs.map((j) => j.id) : affected;
    const bayText = changed.length ? ` Bays ${listIds(changed)} become parts-ready ${opt.id === "wait" ? `on day ${result.snapshot.delayed_shipment.eta_day}` : `on day ${s?.eta ?? ""}, earlier than waiting`}.` : " No bay becomes parts-ready sooner.";
    if (!s) return `${OPTION_NAME[opt.id]}: no shipment.${bayText}`;
    return `${OPTION_NAME[opt.id]}: ${s.qty} kits, ${locName(s.source)} to ${locName(s.destination)}, ${s.delayed ? `late, now arriving day ${s.eta}` : `dispatched day ${s.dispatch}, arriving day ${s.eta}`}.${bayText}`;
  })() : null;

  const noWebGL = !webglAvailable;
  const viewTitle = noWebGL ? "Camera views need WebGL. The 2D map shows the whole network." : undefined;
  const followTitle = noWebGL ? viewTitle : !actionShipment ? "No shipment in this option" : `Replay ${actionShipment.id} from dispatch with the camera on the truck`;
  const inspectTitle = !affected.length ? `${OPTION_NAME[shownId]} readies no job sooner than waiting` : "Highlight the bays that become parts-ready sooner";

  return (
    <div className="lab ld">
      {result ? <SituationStrip result={result} locName={locName} stale={res.loading} /> : <div className="ld-situation placeholder" />}
      <div className="lab-controls" role="group" aria-label="Scenario inputs">
        <label>
          Kit shipment delay
          <select value={inputs.delay_days} disabled={!result} data-testid="delay-select" title={!result ? "Waiting for the first run" : undefined}
            onChange={(e) => submit({ ...inputs, delay_days: Number(e.target.value) })}>
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>
        </label>
        <label>
          Walk-in jobs
          <select value={inputs.demand_extra_jobs ?? 0} disabled={!result} data-testid="spike-select" title={!result ? "Waiting for the first run" : undefined}
            onChange={(e) => submit({ ...inputs, demand_extra_jobs: Number(e.target.value) })}>
            {[0, 1, 2, 3].map((d) => <option key={d} value={d}>+{d}</option>)}
          </select>
        </label>
        <button className="btn" onClick={resetFixture} data-testid="load-interview">Reset to original fixture</button>
        <button className="btn" onClick={async () => { const ok = await copyLink(); setCopied(ok); setTimeout(() => setCopied(null), 2500); }} data-testid="copy-link">
          Copy link to this view
        </button>
        <span className="small muted" aria-live="polite" data-testid="copy-status">{copied === true ? "Link copied" : copied === false ? "Copy failed: use the address bar" : ""}</span>
        {res.loading && <span className="badge delay" data-testid="updating">Updating</span>}
        <span className="badge demo">Portfolio demo: fictional sites, synthetic inputs</span>
      </div>
      {res.loading && <div className="loading-bar" aria-label="Loading" />}
      {res.error && (
        <div className="error-box" role="alert">
          <span>{res.error}</span>
          <button className="btn" onClick={res.retry}>Retry</button>
        </div>
      )}
      {result && (
        <div className="ld-decision" style={{ opacity: res.loading ? 0.6 : 1 }}>
          <div className="ld-left">
            <RecommendationCard result={result} locName={locName} />
            <DonorBlock result={result} locName={locName} onDonor={toggleDonor} loading={res.loading} />
          </div>
          <div className="ld-right">
            <section className="block" aria-label="Recovery options">
              <header>
                <h3>Wait, transfer, or expedite: {result.deadline.group.replace(/^SC-PRR/, locName(result.snapshot.focus_location))}</h3>
              </header>
              <OptionsTable result={result} locName={locName} />
              <p className="small ld-tradeoff" data-testid="pairwise">{tradeOffText(result, locName)}</p>
              <WaitingCost result={result} loading={res.loading} onChange={setCost} />
            </section>
            <JobsTable result={result} />
          </div>
        </div>
      )}

      {result && opt && (
        <section className="ld-replay" aria-label="Network replay">
          <div className="stage-bar">
            <h3>Replay</h3>
            <div className="seg" role="group" aria-label="Option shown in the replay">
              {result.options.map((o) => (
                <button key={o.id} aria-pressed={shownId === o.id} onClick={() => changeOption(o.id)} data-testid={`option-${o.id}`}>
                  <i className="sw" style={{ background: OPTION_COLOR[o.id] }} />{OPTION_NAME[o.id]}{o.id === rec ? " (recommended)" : ""}
                </button>
              ))}
            </div>
            <p className="small ld-route" data-testid="route-line">{routeLine}</p>
          </div>
          <div className="ld-replay-body">
            <div className="scene-wrap lab-scene" data-testid="scene" data-run={runId ?? ""} data-view={view} data-loading={String(res.loading)}>
              {!labModel || !fallbackModel ? (
                <div className="empty">Loading the interview fixture</div>
              ) : noWebGL ? (
                <Fallback2D model={fallbackModel} t={tl.t} selected={facility} onSelect={setFacility} />
              ) : (
                <Suspense fallback={<div className="empty">Loading 3D view</div>}>
                  <LabScene model={labModel} locations={net.locations} view={view} viewNonce={viewNonce} reducedMotion={reducedMotion}
                    onSelectBay={setSelectedBay} ariaLabel={`3D service network, ${OPTION_NAME[shownId]} replay, day ${tl.day}`} />
                </Suspense>
              )}
              <div className="scene-tools" role="toolbar" aria-label="Camera and inspection">
                <div className="seg" role="group" aria-label="Camera view">
                  {(["network", "service", "donor"] as LabView[]).map((v) => (
                    <button key={v} aria-pressed={view === v && !followId} onClick={() => setView(v)} disabled={noWebGL} title={viewTitle} data-testid={`view-${v}`}>
                      {VIEW_NAME[v]}
                    </button>
                  ))}
                </div>
                <button className="btn" aria-pressed={!!followId} onClick={() => (followId ? setFollowId(null) : followShipment())}
                  disabled={noWebGL || !actionShipment} title={followTitle} data-testid="follow-shipment">
                  {followId ? "Stop following" : "Follow shipment"}
                </button>
                <button className="btn" aria-pressed={inspect} onClick={toggleInspect} disabled={!affected.length} title={inspectTitle} data-testid="inspect-jobs">
                  Highlight jobs ready sooner
                </button>
                {noWebGL && <span className="badge delay" data-testid="fallback-badge">WebGL unavailable: 2D map</span>}
              </div>
              <div className="legend">
                <span><i style={{ background: STATE_COLORS.actuator }} />Actuator</span>
                <span><i style={{ background: STATE_COLORS.kit }} />Mounting kit</span>
                <span><i className="ghost" style={{ borderColor: STATE_COLORS.short }} />Kit missing</span>
                <span><i style={{ background: STATE_COLORS.go }} />Parts-ready bay</span>
                <span><i style={{ background: STATE_COLORS.delay }} />Late shipment</span>
                <span><i style={{ background: STATE_COLORS.transfer }} />Transfer</span>
                <span><i style={{ background: STATE_COLORS.expedite }} />Expedite</span>
              </div>
              {res.loading && <div className="scene-updating" data-testid="scene-updating">Updating run</div>}
              {facilityCard}
            </div>
            <aside className="ld-snapshot" aria-label={`Selected day ${tl.day}`} data-testid="day-snapshot">
              <h4>Selected replay day: close of day {tl.day}</h4>
              <p className="small muted">{OPTION_NAME[shownId]}. The comparison above stays fixed at day {result.deadline.day} and the full run.</p>
              <dl>
                <dt>Prairie Ridge jobs parts-ready</dt><dd data-testid="ready-count"><b>{readyCount}</b> of {bays.length}</dd>
                <dt>{KPI.overdue_at_close.label}</dt><dd data-testid="snap-overdue">{point?.waiting ?? 0}</dd>
                <dt>Kits on the Prairie Ridge shelf</dt><dd>{point?.on_hand ?? 0} free, {point?.reserved ?? 0} reserved</dd>
                <dt>Waiting job-days accrued so far</dt><dd data-testid="snap-jobdays">{point?.job_days ?? 0}</dd>
              </dl>
              <p className="small" data-testid="scene-caption">
                <b>On the road:</b> {moving.length ? moving.map((s) => `${s.qty} kits from ${locName(s.source)}${s.delayed ? " (late)" : ""}, arriving day ${s.eta}`).join("; ") : "no kit shipment"}.
              </p>
              <BayBoard rows={[{ key: opt.id, label: OPTION_NAME[opt.id], color: OPTION_COLOR[opt.id], bays, primary: true }]} selected={selectedBay}
                highlighted={inspect ? affected : []} day={tl.day}
                onSelect={(id) => { setSelectedBay(id); if (id && view === "network") setView("service"); }} />
              {selectedBay && (
                <JobTrace result={result} jobId={selectedBay} shown={shownId} day={tl.day}
                  onShowSources={() => setView("network")} onClose={() => setSelectedBay(null)} />
              )}
            </aside>
          </div>
          <Timeline tl={tl} horizon={horizon} milestones={milestones} />
          <div className="ld-foot">
            <details data-testid="event-log">
              <summary>Event log, {OPTION_NAME[shownId].toLowerCase()} replay</summary>
              <EventLog events={opt.events} t={tl.t} locName={locName} />
            </details>
            <details data-testid="data-methods">
              <summary>Data and methods</summary>
              <div className="ld-methods small">
                <p data-testid="run-line" data-loading={String(res.loading)}>
                  Run {res.data?.run.run_id}, inputs hash {res.data?.run.input_hash}, engine {res.data?.run.engine_version}. Scenario {result.scenario_name}, {result.inputs.horizon_days} simulated days (day 0 through day {horizon}).
                </p>
                <p>Every location, part, job, and shipment is fictional and every input is synthetic. This is an independent portfolio project and makes no claim about any company's systems, data, or policies.</p>
                <p><b>Ranking rule.</b> {result.ranking.rule}</p>
                <p><b>Decision deadline.</b> Day {result.deadline.day}: the {result.deadline.basis}. Group: {result.deadline.group}, {result.deadline.group_size} jobs.</p>
                <dl className="ld-defs">
                  {["parts_ready", "need_date", "waiting_job_days", "overdue_at_close", "added_freight", "decision_cost", "transferable", "jobs_sooner", "donor_job_days"].map((k) => (
                    <div key={k}><dt>{KPI[k].label}</dt><dd>{KPI[k].definition}</dd></div>
                  ))}
                </dl>
                <ExplainPanel runId={res.data?.run.run_id ?? ""} />
              </div>
            </details>
          </div>
        </section>
      )}
    </div>
  );
}
