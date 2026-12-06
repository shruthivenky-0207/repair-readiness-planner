import type { InterviewResult, OptionResult } from "../api/types";
import { money } from "../lib/format";
import { Def } from "../lib/kpi";
import { OPTION_NAME } from "./LabPanels";

/**
 * The Lab's decision area. Every sentence is generated from the live run: the option results, the donor
 * capacity breakdown, and the pairwise comparison the backend returns (rrp.simulation.scenario).
 */
type OptionId = OptionResult["id"];

export const optionById = (r: InterviewResult, id: string) => r.options.find((o) => o.id === id)!;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const listIds = (ids: string[]) =>
  ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`;
const cost$ = (v: number) => money(v, Number.isInteger(v) ? 0 : 2);

/** "PRR-J5 and PRR-J6 wait until day 7", grouped by the day each job finally gets parts. */
export function laterJobsText(missing: { id: string; ready_day: number | null }[]): string {
  const by = new Map<number | null, string[]>();
  for (const m of missing) by.set(m.ready_day, [...(by.get(m.ready_day) ?? []), m.id]);
  return [...by.entries()]
    .sort((a, b) => (a[0] ?? 1e9) - (b[0] ?? 1e9))
    .map(([d, ids]) => `${listIds(ids)} ${d === null ? "still lack parts at the end of the run" : `wait until day ${d}`}`)
    .join("; ");
}

export function actionText(r: InterviewResult, o: OptionResult, locName: (id: string) => string): string {
  const d = r.snapshot.delayed_shipment;
  if (o.id === "wait") return `No new shipment. ${d.id} arrives day ${d.eta_day}`;
  if (!o.action.qty) return o.id === "transfer" ? `Not feasible: ${locName(r.donor_capacity.donor)} can spare 0 kits` : "Not feasible";
  return `${o.action.qty} kits from ${locName(o.action.source ?? "")}`;
}

export function SituationStrip({ result, locName, stale }: { result: InterviewResult; locName: (id: string) => string; stale: boolean }) {
  const s = result.snapshot;
  const d = s.delayed_shipment;
  const blocked = s.focus_jobs - s.jobs_parts_ready_day0;
  return (
    <div className="ld-situation" style={{ opacity: stale ? 0.6 : 1 }} aria-label="Situation on day 0">
      <div className="ld-sit late" data-testid="status-late">
        <span className="k">What happened</span>
        <b>{d.id} is {d.delay_days ? plural(d.delay_days, "day") + " late" : "on time"}</b>
        <span>{d.qty} mounting kits from Trinity DC to {locName(s.focus_location)}: due day {d.original_eta_day}, now day {d.eta_day}.</span>
      </div>
      <div className="ld-sit short" data-testid="status-missing">
        <span className="k">Blocked today</span>
        <b>{blocked} of {s.focus_jobs} jobs missing parts</b>
        <span>{s.actuators_on_hand} actuators but {plural(s.kits_on_hand, "kit")} on the shelf, so {s.jobs_parts_ready_day0} of {s.focus_jobs} {s.jobs_parts_ready_day0 === 1 ? "is" : "are"} parts-ready.</span>
      </div>
      <div className="ld-sit act" data-testid="status-deadline">
        <span className="k">Decide by</span>
        <b>Day 0, for kits by day {result.deadline.day}</b>
        <span>Day {result.deadline.day} is the {result.deadline.basis}.</span>
      </div>
    </div>
  );
}

export function RecommendationCard({ result, locName }: { result: InterviewResult; locName: (id: string) => string }) {
  const s = result.snapshot;
  const rec = optionById(result, result.ranking.recommended);
  const cap = result.donor_capacity;
  const bd = rec.by_deadline;
  const tied = (result.ranking.tied ?? []).filter((t) => t !== rec.id);
  const head = rec.id === "wait" ? `Wait for ${s.delayed_shipment.id}.`
    : `${OPTION_NAME[rec.id]} ${rec.action.qty} kits from ${locName(rec.action.source ?? "")}.`;
  const verb = rec.id === "wait" ? "Waiting leaves" : `The ${rec.id === "transfer" ? "transfer" : "expedite"} gets`;
  return (
    <section className="ld-rec" style={{ borderLeftColor: `var(--${rec.id === "wait" ? "line-strong" : rec.id})` }} data-testid="recommendation-card" aria-label="Recommendation">
      <span className="ld-rec-k">Recommended action{tied.length ? `, tied with ${tied.map((t) => OPTION_NAME[t as OptionId]).join(" and ")}` : ""}</span>
      <h2 data-testid="rec-headline">{head}</h2>
      <p data-testid="rec-today">{locName(s.focus_location)} has {s.jobs_parts_ready_day0} of {s.focus_jobs} jobs parts-ready today.</p>
      <p data-testid="rec-effect">
        {verb} <b>{bd.ready} of {bd.of}</b> parts-ready by day {bd.day}
        {bd.missing ? <>; {laterJobsText(bd.missing_jobs)}.</> : <>, every job in the group.</>}
      </p>
      <p data-testid="rec-donor">
        {locName(cap.donor)}: {cap.unreserved_on_hand} unreserved, {cap.committed_qty} committed in the window, {cap.protected_qty} protected,
        so {plural(cap.feasible_qty, "kit")} transferable.
        {rec.id === "transfer" && (rec.donor_job_days_added_vs_wait > 0
          ? <> The transfer delays {plural(rec.donor_jobs_delayed_vs_wait.length, "Cedar Hollow job")} by {plural(rec.donor_job_days_added_vs_wait, "waiting job-day")}, charged in the cost.</>
          : <> Its own jobs stay on schedule.</>)}
      </p>
      <p className="ld-rec-why small" data-testid="recommendation">{result.ranking.reason.split(/(?<=\.)\s(?=[A-Z])/)[0]}</p>
    </section>
  );
}

export function OptionsTable({ result, locName }: { result: InterviewResult; locName: (id: string) => string }) {
  const rec = result.ranking.recommended;
  const tied = result.ranking.tied ?? [];
  const D = result.deadline.day;
  const cost = result.inputs.job_day_cost;
  const last = result.inputs.horizon_days - 1;
  const opts = result.options;
  const cls = (o: OptionResult) => (o.id === rec ? "rec" : tied.includes(o.id) ? "tied" : "");
  return (
    <table className="cmp ld-table" data-testid="options-table">
      <caption className="sr-only">Recovery options for {result.deadline.group}</caption>
      <thead>
        <tr>
          <th scope="col">Measure</th>
          {opts.map((o) => (
            <th key={o.id} scope="col" className={cls(o)}>
              <i className="sw" style={{ background: `var(--${o.id === "wait" ? "line-strong" : o.id})` }} />{OPTION_NAME[o.id]}
              {o.id === rec && <div className="badge go">recommended</div>}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr className="ld-action"><th scope="row">Action</th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`action-${o.id}`}>{actionText(result, o, locName)}</td>)}</tr>
        <tr><th scope="row">Kits sent</th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`qty-${o.id}`}>{o.action.qty}</td>)}</tr>
        <tr><th scope="row">Recovery kits arrive</th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`eta-${o.id}`}>{o.id === "wait" ? `day ${result.snapshot.delayed_shipment.eta_day}` : o.action.qty ? `day ${o.action.eta_day}` : "none"}</td>)}</tr>
        <tr><th scope="row"><Def id="ready_by_deadline">Jobs parts-ready by day {D}</Def></th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`ready-by-${o.id}`}><b>{o.by_deadline.ready} of {o.by_deadline.of}</b></td>)}</tr>
        <tr><th scope="row"><Def id="missing_after_deadline">Jobs still missing parts after day {D}</Def></th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`missing-${o.id}`}>{o.by_deadline.missing}</td>)}</tr>
        <tr><th scope="row"><Def id="waiting_job_days">Waiting job-days, day 0 to {last}</Def></th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`jobdays-${o.id}`}>{o.metrics.job_days_waiting}</td>)}</tr>
        <tr><th scope="row"><Def id="donor_job_days">Cedar Hollow job-days added</Def></th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`donor-days-${o.id}`}>{o.donor_job_days_added_vs_wait}</td>)}</tr>
        <tr className="ld-money"><th scope="row"><Def id="added_freight">Added freight</Def></th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`freight-${o.id}`}>{money(o.incremental_freight_vs_wait)}</td>)}</tr>
        <tr className="ld-money"><th scope="row">Waiting penalty at {cost$(cost)} per job-day</th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`penalty-${o.id}`}>{cost$(o.score_breakdown.penalty)}</td>)}</tr>
        <tr className="score-row"><th scope="row"><Def id="decision_cost">Modeled decision cost</Def></th>{opts.map((o) => <td key={o.id} className={cls(o)} data-testid={`score-${o.id}`}><b>{cost$(o.score)}</b></td>)}</tr>
      </tbody>
    </table>
  );
}

/** Expedite against its competitor (transfer, or wait when no transfer is possible), with every status handled. */
export function tradeOffText(result: InterviewResult, locName: (id: string) => string): string {
  const pw = result.ranking.pairwise;
  if (!pw) return "";
  const D = result.deadline.day;
  const cost = result.inputs.job_day_cost;
  const base = optionById(result, pw.base);
  const exp = optionById(result, "expedite");
  const baseName = OPTION_NAME[base.id].toLowerCase();
  const pre = pw.no_feasible_transfer ? `${locName(result.donor_capacity.donor)} cannot spare any kits, so transfer is not an option and expedite is compared with waiting. ` : "";
  if (pw.status === "no_feasible_expedite") return `${pre}Expedite is not available in this run.`;
  const moreJobs = exp.by_deadline.ready - base.by_deadline.ready;
  const fr = pw.extra_freight_expedite_vs_transfer;
  if (pw.status === "no_threshold")
    return `${pre}Expedite spends ${money(fr)} more freight than ${baseName} but avoids no additional waiting job-days, so there is no waiting-cost level at which it pays off.`;
  const diff = Math.round((exp.score - base.score) * 100) / 100;
  const model = diff === 0 ? `At ${cost$(cost)} per job-day the two tie in the model at ${cost$(exp.score)}`
    : `At ${cost$(cost)} per job-day it costs ${cost$(Math.abs(diff))} ${diff > 0 ? "more" : "less"} in the model (${cost$(exp.score)} vs ${cost$(base.score)})`;
  return `${pre}Expedite spends ${money(fr)} more freight than ${baseName}, readies ${plural(moreJobs, "more job", "more jobs")} by day ${D}, and avoids ${plural(pw.extra_job_days_avoided, "more waiting job-day", "more waiting job-days")}. ${model}; the two tie at ${money(pw.break_even_job_day_cost ?? 0, 2)} per job-day.`;
}

export function DonorBlock({ result, locName, onDonor, loading }: { result: InterviewResult; locName: (id: string) => string; onDonor: () => void; loading: boolean }) {
  const cap = result.donor_capacity;
  const change = result.donor_capacity_change;
  const t = optionById(result, "transfer");
  const after = change ? optionById(result, change.after_recommended) : null;
  return (
    <section className="block ld-donor" aria-label="Donor capacity" data-testid="donor-capacity">
      <header>
        <h3><Def id="transferable">What {locName(cap.donor)} can spare</Def></h3>
        <button className="btn warn small-btn" aria-pressed={result.inputs.donor_extra_job} onClick={onDonor} disabled={loading} data-testid="add-donor-repair">
          {result.inputs.donor_extra_job ? "Remove donor repair" : "Add donor repair"}
        </button>
      </header>
      <div className="capacity">
        <span>Unreserved kits on the shelf</span><span className="num">{cap.unreserved_on_hand}</span>
        <span>Committed to its own jobs through day {cap.window_end_day}</span>
        <span className={`num${change ? " changed" : ""}`}>minus {change && <><s className="was" aria-label={`was ${change.before_committed}`}>{change.before_committed}</s>{" "}</>}{cap.committed_qty}</span>
        <span>Protected reserve</span><span className="num">minus {cap.protected_qty}</span>
        <span className="total">Transferable now</span>
        <span className="total num" data-testid="donor-feasible">{change && <><s className="was" aria-label={`was ${change.before_qty}`}>{change.before_qty}</s>{" "}</>}{cap.feasible_qty} kits</span>
      </div>
      <p className="small muted">
        {cap.commitments.map((c) => `${c.job_id} on day ${c.requested_day}${change && c.job_id === change.added_job ? " (added)" : ""}`).join(", ") || "No donor jobs in the window"}.
      </p>
      {change && after && (
        <div className="note warn" data-testid="donor-change">
          Adding a {locName(cap.donor)} repair on day {change.added_job_day} ({change.added_job}) commits one more kit, so transferable kits fall from{" "}
          {change.before_qty} to {change.after_qty}.{" "}
          {change.before_recommended !== change.after_recommended ? (
            <span data-testid="recommendation-change">
              With {plural(change.after_qty, "kit")}, transfer readies {t.by_deadline.ready} of {t.by_deadline.of} jobs by day {t.by_deadline.day} and
              costs {cost$(t.score)} instead of {cost$(change.before.transfer.score)}, so {OPTION_NAME[after.id].toLowerCase()} ({cost$(after.score)}) now
              has the lowest modeled decision cost.
            </span>
          ) : (
            <span data-testid="recommendation-change">The recommendation stays {OPTION_NAME[after.id].toLowerCase()}.</span>
          )}
        </div>
      )}
    </section>
  );
}

export function JobsTable({ result }: { result: InterviewResult }) {
  const focus = result.snapshot.focus_location;
  const rec = optionById(result, result.ranking.recommended);
  const wait = optionById(result, "wait");
  const jobs = wait.jobs.filter((j) => j.location === focus);
  const ready = (o: OptionResult, id: string) => o.jobs.find((j) => j.id === id)?.ready_day ?? null;
  const earlier = rec.jobs_ready_earlier;
  const blocked = rec.by_deadline.missing_jobs;
  return (
    <section className="block" aria-label="Which jobs get parts" data-testid="jobs-block">
      <header><h3>Which jobs get parts, and when</h3></header>
      <p className="small" data-testid="jobs-summary">
        {rec.id === "wait" ? "Waiting readies no job sooner." : earlier.length
          ? <>{OPTION_NAME[rec.id]} gets parts to <b>{listIds(earlier)}</b> earlier than waiting.</>
          : <>{OPTION_NAME[rec.id]} readies no job sooner than waiting.</>}
        {blocked.length ? <> {laterJobsText(blocked).replace(/^./, (c) => c.toUpperCase())}.</> : null}
      </p>
      <table className="cmp ld-jobs" data-testid="jobs-table">
        <thead>
          <tr><th scope="col">Job</th><th scope="col"><Def id="need_date">Need date</Def></th>{result.options.map((o) => <th key={o.id} scope="col">{OPTION_NAME[o.id]}</th>)}</tr>
        </thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.id} data-testid={`job-row-${j.id}`}>
              <th scope="row">{j.id}</th>
              <td>day {j.need_day}</td>
              {result.options.map((o) => {
                const rd = ready(o, j.id);
                const wd = ready(wait, j.id);
                const sooner = o.id !== "wait" && rd !== null && (wd === null || rd < wd);
                const late = rd === null || rd > j.need_day;
                return (
                  <td key={o.id} className={sooner ? "ready" : late ? "waiting" : ""}>
                    {rd === null ? "not ready" : `day ${rd}`}{late && rd !== null ? <span className="muted"> ({rd - j.need_day}d late)</span> : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">Cells show the first <Def id="parts_ready">parts-ready</Def> day. Green: earlier than waiting. Red: after the need date. A parts-ready job may still wait for a technician.</p>
    </section>
  );
}
