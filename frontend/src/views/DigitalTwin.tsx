import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { Frame, InterviewResult, OptionResult } from "../api/types";
import { EventLog, Timeline, milestonesFrom } from "../components/Timeline";
import { actionShipment, focusJobs, listIds, partName } from "../lib/derive";
import { ignoreHotkey } from "../lib/keys";
import { money } from "../lib/format";
import { STATUS_COLOR, StatusGlyph } from "../lib/status";
import { webglAvailable } from "../scene/Stage";
import Twin2D from "../scene/Twin2D";
import type { BayStatus, RouteState, Selection, Shot, TwinKit, TwinModel, TwinTruck } from "../scene/TwinScene";
import { OPENING, OPTION_IDS, OPTION_NAME, useScenario, type OptionId } from "../state/scenario";

const TwinScene = lazy(() => import("../scene/TwinScene"));

/*
 * Digital Twin. The 3D scene on the left, a docked control panel and an inspection panel on the right, the
 * shared playhead below. Every object in the scene comes from the recorded simulator frame for the current day.
 */

type Scale = "network" | "facility";
const SITES = ["DC-TRN", "SC-CDH", "SC-PRR"];
const STATUS: Record<string, BayStatus> = { scheduled: "booked", open: "waiting", ready: "ready", completed: "done" };
const KIT_CAP = 24;

/** Every shipment the option's run records, with its dispatch and arrival. */
function trucksOf(o: OptionResult): TwinTruck[] {
  const m = new Map<string, TwinTruck>();
  for (const f of o.frames) for (const s of f.shipments) {
    m.set(s.id, { id: s.id, source: s.source, destination: s.destination, dispatch: s.dispatch_day, eta: s.eta_day, mode: s.mode, delayed: s.delayed, qty: s.qty });
  }
  return [...m.values()];
}

/** Kit boxes on a site's shelf today: reserved for named jobs, earmarked for donor jobs, protected, or free. */
function kitsAt(r: InterviewResult, o: OptionResult, f: Frame, site: string): { kits: TwinKit[]; split: Record<string, number>; reservedFor: string[]; earmarkedFor: string[] } {
  const p = f.locations[site]?.parts[r.snapshot.focus_part];
  const free = p?.on_hand ?? 0, reserved = p?.reserved ?? 0;
  const readyHere = o.jobs.filter((j) => j.location === site && f.jobs[j.id]?.status === "ready").map((j) => j.id);
  const kits: TwinKit[] = Array.from({ length: reserved }, (_, i) => ({ state: "reserved" as const, job: readyHere[i] }));
  let earmarked = 0, protectedQty = 0;
  const earmarkedFor: string[] = [];
  if (site === r.snapshot.donor_location) {
    const upcoming = r.donor_capacity.commitments.filter((c) => {
      const st = f.jobs[c.job_id]?.status;
      return st === "scheduled" || st === "open" || st === undefined;
    });
    earmarked = Math.min(free, upcoming.reduce((a, c) => a + c.qty, 0));
    earmarkedFor.push(...upcoming.map((c) => c.job_id));
    protectedQty = Math.min(free - earmarked, r.donor_capacity.protected_qty);
  }
  const loose = free - earmarked - protectedQty;
  for (let i = 0; i < earmarked; i++) kits.push({ state: "earmarked", job: earmarkedFor[i] });
  for (let i = 0; i < protectedQty; i++) kits.push({ state: "protected" });
  for (let i = 0; i < loose; i++) kits.push({ state: "free" });
  return { kits: kits.slice(0, KIT_CAP), split: { free: loose, reserved, earmarked, protected: protectedQty, inbound: p?.inbound ?? 0 }, reservedFor: readyHere.slice(0, reserved), earmarkedFor };
}

export default function DigitalTwin() {
  const s = useScenario();
  const [scale, setScale] = useState<Scale>("network");
  const [site, setSite] = useState<string>("SC-PRR");
  const [selected, setSelected] = useState<Selection | null>(null);
  const [shot, setShot] = useState<Shot>({ key: "overview", nonce: 0 });
  const [follow, setFollow] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  const tl = s.tl;
  const r = s.shown?.result ?? null;
  const o = s.opt;
  const go = useCallback((sc: Scale, st: string | null, key: string, sel: Selection | null = null) => {
    setScale(sc);
    if (st) setSite(st);
    setSelected(sel);
    setFollow(null);
    setShot((p) => ({ key, nonce: p.nonce + 1 }));
  }, []);

  // arrive from another view: open the requested facility, shelf, bay, or shipment
  useEffect(() => {
    const t = s.target;
    if (!r || t.nonce === 0) return;
    if (t.kind === "bay" && t.id) {
      const loc = r.options[0].jobs.find((j) => j.id === t.id)?.location ?? r.snapshot.focus_location;
      go("facility", loc, `bay:${t.id}`, { kind: "bay", id: t.id });
    } else if (t.kind === "shelf") go("facility", r.snapshot.focus_location, "shelf", { kind: "shelf", id: "kits" });
    else if (t.kind === "donor") go("facility", r.snapshot.donor_location, "shelf", { kind: "shelf", id: "kits" });
    else if (t.kind === "dc") go("facility", "DC-TRN", "shelf", { kind: "shelf", id: "kits" });
    else if (t.kind === "shipment" && o) {
      const id = t.id ?? actionShipment(o)?.id ?? r.snapshot.delayed_shipment.id;
      go("network", null, "overview", { kind: "shipment", id });
      setFollow(id);
    } else go("network", null, "overview");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.target.nonce, !!r]);

  // stop following when the truck arrives, paused on the arrival day so the bay changes are visible
  useEffect(() => {
    if (!follow || !o) return;
    const tr = trucksOf(o).find((x) => x.id === follow);
    if (!tr) setFollow(null);
    else if (tl.t >= tr.eta) { tl.jump(tr.eta); setFollow(null); }
  }, [follow, o, tl]);

  // playback keys; every other action has a visible control
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ignoreHotkey(e) || !r) return;
      if (e.key === " ") { e.preventDefault(); tl.toggle(); }
      else if (e.key === "ArrowRight") tl.step(1);
      else if (e.key === "ArrowLeft") tl.step(-1);
      else if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [r, tl]);

  const frame = o ? o.frames[Math.min(tl.day, o.frames.length - 1)] : null;
  const model: TwinModel | null = useMemo(() => {
    if (!r || !o || !frame) return null;
    const trucks = trucksOf(o);
    const plan = actionShipment(o);
    const delayed = r.snapshot.delayed_shipment;
    const routeState = (a: string, b: string): RouteState => {
      const k = [a, b].sort().join("|");
      if (plan && [plan.source, plan.destination].sort().join("|") === k) return o.id === "transfer" ? "transfer" : "expedite";
      if (k === ["DC-TRN", r.snapshot.focus_location].sort().join("|") && tl.t < delayed.eta_day && delayed.delay_days > 0) return "delayed";
      return "idle";
    };
    const loc = s.net.locations.find((l) => l.id === site);
    const { kits } = kitsAt(r, o, frame, site);
    const actP = frame.locations[site]?.parts["ACT-DR"];
    const dayInt = Math.floor(tl.t + 1e-6);
    const staged = trucks.filter((t) => t.source === site && t.dispatch === dayInt).reduce((a, t) => a + t.qty, 0);
    const docked = trucks.find((t) => t.destination === site && t.eta === dayInt) ?? null;
    return {
      t: tl.t, scale, site, siteName: s.locName(site), siteKind: loc?.kind ?? "service_center",
      sites: s.net.locations.filter((l) => SITES.includes(l.id)).map((l) => ({ id: l.id, name: s.locName(l.id), kind: l.kind, x: l.x, z: l.z })),
      routes: [["DC-TRN", "SC-PRR"], ["SC-CDH", "SC-PRR"], ["DC-TRN", "SC-CDH"]].map(([a, b]) => ({ a, b, state: routeState(a, b) })),
      trucks,
      bays: o.jobs.filter((j) => j.location === site).map((j) => ({
        id: j.id, label: j.label, status: STATUS[frame.jobs[j.id]?.status ?? "scheduled"] ?? "booked",
        highlight: s.job === j.id || o.jobs_ready_earlier.includes(j.id),
      })),
      kits, actuators: Math.min(12, (actP?.on_hand ?? 0) + (actP?.reserved ?? 0)),
      staged, docked, selected, follow,
    };
  }, [r, o, frame, scale, site, selected, follow, tl.t, s.net, s.locName, s.job]);

  const onSelect = useCallback((sel: Selection | null) => {
    setSelected(sel);
    if (sel?.kind === "bay") s.setJob(sel.id);
  }, [s]);

  if (!r || !o || !model || !frame) return <div className="empty">{s.error ?? "Running the scenario"}</div>;

  const helped = o.jobs_ready_earlier;
  const waitingBay = focusJobs(r, o).find((j) => helped.includes(j.id)) ?? focusJobs(r, o).find((j) => j.ready_day === null || j.ready_day > 0);
  const plan = actionShipment(o);
  const shortcuts = {
    repair: () => waitingBay && go("facility", r.snapshot.focus_location, `bay:${waitingBay.id}`, { kind: "bay", id: waitingBay.id }),
    donor: () => go("facility", r.snapshot.donor_location, "shelf", { kind: "shelf", id: "kits" }),
    follow: () => {
      const id = plan?.id ?? r.snapshot.delayed_shipment.id;
      const tr = trucksOf(o).find((x) => x.id === id);
      go("network", null, "overview", { kind: "shipment", id });
      setFollow(id);
      if (tr) { tl.jump(Math.max(0, tr.dispatch)); tl.setPlaying(true); }
    },
    reset: () => { setFollow(null); setShot((p) => ({ key: "overview", nonce: p.nonce + 1 })); },
  };

  const kitInfo = kitsAt(r, o, frame, site);
  const webgl = webglAvailable;
  return (
    <div className="twin" data-testid="twin">
      <div className="twin-main">
        <div className="twin-toolbar" role="toolbar" aria-label="Scene">
          <div className="seg" role="group" aria-label="Scale">
            <button aria-pressed={scale === "network"} onClick={() => go("network", null, "overview")} data-testid="scale-network">Network</button>
            {SITES.slice().reverse().map((id) => (
              <button key={id} aria-pressed={scale === "facility" && site === id} onClick={() => go("facility", id, "overview")} data-testid={`inside-${id}`}>
                Inside {s.locName(id)}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <button className="btn ghost" onClick={shortcuts.repair} disabled={!waitingBay} data-testid="go-repair">Go to affected repair</button>
          <button className="btn ghost" onClick={shortcuts.donor} data-testid="go-donor">Go to donor stock</button>
          <button className="btn ghost" onClick={shortcuts.follow} data-testid="follow-shipment">Follow shipment</button>
          <button className="btn ghost" onClick={shortcuts.reset} data-testid="reset-camera">Reset camera</button>
        </div>
        <div className="twin-stage" data-testid="twin-scene" data-scale={scale} data-site={site} data-run={s.shown?.runId}
          data-selected={selected ? `${selected.kind}:${selected.id}` : ""} data-day={tl.day} data-follow={follow ?? ""}
          data-kits={`free:${kitInfo.split.free},reserved:${kitInfo.split.reserved},earmarked:${kitInfo.split.earmarked},protected:${kitInfo.split.protected}`}
          data-bays={model.bays.map((b) => `${b.id}:${b.status}`).join(",")}
          style={{ opacity: s.pending ? 0.75 : 1 }}>
          {webgl ? (
            <Suspense fallback={<div className="empty">Loading 3D scene</div>}>
              <TwinScene model={model} shot={shot} onSelect={onSelect} reducedMotion={s.reducedMotion}
                ariaLabel={scale === "network" ? `Network, day ${tl.day}` : `Inside ${s.locName(site)}, day ${tl.day}`} />
            </Suspense>
          ) : <Twin2D model={model} onSelect={(sel) => onSelect(sel)} />}
          {!webgl && <span className="badge twin-fallback" data-testid="twin-fallback">2D view: WebGL is not available, so the plan shows the same objects</span>}
          <SceneLegend scale={scale} />
          {s.pending && <span className="twin-pending" role="status">Calculating. The scene shows {s.shown?.runId} until the new run completes.</span>}
        </div>
        <Timeline tl={tl} horizon={tl.maxDay} milestones={milestonesFrom(o.markers, s.locName, r.snapshot.focus_location)} />
        <details className="twin-log">
          <summary>Event log for the {OPTION_NAME[o.id as OptionId].toLowerCase()} plan</summary>
          <EventLog events={o.events} t={tl.t} locName={s.locName} />
        </details>
      </div>

      <aside className="twin-side">
        <Walkthrough step={step} setStep={setStep} r={r} o={o} shortcuts={shortcuts} go={go} setFollow={setFollow} />
        <Controls />
        <Inspection r={r} o={o} frame={frame} site={site} scale={scale} selected={selected} onSelect={onSelect} model={model}
          goInside={(id) => go("facility", id, "overview")} />
      </aside>
    </div>
  );
}

function SceneLegend({ scale }: { scale: Scale }) {
  return (
    <div className="twin-legend" aria-label="Legend">
      {scale === "network" ? <>
        <span><i style={{ background: STATUS_COLOR.delayed }} />Delayed route</span>
        <span><i style={{ background: STATUS_COLOR.transfer }} />Transfer</span>
        <span><i style={{ background: STATUS_COLOR.expedite }} />Expedite</span>
        <span><i className="truck" />Truck in transit</span>
      </> : <>
        <span><StatusGlyph status="waiting" size={11} />Bay waiting</span>
        <span><StatusGlyph status="ready" size={11} />Bay parts-ready</span>
        <span><i style={{ background: STATUS_COLOR.transfer }} />Kit free</span>
        <span><i style={{ background: STATUS_COLOR.ready }} />Kit reserved</span>
        <span><i style={{ background: STATUS_COLOR.delayed }} />Kit earmarked</span>
        <span><i style={{ background: "#7d8a93" }} />Kit protected</span>
      </>}
    </div>
  );
}

/* ---------------------------------------------------------------- walkthrough */

function Walkthrough({ step, setStep, r, o, shortcuts, go, setFollow }: {
  step: number; setStep: (n: number) => void; r: InterviewResult; o: OptionResult;
  shortcuts: Record<"repair" | "donor" | "follow" | "reset", () => void>;
  go: (sc: Scale, st: string | null, key: string, sel?: Selection | null) => void; setFollow: (id: string | null) => void;
}) {
  const s = useScenario();
  const part = partName(s.net, r.snapshot.focus_part);
  const cap = r.donor_capacity;
  const ch = r.donor_capacity_change;
  const firstHelped = focusJobs(r, o).find((j) => o.jobs_ready_earlier.includes(j.id)) ?? focusJobs(r, o).find((j) => j.ready_day !== 0);
  const steps = [
    {
      title: "Start at a waiting repair bay",
      text: firstHelped ? `${firstHelped.id} is booked for day 0 and has no ${part}.` : "Every bay already has its parts.",
      run: () => { s.tl.jump(0); shortcuts.repair(); },
    },
    {
      title: `Select the missing ${part}`,
      text: `Prairie Ridge holds ${r.snapshot.kits_on_hand} ${part}${r.snapshot.kits_on_hand === 1 ? "" : "s"}, and it goes to the first job. ${r.snapshot.delayed_shipment.id} with ${r.snapshot.delayed_shipment.qty} more is late.`,
      run: () => { s.tl.jump(0); go("facility", r.snapshot.focus_location, "shelf", { kind: "shelf", id: "kits" }); },
    },
    {
      title: "Follow it to the donor shelf",
      text: `Cedar Hollow: ${cap.unreserved_on_hand} on the shelf, ${cap.committed_qty} committed to its own jobs, ${cap.protected_qty} protected, so ${cap.feasible_qty} free to move.`,
      run: () => { s.tl.jump(0); shortcuts.donor(); },
    },
    {
      title: "Add a donor repair",
      text: s.inputs.donor_extra_job
        ? ch ? `Added ${ch.added_job} on day ${ch.added_job_day}: free kits fell from ${ch.before_qty} to ${ch.after_qty}.` : "Donor repair added."
        : `Add a Cedar Hollow repair on day 4 and see how many ${part}s stay free.`,
      run: () => { s.tl.jump(0); s.apply({ donor_extra_job: true }); shortcuts.donor(); },
    },
    {
      title: "Watch the shipment and the repairs",
      text: o.id === "wait" ? `The plan is Wait: ${r.snapshot.delayed_shipment.id} lands day ${r.snapshot.delayed_shipment.eta_day}.`
        : o.action.qty > 0 ? `${OPTION_NAME[o.id as OptionId]}: ${o.action.qty} ${part}s, day 0 to day ${o.action.eta_day}. ${o.jobs_ready_earlier.length ? `${listIds(o.jobs_ready_earlier)} get parts sooner.` : ""}`
          : `${OPTION_NAME[o.id as OptionId]} is not possible in this run.`,
      run: () => { shortcuts.follow(); },
    },
  ];
  return (
    <section className="walk" aria-labelledby="walk-title" data-testid="walkthrough">
      <h3 id="walk-title">Walkthrough</h3>
      <ol>
        {steps.map((st, i) => (
          <li key={i} className={i === step ? "on" : i < step ? "done" : ""}>
            <button onClick={() => { setStep(i); setFollow(null); st.run(); }} data-testid={`walk-${i + 1}`} aria-current={i === step ? "step" : undefined}>
              <span className="walk-n tnum">{i + 1}</span>
              <span><b>{st.title}</b><span className="walk-t">{st.text}</span></span>
            </button>
          </li>
        ))}
      </ol>
      {step < steps.length - 1 ? (
        <button className="btn primary" onClick={() => { const n = step + 1; setStep(n); setFollow(null); steps[n].run(); }} data-testid="walk-next">Next: {steps[step + 1].title.toLowerCase()}</button>
      ) : (
        <button className="btn primary" onClick={() => s.setView("forecast")} data-testid="walk-forecast">See the downstream impact</button>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- controls */

/** Range input that commits only when released, so a drag does not start a run per pixel. */
function CommitRange({ label, value, min, max, step = 1, fmt, onCommit, testId }: {
  label: string; value: number; min: number; max: number; step?: number; fmt: (v: number) => string; onCommit: (v: number) => void; testId: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return (
    <label className="ctl-range">
      <span className="ctl-l">{label}<b className="tnum">{fmt(draft)}{draft !== value ? " (release to apply)" : ""}</b></span>
      <input type="range" min={min} max={max} step={step} value={draft} aria-valuetext={fmt(draft)} data-testid={testId}
        onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
    </label>
  );
}

function Controls() {
  const s = useScenario();
  const r = s.shown?.result;
  const rec = r?.ranking.recommended;
  return (
    <section className="ctl" aria-labelledby="ctl-title" data-testid="controls">
      <h3 id="ctl-title">Scenario controls</h3>
      <div className="ctl-row">
        <span className="ctl-l">Recovery option</span>
        <div className="seg seg-full" role="radiogroup" aria-label="Recovery option">
          {OPTION_IDS.map((id) => (
            <button key={id} role="radio" aria-checked={s.option === id} onClick={() => s.setOption(id)} data-testid={`ctl-option-${id}`}>
              {OPTION_NAME[id]}{rec === id ? <span className="seg-note">ranks first</span> : null}
            </button>
          ))}
        </div>
      </div>
      <CommitRange label="Kit shipment delay" value={s.inputs.delay_days} min={0} max={10} fmt={(v) => `${v} ${v === 1 ? "day" : "days"}`}
        onCommit={(v) => s.apply({ delay_days: v })} testId="ctl-delay" />
      <label className="ctl-switch">
        <input type="checkbox" role="switch" checked={s.inputs.donor_extra_job} onChange={(e) => s.apply({ donor_extra_job: e.target.checked })} data-testid="ctl-donor" />
        <span><b>Donor repair at Cedar Hollow</b><span className="ctl-sub">Adds CDH-J3 on day 4, which needs one kit</span></span>
      </label>
      <label className="ctl-select">
        <span className="ctl-l">Walk-in demand</span>
        <select value={s.inputs.demand_extra_jobs} onChange={(e) => s.apply({ demand_extra_jobs: Number(e.target.value) })} data-testid="ctl-walkins">
          {[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n === 0 ? "No extra jobs" : `${n} extra ${n === 1 ? "job" : "jobs"} on day 1`}</option>)}
        </select>
      </label>
      <CommitRange label="Cost of one waiting job-day" value={s.inputs.job_day_cost} min={0} max={40} fmt={(v) => money(v)}
        onCommit={(v) => s.apply({ job_day_cost: v })} testId="ctl-cost" />
      <details className="ctl-more">
        <summary>Lead times</summary>
        <CommitRange label="Transfer lead time" value={s.inputs.transfer_lead_days ?? r?.inputs.transfer_lead_days ?? 1} min={1} max={6}
          fmt={(v) => `${v} ${v === 1 ? "day" : "days"}`} onCommit={(v) => s.apply({ transfer_lead_days: v === (OPENING.transfer_lead_days ?? 1) ? null : v })} testId="ctl-tlead" />
        <CommitRange label="Expedite lead time" value={s.inputs.expedite_lead_days ?? r?.inputs.expedite_lead_days ?? 1} min={1} max={6}
          fmt={(v) => `${v} ${v === 1 ? "day" : "days"}`} onCommit={(v) => s.apply({ expedite_lead_days: v === (OPENING.expedite_lead_days ?? 1) ? null : v })} testId="ctl-elead" />
        <p className="ctl-sub">The network quotes 1 day for both. Slower values add days to that route; faster is not offered.</p>
      </details>
    </section>
  );
}

/* ---------------------------------------------------------------- inspection */

function Inspection({ r, o, frame, site, scale, selected, onSelect, model, goInside }: {
  r: InterviewResult; o: OptionResult; frame: Frame; site: string; scale: Scale; selected: Selection | null;
  onSelect: (s: Selection | null) => void; model: TwinModel; goInside: (id: string) => void;
}) {
  const s = useScenario();
  const part = partName(s.net, r.snapshot.focus_part);
  const day = s.tl.day;
  const body = (() => {
    if (!selected) return <p className="small muted">Select a bay, a shelf, a truck, or a building in the scene or in the list below.</p>;
    if (selected.kind === "bay") {
      const j = o.jobs.find((x) => x.id === selected.id);
      if (!j) return null;
      const st = frame.jobs[j.id]?.status ?? "scheduled";
      const base = s.baseOpt?.jobs.find((x) => x.id === j.id);
      return (
        <dl className="insp-dl" data-testid="insp-bay">
          <dt>Job</dt><dd>{j.id}, {j.label}</dd>
          <dt>Today (day {day})</dt><dd>{st === "ready" ? "All parts reserved" : st === "open" ? "Waiting for parts" : st === "completed" ? "Repair done" : "Not yet requested"}</dd>
          <dt>Need date</dt><dd>day {j.need_day}</dd>
          <dt>Parts ready</dt><dd data-testid="insp-ready">{j.ready_day === null ? "Still waiting at end of run" : `day ${j.ready_day}`}</dd>
          <dt>Reserved</dt><dd>{Object.entries(j.reservation).map(([p, q]) => `${q} ${partName(s.net, p)}`).join(", ") || "nothing yet"}</dd>
          {base && <><dt>Baseline</dt><dd>{base.ready_day === null ? "still waiting" : `ready day ${base.ready_day}`}</dd></>}
        </dl>
      );
    }
    if (selected.kind === "shelf") {
      const k = kitsAt(r, o, frame, site);
      const donor = site === r.snapshot.donor_location;
      return (
        <dl className="insp-dl" data-testid="insp-shelf">
          <dt>Bin</dt><dd>{part}s, {s.locName(site)}, close of day {day}</dd>
          <dt>Free</dt><dd className="tnum" data-testid="insp-free">{k.split.free}</dd>
          <dt>Reserved</dt><dd className="tnum">{k.split.reserved}{k.reservedFor.length ? ` for ${listIds(k.reservedFor)}` : ""}</dd>
          {donor && <><dt>Earmarked</dt><dd className="tnum">{k.split.earmarked}{k.earmarkedFor.length ? ` for ${listIds(k.earmarkedFor)}` : ""}</dd></>}
          {donor && <><dt>Protected</dt><dd className="tnum">{k.split.protected}</dd></>}
          <dt>Inbound</dt><dd className="tnum">{k.split.inbound}</dd>
          {donor && <><dt>Free to transfer on day 0</dt><dd className="tnum" data-testid="insp-transferable"><b>{r.donor_capacity.feasible_qty}</b> = {r.donor_capacity.formula}</dd></>}
          {site === "DC-TRN" && <><dt>Shown</dt><dd>first {KIT_CAP} boxes; the count above is exact</dd></>}
        </dl>
      );
    }
    if (selected.kind === "actuators") {
      const p = frame.locations[site]?.parts["ACT-DR"];
      return <dl className="insp-dl"><dt>Bin</dt><dd>Door actuators, {s.locName(site)}</dd><dt>Free</dt><dd>{p?.on_hand ?? 0}</dd><dt>Reserved</dt><dd>{p?.reserved ?? 0}</dd><dt>Inbound</dt><dd>{p?.inbound ?? 0}</dd></dl>;
    }
    if (selected.kind === "shipment" || selected.kind === "dock") {
      const sh = o.frames.flatMap((f) => f.shipments).find((x) => x.id === selected.id);
      if (!sh) return <p className="small">No shipment at the dock today.</p>;
      return (
        <dl className="insp-dl" data-testid="insp-shipment">
          <dt>Shipment</dt><dd>{sh.id}, {sh.mode}{sh.delayed ? ", delayed" : ""}</dd>
          <dt>Kits</dt><dd className="tnum" data-testid="insp-qty">{sh.qty}</dd>
          <dt>Route</dt><dd>{s.locName(sh.source)} to {s.locName(sh.destination)}</dd>
          <dt>Dispatched</dt><dd>day {sh.dispatch_day}</dd>
          <dt>Arrives</dt><dd>day {sh.eta_day}{sh.id === r.snapshot.delayed_shipment.id ? ` (planned day ${r.snapshot.delayed_shipment.original_eta_day})` : ""}</dd>
        </dl>
      );
    }
    if (selected.kind === "staging") return <p className="small">{model.staged ? `${model.staged} ${part}s staged to leave today.` : "Nothing leaves this building today."}</p>;
    if (selected.kind === "site") {
      const f = frame.locations[selected.id];
      return (
        <div data-testid="insp-site">
          <table className="cmp compact">
            <thead><tr><th scope="col">{s.locName(selected.id)}</th><th scope="col">Free</th><th scope="col">Reserved</th><th scope="col">Inbound</th></tr></thead>
            <tbody>{Object.entries(f?.parts ?? {}).map(([p, v]) => <tr key={p}><th scope="row">{partName(s.net, p, false)}</th><td className="tnum">{v.on_hand}</td><td className="tnum">{v.reserved}</td><td className="tnum">{v.inbound}</td></tr>)}</tbody>
          </table>
          <button className="btn" onClick={() => goInside(selected.id)} data-testid="go-inside">Go inside</button>
        </div>
      );
    }
    return null;
  })();
  const objects: { sel: Selection; label: string }[] = scale === "network"
    ? [...model.sites.map((x) => ({ sel: { kind: "site" as const, id: x.id }, label: x.name })),
      ...model.trucks.filter((t) => s.tl.t >= t.dispatch && s.tl.t < t.eta).map((t) => ({ sel: { kind: "shipment" as const, id: t.id }, label: `Truck ${t.id}` }))]
    : [{ sel: { kind: "shelf", id: "kits" }, label: `${part} bin` }, { sel: { kind: "actuators", id: "actuators" }, label: "Actuator bin" },
      ...model.bays.map((b) => ({ sel: { kind: "bay" as const, id: b.id }, label: b.id })),
      { sel: { kind: "staging", id: "staging" }, label: "Dispatch staging" },
      ...(model.docked ? [{ sel: { kind: "dock" as const, id: model.docked.id }, label: `Dock: ${model.docked.id}` }] : [])];
  return (
    <section className="insp" aria-labelledby="insp-title" data-testid="inspection">
      <h3 id="insp-title">Inspect</h3>
      {body}
      <div className="insp-objects" role="group" aria-label="Objects in view">
        {objects.map((x) => (
          <button key={`${x.sel.kind}${x.sel.id}`} className="chip" aria-pressed={selected?.kind === x.sel.kind && selected.id === x.sel.id}
            onClick={() => onSelect(x.sel)} data-testid={`obj-${x.sel.kind}-${x.sel.id}`}>{x.label}</button>
        ))}
      </div>
    </section>
  );
}
