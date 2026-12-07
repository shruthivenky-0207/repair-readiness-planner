import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, useLatest } from "../api/client";
import type { Envelope, InterviewResult, Network, OptionResult } from "../api/types";
import { shortName } from "../lib/format";
import { setParams, setViewParams, type ViewId } from "../lib/links";
import { useTimeline, type TimelineState } from "../scene/Stage";

/*
 * One scenario shared by Leadership, Planner, Digital Twin, and Forecast & Impact.
 *
 * Inputs change only through `apply`, which starts one simulator run. The displayed result is always a
 * completed run, tagged with the inputs that produced it; while a newer run is pending the views keep showing
 * the last completed one and the header names both. Requests go through a latest-wins loader, so a slow older
 * response can never replace a newer one. The provider lives above the tabs, so switching views keeps the run,
 * the plan, the playhead, the selected job, and the pinned baseline.
 */

export type OptionId = OptionResult["id"];
export const OPTION_IDS: OptionId[] = ["wait", "transfer", "expedite"];
export const OPTION_NAME: Record<OptionId, string> = { wait: "Wait", transfer: "Transfer", expedite: "Expedite" };

export interface Inputs {
  delay_days: number;
  donor_extra_job: boolean;
  demand_extra_jobs: number;
  job_day_cost: number;
  /** null keeps the network route's lead time. */
  transfer_lead_days: number | null;
  expedite_lead_days: number | null;
}

export const OPENING: Inputs = {
  delay_days: 5, donor_extra_job: false, demand_extra_jobs: 0, job_day_cost: 15, transfer_lead_days: null, expedite_lead_days: null,
};

export interface Baseline {
  inputs: Inputs;
  option: OptionId;
  /** Opening scenario, or the run that was pinned. */
  pinnedRun: string | null;
}
export const OPENING_BASELINE: Baseline = { inputs: OPENING, option: "wait", pinnedRun: null };

export type TwinTargetKind = "network" | "bay" | "shelf" | "donor" | "shipment" | "dc";
export interface TwinTarget { kind: TwinTargetKind; id?: string; nonce: number }

export interface Shown { inputs: Inputs; result: InterviewResult; runId: string }

const keyOf = (i: Inputs) =>
  [i.delay_days, i.donor_extra_job ? 1 : 0, i.demand_extra_jobs, i.job_day_cost, i.transfer_lead_days ?? "x", i.expedite_lead_days ?? "x"].join("-");
export const sameInputs = (a: Inputs, b: Inputs) => keyOf(a) === keyOf(b);
function fromKey(k: string): Inputs {
  const [d, don, w, c, tl, el] = k.split("-");
  return {
    delay_days: +d, donor_extra_job: don === "1", demand_extra_jobs: +w, job_day_cost: +c,
    transfer_lead_days: tl === "x" ? null : +tl, expedite_lead_days: el === "x" ? null : +el,
  };
}

/** Plain-language list of what differs between two input sets. */
export function inputChanges(from: Inputs, to: Inputs): string[] {
  const out: string[] = [];
  if (from.delay_days !== to.delay_days) out.push(`kit shipment delay ${from.delay_days} to ${to.delay_days} days`);
  if (from.donor_extra_job !== to.donor_extra_job) out.push(to.donor_extra_job ? "donor repair added at Cedar Hollow" : "donor repair removed");
  if (from.demand_extra_jobs !== to.demand_extra_jobs) out.push(`walk-in jobs ${from.demand_extra_jobs} to ${to.demand_extra_jobs}`);
  if (from.job_day_cost !== to.job_day_cost) out.push(`waiting job-day cost $${from.job_day_cost} to $${to.job_day_cost}`);
  if (from.transfer_lead_days !== to.transfer_lead_days) out.push(`transfer lead time ${to.transfer_lead_days ?? "default"}${to.transfer_lead_days ? " days" : ""}`);
  if (from.expedite_lead_days !== to.expedite_lead_days) out.push(`expedite lead time ${to.expedite_lead_days ?? "default"}${to.expedite_lead_days ? " days" : ""}`);
  return out;
}

/* ---------------------------------------------------------------- persistence */

const STORE = "rrp.scenario.v1";
interface Saved { inputs: Inputs; option: OptionId | null; baseline: Baseline; day: number | null; job: string | null }

function clampInt(v: string | null, lo: number, hi: number): number | null {
  if (v === null || v === "" || !Number.isFinite(Number(v))) return null;
  return Math.max(lo, Math.min(hi, Math.round(Number(v))));
}
function parseOption(v: string | null): OptionId | null {
  return v === "wait" || v === "transfer" || v === "expedite" ? v : null;
}
function encodeBaseline(b: Baseline): string | null {
  if (sameInputs(b.inputs, OPENING) && b.option === "wait" && !b.pinnedRun) return null;
  return `${keyOf(b.inputs)}.${b.option}${b.pinnedRun ? `.${b.pinnedRun}` : ""}`;
}
function decodeBaseline(v: string | null): Baseline | null {
  if (!v) return null;
  const [k, o, run] = v.split(".");
  const opt = parseOption(o);
  if (!k || !opt || k.split("-").length !== 6) return null;
  const inputs = fromKey(k);
  if (Object.values(inputs).some((x) => typeof x === "number" && !Number.isFinite(x))) return null;
  return { inputs, option: opt, pinnedRun: run ?? null };
}

/** The address wins (a shared link); otherwise the tab's saved state; otherwise the opening scenario. */
function initialState(): Saved {
  const q = new URLSearchParams(window.location.search);
  const has = ["delay", "donor", "walkins", "cost", "tlead", "elead", "option", "day", "job", "base"].some((k) => q.has(k));
  let saved: Partial<Saved> = {};
  try { saved = JSON.parse(sessionStorage.getItem(STORE) ?? "{}"); } catch { saved = {}; }
  if (!has) {
    return {
      inputs: { ...OPENING, ...(saved.inputs ?? {}) }, option: saved.option ?? null,
      baseline: saved.baseline ?? OPENING_BASELINE, day: saved.day ?? null, job: saved.job ?? null,
    };
  }
  return {
    inputs: {
      delay_days: clampInt(q.get("delay"), 0, 20) ?? OPENING.delay_days,
      donor_extra_job: q.get("donor") === "1",
      demand_extra_jobs: clampInt(q.get("walkins"), 0, 3) ?? 0,
      job_day_cost: q.has("cost") && Number.isFinite(Number(q.get("cost"))) ? Math.max(0, Math.min(200, Number(q.get("cost")))) : OPENING.job_day_cost,
      transfer_lead_days: clampInt(q.get("tlead"), 1, 10),
      expedite_lead_days: clampInt(q.get("elead"), 1, 10),
    },
    option: parseOption(q.get("option")),
    baseline: decodeBaseline(q.get("base")) ?? OPENING_BASELINE,
    day: clampInt(q.get("day"), 0, 60),
    job: q.get("job"),
  };
}

/* ---------------------------------------------------------------- context */

interface ScenarioCtx {
  net: Network;
  view: ViewId;
  setView: (v: ViewId) => void;
  reducedMotion: boolean;
  /** Latest requested inputs. */
  inputs: Inputs;
  /** The completed run every view draws, or null before the first run finishes. */
  shown: Shown | null;
  /** Inputs requested but not yet shown. */
  pending: Inputs | null;
  error: string | null;
  retry: () => void;
  apply: (change: Partial<Inputs>) => void;
  resetScenario: () => void;
  optionChoice: OptionId | null;
  option: OptionId;
  setOption: (o: OptionId | null) => void;
  opt: OptionResult | null;
  baseline: Baseline;
  baseResult: InterviewResult | null;
  baseRunId: string | null;
  baseOpt: OptionResult | null;
  baseLoading: boolean;
  pinBaseline: () => void;
  resetBaseline: () => void;
  setBaselineOption: (o: OptionId) => void;
  tl: TimelineState;
  job: string | null;
  setJob: (id: string | null) => void;
  target: TwinTarget;
  /** Open the Digital Twin on a facility, shelf, bay, or shipment, optionally at a day. */
  inspect: (kind: TwinTargetKind, id?: string, day?: number) => void;
  locName: (id: string) => string;
}

const Ctx = createContext<ScenarioCtx | null>(null);

export function useScenario(): ScenarioCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useScenario outside ScenarioProvider");
  return c;
}

const runFn = (i: Inputs) => (signal: AbortSignal) =>
  api.post<Envelope<InterviewResult>>("/api/scenarios/interview/run", {
    delay_days: i.delay_days, donor_extra_job: i.donor_extra_job, demand_extra_jobs: i.demand_extra_jobs,
    job_day_cost: i.job_day_cost, transfer_lead_days: i.transfer_lead_days, expedite_lead_days: i.expedite_lead_days,
  }, signal);

export function ScenarioProvider({ net, view, setView, reducedMotion, children }: {
  net: Network; view: ViewId; setView: (v: ViewId) => void; reducedMotion: boolean; children: ReactNode;
}) {
  const init = useMemo(initialState, []);
  const res = useLatest<Envelope<InterviewResult>>();
  const base = useLatest<Envelope<InterviewResult>>();
  const [inputs, setInputs] = useState<Inputs>(init.inputs);
  const [optionChoice, setOptionChoice] = useState<OptionId | null>(init.option);
  const [baseline, setBaseline] = useState<Baseline>(init.baseline);
  const [job, setJobRaw] = useState<string | null>(init.job);
  const [target, setTarget] = useState<TwinTarget>({ kind: init.job ? "bay" : "network", id: init.job ?? undefined, nonce: 0 });

  const shown: Shown | null = useMemo(
    () => (res.data && res.key ? { inputs: fromKey(res.key), result: res.data.result, runId: res.data.run.run_id } : null),
    [res.data, res.key],
  );
  const pending = res.loading && (!shown || !sameInputs(shown.inputs, inputs)) ? inputs : null;
  const horizon = shown ? shown.result.inputs.horizon_days - 1 : 9;
  const tl = useTimeline(horizon, reducedMotion);
  const restoredDay = useRef(false);

  const inputsRef = useRef(inputs);
  const apply = useCallback((change: Partial<Inputs>) => {
    const prev = inputsRef.current;
    const next = { ...prev, ...change };
    if (sameInputs(prev, next) && res.data) return;
    inputsRef.current = next;
    setInputs(next);
    res.run(keyOf(next), runFn(next));
  }, [res]);

  // first run: the linked, saved, or opening scenario
  useEffect(() => {
    res.run(keyOf(init.inputs), runFn(init.inputs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (shown && !restoredDay.current) { restoredDay.current = true; tl.jump(Math.min(init.day ?? shown.result.deadline.day, horizon)); }
  }, [shown, init.day, horizon, tl]);

  // the baseline run: reuse the shown run when the inputs match, otherwise run the baseline inputs once
  const baseMatchesShown = !!shown && sameInputs(shown.inputs, baseline.inputs);
  useEffect(() => {
    if (baseMatchesShown) return;
    const k = keyOf(baseline.inputs);
    if (base.key === k && base.data) return;
    base.run(k, runFn(baseline.inputs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baselineKey(baseline), baseMatchesShown]);
  const baseResult = baseMatchesShown ? shown!.result : base.key === keyOf(baseline.inputs) ? base.data?.result ?? null : null;
  const baseRunId = baseline.pinnedRun ?? (baseMatchesShown ? shown!.runId : base.key === keyOf(baseline.inputs) ? base.data?.run.run_id ?? null : null);
  const baseOpt = baseResult?.options.find((o) => o.id === baseline.option) ?? null;

  const option: OptionId = optionChoice ?? ((shown?.result.ranking.recommended as OptionId | undefined) ?? "transfer");
  const opt = shown?.result.options.find((o) => o.id === option) ?? null;

  const setOption = useCallback((o: OptionId | null) => setOptionChoice(o), []);
  const setJob = useCallback((id: string | null) => setJobRaw(id), []);
  const pinBaseline = useCallback(() => {
    if (!shown) return;
    setBaseline({ inputs: shown.inputs, option, pinnedRun: shown.runId });
  }, [shown, option]);
  const resetBaseline = useCallback(() => setBaseline(OPENING_BASELINE), []);
  const setBaselineOption = useCallback((o: OptionId) => setBaseline((b) => ({ ...b, option: o })), []);
  const resetScenario = useCallback(() => {
    setOptionChoice(null);
    setJobRaw(null);
    tl.reset();
    apply(OPENING);
  }, [apply, tl]);

  const inspect = useCallback((kind: TwinTargetKind, id?: string, day?: number) => {
    setTarget((t) => ({ kind, id, nonce: t.nonce + 1 }));
    if (kind === "bay" && id) setJobRaw(id);
    if (day !== undefined) tl.jump(day);
    setView("twin");
  }, [setView, tl]);

  const locName = useCallback((id: string) => shortName(net.locations.find((l) => l.id === id)?.name ?? id), [net]);

  // persist: the tab's session and the address (a copied link reopens the same scenario, plan, day, and job)
  useEffect(() => {
    const s: Saved = { inputs, option: optionChoice, baseline, day: restoredDay.current ? tl.day : init.day, job };
    sessionStorage.setItem(STORE, JSON.stringify(s));
    setParams({
      delay: inputs.delay_days, donor: inputs.donor_extra_job ? 1 : 0, walkins: inputs.demand_extra_jobs || null,
      cost: inputs.job_day_cost, tlead: inputs.transfer_lead_days, elead: inputs.expedite_lead_days,
      option: optionChoice, day: restoredDay.current ? tl.day : init.day, job, base: encodeBaseline(baseline),
    });
  }, [inputs, optionChoice, baseline, tl.day, job, view]);

  const value: ScenarioCtx = {
    net, view, setView, reducedMotion, inputs, shown, pending, error: res.error, retry: res.retry, apply, resetScenario,
    optionChoice, option, setOption, opt,
    baseline, baseResult, baseRunId, baseOpt, baseLoading: !baseResult && !baseMatchesShown && base.loading,
    pinBaseline, resetBaseline, setBaselineOption,
    tl, job, setJob, target, inspect, locName,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const baselineKey = (b: Baseline) => `${keyOf(b.inputs)}.${b.option}`;

export { setViewParams };
