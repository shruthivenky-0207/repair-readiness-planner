import { useId, useState } from "react";

/**
 * KPI contract. Each entry says what is counted, over what scope, in what unit, against what baseline,
 * and which direction is better. The text matches the backend: rrp.simulation.engine.job_metrics,
 * rrp.simulation.compare.location_series, rrp.simulation.scenario, rrp.learning.benchmark.
 */
export interface KpiDef {
  label: string;
  definition: string;
  scope: string;
  unit: string;
  baseline?: string;
  better: "lower" | "higher" | "neither";
}

export const KPI: Record<string, KpiDef> = {
  parts_ready: {
    label: "Parts-ready",
    definition: "The first day every required part, in the required quantity, is reserved for one specific job. Each job is counted once. A parts-ready job can still be waiting for a technician.",
    scope: "One job", unit: "day", better: "neither",
  },
  need_date: {
    label: "Need date",
    definition: "The day after a job is requested. A job that is parts-ready on or before its need date is on time.",
    scope: "One job", unit: "day", better: "neither",
  },
  ready_by_deadline: {
    label: "Jobs parts-ready by the decision deadline",
    definition: "Jobs in the named group whose first parts-ready day is on or before the deadline day, out of all jobs in the group. The deadline is the earliest day a feasible recovery shipment can arrive.",
    scope: "Prairie Ridge jobs open on day 0", unit: "jobs", better: "higher",
  },
  missing_after_deadline: {
    label: "Jobs still missing parts after the deadline",
    definition: "Jobs in the same group that are not parts-ready by the deadline day.",
    scope: "Prairie Ridge jobs open on day 0", unit: "jobs", better: "lower",
  },
  waiting_job_days: {
    label: "Waiting job-days",
    definition: "For each job, the days past its need date while its kit is incomplete: max(0, parts-ready day minus need date). A job still missing parts at the cutoff counts the days through the close of the last simulated day and is also reported as overdue. Five jobs due on day 1 and ready on day 7 are 30 waiting job-days.",
    scope: "All jobs at the location, through the close of the last simulated day", unit: "job-days", better: "lower",
  },
  overdue_at_close: {
    label: "Overdue jobs at close",
    definition: "Jobs whose need date is on or before the day and whose kit is incomplete at that day's closing snapshot (after receipts and reservations). A job due today can be overdue at close with zero waiting days so far.",
    scope: "One location, one day", unit: "jobs", better: "lower",
  },
  on_time_rate: {
    label: "On-time parts-ready rate",
    definition: "Jobs due in the reporting window that are parts-ready on or before their own need date, divided by all jobs due in the window. Unresolved due jobs stay in the denominator. With no jobs due the rate is not defined and shows as No jobs due. The scorecard pools jobs across scenarios (job-weighted).",
    scope: "Jobs due day 1 through the last day", unit: "% of jobs", better: "higher",
  },
  jobs_sooner: {
    label: "Jobs ready sooner than Wait",
    definition: "Jobs that become parts-ready earlier than under Wait, with the same demand and disruption. A job still unresolved under Wait at the cutoff counts as later than any ready day inside the run; a job unresolved under both is not counted.",
    scope: "Prairie Ridge jobs", unit: "jobs", baseline: "Wait", better: "higher",
  },
  added_freight: {
    label: "Added recovery freight",
    definition: "Shipping expense of the recovery option minus the shipping expense under Wait for the existing shipment.",
    scope: "Recovery scenario", unit: "$", baseline: "Wait", better: "lower",
  },
  decision_cost: {
    label: "Modeled decision cost",
    definition: "Added freight plus waiting job-days times the displayed penalty. Waiting job-days include Cedar Hollow's own jobs, so a transfer that delays the donor is charged for it. Lowest cost wins; a tie goes to the lower-freight option.",
    scope: "Recovery scenario, day 0 through the last day", unit: "$", baseline: "Wait (for freight)", better: "lower",
  },
  operating_cost: {
    label: "Modeled operating cost",
    definition: "Sum of charges over the 60-day scenario: Prairie Ridge waiting job-days x $15 (accrued per day past need date), total simulated freight x 1 (charged on dispatch, network-wide including Cedar Hollow's own reorders), holding $0.25 per kit-day at Prairie Ridge (kits on hand plus reserved, counted at each day's planning step), and Cedar Hollow waiting job-days x $15. Opening inventory investment is separate.",
    scope: "One 60-day scenario, day 0 through day 59", unit: "$ per scenario", better: "lower",
  },
  transferable: {
    label: "Transferable donor kits",
    definition: "Unreserved kits at the donor now, minus kits needed by donor jobs inside the window that are not yet parts-ready, minus the protected reserve, floored at zero. Kits already reserved to a donor job are excluded from unreserved stock, so committed inventory is counted once.",
    scope: "Cedar Hollow, day 0", unit: "kits", better: "neither",
  },
  donor_job_days: {
    label: "Cedar Hollow waiting job-days",
    definition: "Waiting job-days at the donor center under the same definition as Prairie Ridge. In the recovery table the value is the change against Wait; in the benchmark it is the mean per scenario.",
    scope: "Cedar Hollow", unit: "job-days", better: "lower",
  },
  paired_difference: {
    label: "Paired cost difference",
    definition: "For each scenario, the policy's modeled operating cost minus the baseline's on the same seed. The interval is mean plus or minus 1.96 x sample standard deviation / sqrt(n), a normal approximation. Negative means the policy cost less.",
    scope: "Held-out scenarios", unit: "$ per scenario", better: "lower",
  },
  wins_ties_losses: {
    label: "Lower, tie, higher",
    definition: "Count of scenarios where the policy's full-run modeled operating cost is lower than, equal to, or higher than the baseline's. Costs within half a cent are a tie.",
    scope: "Held-out scenarios", unit: "scenarios", better: "neither",
  },
};

/** Small definition control placed next to a number. Keyboard and screen-reader accessible. */
export function Def({ id, children }: { id: keyof typeof KPI | string; children?: React.ReactNode }) {
  const k = KPI[id];
  const [open, setOpen] = useState(false);
  const pid = useId();
  if (!k) return <>{children}</>;
  return (
    <span className="def">
      {children}
      <button type="button" className="def-btn" aria-expanded={open} aria-controls={pid} aria-label={`Definition: ${k.label}`}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} data-testid={`def-${id}`}>?</button>
      {open && (
        <span role="note" id={pid} className="def-pop" data-testid={`def-text-${id}`}>
          <b>{k.label}.</b> {k.definition}
          <span className="def-meta">Scope: {k.scope}. Unit: {k.unit}.{k.baseline ? ` Baseline: ${k.baseline}.` : ""} {k.better === "neither" ? "" : `${k.better === "lower" ? "Lower" : "Higher"} is better.`}</span>
        </span>
      )}
    </span>
  );
}
