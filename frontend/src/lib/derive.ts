import type { InterviewResult, Network, OptionResult } from "../api/types";
import { OPTION_NAME, type OptionId } from "../state/scenario";

/*
 * Plain derivations from simulator output, shared by all four views so a number reads the same everywhere.
 * Nothing here models anything: every value is counted from the recorded jobs, frames, and actions.
 */

export type Job = OptionResult["jobs"][number];

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const word = (n: number) => WORDS[n] ?? String(n);
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const lcFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function partName(net: Network, id: string, lower = true): string {
  const n = net.parts.find((p) => p.id === id)?.name ?? id;
  const short = n.replace(/^Actuator /, "");
  return lower ? short.toLowerCase() : short;
}

export const focusJobs = (r: InterviewResult, o: OptionResult): Job[] => o.jobs.filter((j) => j.location === r.snapshot.focus_location);
export const donorJobs = (r: InterviewResult, o: OptionResult): Job[] => o.jobs.filter((j) => j.location === r.snapshot.donor_location);

export const isReadyBy = (j: Job, day: number) => j.ready_day !== null && j.ready_day <= day;
export const readyBy = (r: InterviewResult, o: OptionResult, day: number) => focusJobs(r, o).filter((j) => isReadyBy(j, day)).length;

/** Day every service-center job has all parts, or null if one is still waiting at the end of the run. */
export function recoveryDay(r: InterviewResult, o: OptionResult): number | null {
  const js = focusJobs(r, o);
  if (js.some((j) => j.ready_day === null)) return null;
  return Math.max(0, ...js.map((j) => j.ready_day as number));
}

/** Jobs present in both runs that get all parts sooner in `cur` than in `base`. */
export function soonerJobs(r: InterviewResult, cur: OptionResult, br: InterviewResult, base: OptionResult): string[] {
  const b = new Map(focusJobs(br, base).map((j) => [j.id, j.ready_day]));
  return focusJobs(r, cur)
    .filter((j) => b.has(j.id) && j.ready_day !== null && (b.get(j.id) === null || j.ready_day < (b.get(j.id) as number)))
    .map((j) => j.id);
}
export function laterJobs(r: InterviewResult, cur: OptionResult, br: InterviewResult, base: OptionResult): string[] {
  return soonerJobs(br, base, r, cur);
}

export function listIds(ids: string[]): string {
  if (ids.length <= 1) return ids.join("");
  return `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;
}

/** Shipment the option itself dispatches (not the delayed snapshot shipment). */
export function actionShipment(o: OptionResult) {
  if (o.id === "wait" || o.action.qty <= 0) return null;
  const f = o.frames.find((fr) => fr.shipments.some((s) => s.mode === (o.id === "transfer" ? "transfer" : "expedite")));
  return f?.shipments.find((s) => s.mode === (o.id === "transfer" ? "transfer" : "expedite")) ?? null;
}

export function sourceOf(r: InterviewResult, o: OptionResult): string | null {
  return o.action.source ?? (o.id === "transfer" ? r.snapshot.donor_location : null);
}

/** "One missing part is holding up five repairs." */
export function headline(r: InterviewResult): { title: string; sub: string } {
  const wait = r.options.find((o) => o.id === "wait")!;
  const js = focusJobs(r, wait);
  const blocked = js.filter((j) => !isReadyBy(j, 0)).length;
  const s = r.snapshot.delayed_shipment;
  if (blocked === 0) return { title: "Every repair has its parts today.", sub: `All ${js.length} jobs at the service center are parts-ready.` };
  return {
    title: `${cap(word(1))} missing part is holding up ${word(blocked)} ${blocked === 1 ? "repair" : "repairs"}.`,
    sub: `${s.id} with ${s.qty} mounting kits is ${s.delay_days} ${s.delay_days === 1 ? "day" : "days"} late and now lands on day ${s.eta_day}. ${js.length - blocked} of ${js.length} jobs have all parts today.`,
  };
}

/** One sentence with the action, quantity, source, and outcome. */
export function decisionSentence(r: InterviewResult, o: OptionResult, net: Network, locName: (id: string) => string): string {
  const part = partName(net, r.snapshot.focus_part);
  const js = focusJobs(r, o);
  const d = r.deadline.day;
  const by = readyBy(r, o, d);
  const rec = recoveryDay(r, o);
  const tail = rec === null ? "some jobs are still waiting at the end of the run" : rec <= d ? `every job has all parts by day ${rec}` : `the rest by day ${rec}`;
  if (o.id === "wait" || o.action.qty <= 0) {
    return `Wait for ${r.snapshot.delayed_shipment.id}: ${by} of ${js.length} jobs have all parts by day ${d}, ${tail}.`;
  }
  const verb = o.id === "transfer" ? "Transfer" : "Expedite";
  return `${verb} ${o.action.qty} ${part}${o.action.qty === 1 ? "" : "s"} from ${locName(sourceOf(r, o) ?? "")} today: ${by} of ${js.length} jobs have all parts by day ${o.action.eta_day ?? d}, ${tail}.`;
}

export interface QueueRow {
  id: OptionId;
  rank: number;
  title: string;
  qty: number;
  from: string | null;
  to: string;
  dispatchDay: number | null;
  arriveDay: number | null;
  helps: string[];
  freight: number;
  score: number;
  feasible: boolean;
  why: string;
}

/** Recovery actions ranked by modeled decision cost, lowest first. */
export function actionQueue(r: InterviewResult, net: Network, locName: (id: string) => string): QueueRow[] {
  const part = partName(net, r.snapshot.focus_part);
  return r.ranking.order.map((id, i) => {
    const o = r.options.find((x) => x.id === id)!;
    const sh = actionShipment(o);
    const feasible = o.id === "wait" || o.action.qty > 0;
    const src = sourceOf(r, o);
    const title = o.id === "wait"
      ? `Hold for ${r.snapshot.delayed_shipment.id}, ${r.snapshot.delayed_shipment.qty} ${part}s landing day ${r.snapshot.delayed_shipment.eta_day}`
      : feasible
        ? `${o.id === "transfer" ? "Move" : "Order"} ${o.action.qty} ${part}${o.action.qty === 1 ? "" : "s"} from ${locName(src ?? "")}`
        : `${OPTION_NAME[o.id]} not possible: ${o.action.reason}`;
    return {
      id: o.id as OptionId, rank: i + 1, title, qty: o.action.qty, from: src, to: r.snapshot.focus_location,
      dispatchDay: sh ? sh.dispatch_day : null, arriveDay: sh ? sh.eta_day : o.id === "wait" ? r.snapshot.delayed_shipment.eta_day : null,
      helps: o.jobs_ready_earlier, freight: o.metrics.freight, score: o.score, feasible, why: o.action.reason,
    };
  });
}

export interface TraceStep { label: string; from: string; to: string }

/**
 * The first downstream change from the baseline inputs to the current inputs, for the same plan: the input that
 * changed, what it did to donor capacity and the shipment, and the first day the number of ready jobs moved.
 */
export function changeTrace(base: InterviewResult, cur: InterviewResult, option: OptionId, inputLabels: string[]): TraceStep[] {
  const bo = base.options.find((o) => o.id === option)!;
  const co = cur.options.find((o) => o.id === option)!;
  const steps: TraceStep[] = [];
  if (inputLabels.length) steps.push({ label: "Input", from: "baseline", to: inputLabels.join("; ") });
  const bc = base.donor_capacity, cc = cur.donor_capacity;
  if (bc.committed_qty !== cc.committed_qty) steps.push({ label: "Kits committed to Cedar Hollow jobs", from: String(bc.committed_qty), to: String(cc.committed_qty) });
  if (bc.feasible_qty !== cc.feasible_qty) steps.push({ label: "Kits free to transfer", from: String(bc.feasible_qty), to: String(cc.feasible_qty) });
  if (bo.action.qty !== co.action.qty || bo.action.eta_day !== co.action.eta_day) {
    const t = (o: OptionResult) => (o.id === "wait" ? "no shipment" : `${o.action.qty} kits${o.action.eta_day !== null ? `, arriving day ${o.action.eta_day}` : ""}`);
    steps.push({ label: `${OPTION_NAME[option]} shipment`, from: t(bo), to: t(co) });
  }
  const horizon = Math.max(bo.frames.length, co.frames.length);
  for (let d = 0; d < horizon; d++) {
    const a = readyBy(base, bo, d), b = readyBy(cur, co, d);
    if (a !== b) {
      steps.push({ label: `Jobs with all parts on day ${d}`, from: String(a), to: String(b) });
      break;
    }
  }
  if (bo.metrics.job_days_waiting !== co.metrics.job_days_waiting) {
    steps.push({ label: "Waiting job-days", from: String(bo.metrics.job_days_waiting), to: String(co.metrics.job_days_waiting) });
  }
  return steps;
}

/** First day the two runs differ in jobs ready, or null. */
export function firstReadyDifference(base: InterviewResult, bo: OptionResult, cur: InterviewResult, co: OptionResult): number | null {
  const n = Math.max(bo.frames.length, co.frames.length);
  for (let d = 0; d < n; d++) if (readyBy(base, bo, d) !== readyBy(cur, co, d)) return d;
  return null;
}

/** Status of one job on one day, from the recorded frame. */
export type JobStatus = "ready" | "waiting" | "booked" | "done";
export function jobStatus(o: OptionResult, id: string, day: number): JobStatus {
  const f = o.frames[Math.min(day, o.frames.length - 1)];
  const s = f.jobs[id]?.status;
  return s === "completed" ? "done" : s === "ready" ? "ready" : s === "open" ? "waiting" : "booked";
}
