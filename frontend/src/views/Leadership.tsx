import { useEffect, useState } from "react";
import { api, useLatest } from "../api/client";
import type { BenchmarkSummary, InterviewResult, OptionResult } from "../api/types";
import { PairedDots, type PairedRow } from "../components/PairedDots";
import { scenarioLabel } from "../components/ScenarioBar";
import { DayPicker } from "../components/DayPicker";
import { decisionSentence, focusJobs, headline, isReadyBy, lcFirst, listIds, partName, readyBy, recoveryDay, soonerJobs, sourceOf, type Job } from "../lib/derive";
import { money, num, pct } from "../lib/format";
import { STATUS_COLOR, StatusGlyph, type Status } from "../lib/status";
import { OPTION_NAME, useScenario, type OptionId } from "../state/scenario";

/*
 * Leadership: the decision readable in ten seconds on a shared screen. A headline from the current run, the
 * recommended decision in one sentence, three measures, the six jobs as tiles, and a paired-dot comparison
 * against the pinned baseline. Formulas, methodology, and intervals sit behind one details panel.
 */

export default function Leadership() {
  const s = useScenario();
  if (!s.shown || !s.opt) return <div className="empty">{s.error ?? "Running the opening scenario"}</div>;
  const r = s.shown.result;
  const o = s.opt;
  const rec = r.options.find((x) => x.id === r.ranking.recommended)!;
  const hl = headline(r);
  const day = s.tl.day;
  const js = focusJobs(r, o);
  const br = s.baseResult;
  const bo = s.baseOpt;
  const sooner = br && bo ? soonerJobs(r, o, br, bo) : [];
  const extraFreight = bo ? o.metrics.freight - bo.metrics.freight : null;
  const usingRec = s.option === rec.id;
  const baseLabel = `Baseline: ${s.baseline.pinnedRun ? `pinned ${s.baseline.pinnedRun}` : lcFirst(scenarioLabel(s.baseline.inputs))}, ${OPTION_NAME[s.baseline.option]}`;

  return (
    <div className="lead" data-testid="leadership">
      <section className="lead-hero">
        <h2 className="lead-headline" data-testid="lead-headline">{hl.title}</h2>
        <p className="lead-sub">{hl.sub}</p>
        <div className="lead-decision">
          <span className="lead-k">Recommended decision</span>
          <p className="lead-sentence" data-testid="lead-decision">{decisionSentence(r, rec, s.net, s.locName)}</p>
          <div className="lead-actions">
            {usingRec && s.optionChoice !== null ? (
              <span className="status-tag st-ready" data-testid="plan-selected"><StatusGlyph status="ready" size={12} />Selected as the plan</span>
            ) : (
              <button className="btn primary" onClick={() => s.setOption(rec.id as OptionId)} data-testid="select-recommended">
                Select {OPTION_NAME[rec.id as OptionId].toLowerCase()} as the plan
              </button>
            )}
            <button className="btn" onClick={() => s.setView("planner")} data-testid="open-planner">Open in Planner</button>
            {!usingRec && <span className="small muted" data-testid="plan-differs">Your plan is {OPTION_NAME[s.option]}: {decisionSentence(r, o, s.net, s.locName)}</span>}
          </div>
        </div>
      </section>

      <section className="lead-measures" aria-label="Headline measures">
        <Measure testId="m-ready" value={`${readyBy(r, o, day)} of ${js.length}`} label={`jobs with all parts by day ${day}`}
          note={`${OPTION_NAME[o.id as OptionId]} plan`} />
        <Measure testId="m-sooner" value={bo ? String(sooner.length) : "..."} label="jobs get parts sooner than the baseline"
          note={sooner.length ? listIds(sooner) : bo ? "none" : "loading baseline"} />
        <Measure testId="m-freight" value={extraFreight === null ? "..." : `${extraFreight >= 0 ? "+" : "-"}${money(Math.abs(extraFreight))}`}
          label="extra freight versus the baseline" note={`${money(o.metrics.freight)} for this plan`} />
      </section>

      <section className="lead-strip-wrap" aria-labelledby="strip-title">
        <header className="lead-sec-head">
          <h3 id="strip-title">Repair readiness</h3>
          <DayPicker />
        </header>
        <ReadinessStrip r={r} o={o} br={br} bo={bo} />
      </section>

      <section className="lead-compare" aria-labelledby="cmp-title">
        <header className="lead-sec-head">
          <h3 id="cmp-title">Outcome against the baseline</h3>
          <span className="small muted">{baseLabel}</span>
        </header>
        {br && bo ? <PairedDots rows={outcomeRows(r, o, br, bo, day)} baseLabel={baseLabel} curLabel={`This run: ${OPTION_NAME[o.id as OptionId]}`} />
          : <div className="empty small">Loading the baseline run</div>}
      </section>

      <Methods r={r} o={o} />
    </div>
  );
}

function Measure({ value, label, note, testId }: { value: string; label: string; note: string; testId: string }) {
  return (
    <div className="measure" data-testid={testId}>
      <b className="measure-v">{value}</b>
      <span className="measure-l">{label}</span>
      <span className="measure-n">{note}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- readiness strip */

function groupOf(j: Job, day: number): "ready" | "projected" | "waiting" {
  if (isReadyBy(j, 0)) return "ready";
  if (isReadyBy(j, day)) return "projected";
  return "waiting";
}

function ReadinessStrip({ r, o, br, bo }: { r: InterviewResult; o: OptionResult; br: InterviewResult | null; bo: OptionResult | null }) {
  const s = useScenario();
  const day = s.tl.day;
  const js = focusJobs(r, o);
  const baseDay = (id: string) => (br && bo ? focusJobs(br, bo).find((j) => j.id === id) : undefined);
  const groups: { id: "ready" | "projected" | "waiting"; title: string; status: Status }[] = [
    { id: "ready", title: "All parts ready today", status: "ready" },
    { id: "projected", title: `Projected ready by day ${day}`, status: "projected" },
    { id: "waiting", title: `Still waiting after day ${day}`, status: "waiting" },
  ];
  const sel = js.find((j) => j.id === s.job) ?? null;
  return (
    <>
      <div className="strip" data-testid="readiness-strip">
        {groups.map((g) => {
          const items = js.filter((j) => groupOf(j, day) === g.id);
          return (
            <div key={g.id} className={`strip-group sg-${g.id}`} data-testid={`strip-${g.id}`}>
              <h4><StatusGlyph status={g.status} />{g.title}<span className="tnum">{items.length}</span></h4>
              <div className="strip-tiles">
                {items.length === 0 && <span className="strip-empty">None</span>}
                {items.map((j) => {
                  const b = baseDay(j.id);
                  return (
                    <button key={j.id} className={`tile${s.job === j.id ? " on" : ""}`} style={{ borderColor: STATUS_COLOR[g.status] }}
                      aria-pressed={s.job === j.id} onClick={() => s.setJob(s.job === j.id ? null : j.id)} data-testid={`tile-${j.id}`}>
                      <b>{j.id}</b>
                      <span className="tile-l">{j.label}</span>
                      <span className="tile-d tnum">
                        {j.ready_day === null ? "still waiting at end of run" : j.ready_day === 0 ? "ready day 0" : `ready day ${j.ready_day}`}
                        {b && b.ready_day !== j.ready_day ? <span className="muted"> (baseline {b.ready_day === null ? "never" : `day ${b.ready_day}`})</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      {sel && <JobExplain r={r} o={o} j={sel} base={baseDay(sel.id) ?? null} />}
    </>
  );
}

export function JobExplain({ r, o, j, base }: { r: InterviewResult; o: OptionResult; j: Job; base: Job | null }) {
  const s = useScenario();
  const part = partName(s.net, r.snapshot.focus_part);
  const src = sourceOf(r, o);
  const via = j.ready_day === null ? null
    : j.ready_day === 0 ? `a ${part} already on the Prairie Ridge shelf`
      : o.jobs_ready_earlier.includes(j.id) && src ? `the ${OPTION_NAME[o.id as OptionId].toLowerCase()} of ${o.action.qty} ${part}s from ${s.locName(src)}, arriving day ${o.action.eta_day}`
        : `${r.snapshot.delayed_shipment.id}, the delayed shipment landing day ${r.snapshot.delayed_shipment.eta_day}`;
  const late = j.ready_day === null ? null : j.ready_day - j.need_day;
  return (
    <div className="explain" data-testid="job-explain" role="region" aria-label={`${j.id} explanation`}>
      <div>
        <h4>{j.id}: {j.label}</h4>
        <p>
          Needs a {part} by day {j.need_day}.{" "}
          {j.ready_day === null ? "No kit reaches it within the run: still waiting at end of run." : <>All parts reserved on day {j.ready_day}, from {via}.</>}{" "}
          {late !== null && late > 0 ? `That is ${late} ${late === 1 ? "day" : "days"} after its need date, ${late} waiting job-days.` : late !== null ? "On time." : ""}
          {base && base.ready_day !== j.ready_day ? ` In the baseline it is ready ${base.ready_day === null ? "never within the run" : `on day ${base.ready_day}`}.` : ""}
        </p>
      </div>
      <div className="explain-actions">
        <button className="btn primary" onClick={() => s.inspect("bay", j.id, j.ready_day ?? undefined)} data-testid="inspect-job">Inspect in Digital Twin</button>
        <button className="btn" onClick={() => s.setView("forecast")} data-testid="job-forecast">See on the forecast timeline</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- outcome rows */

function outcomeRows(r: InterviewResult, o: OptionResult, br: InterviewResult, bo: OptionResult, day: number): PairedRow[] {
  const n = Math.max(focusJobs(r, o).length, focusJobs(br, bo).length);
  const horizon = r.inputs.horizon_days - 1;
  const jd = [o.metrics.job_days_waiting, bo.metrics.job_days_waiting];
  const fr = [o.metrics.freight, bo.metrics.freight];
  const cost = [o.score, bo.score];
  const top = (vs: number[], step: number) => Math.max(step, Math.ceil(Math.max(...vs) / step) * step);
  return [
    { id: "ready", label: `Jobs with all parts by day ${day}`, unit: `jobs, out of ${n}`, base: readyBy(br, bo, day), cur: readyBy(r, o, day), domain: [0, n], fmt: (v) => num(v), better: "higher" },
    { id: "recovery", label: "Day every job has its parts", unit: `day of the run, 0 to ${horizon}`, base: recoveryDay(br, bo), cur: recoveryDay(r, o), domain: [0, horizon], fmt: (v) => `day ${num(v)}`, better: "lower", nullText: "still waiting" },
    { id: "jobdays", label: "Waiting job-days", unit: "job-days past need date", base: jd[1], cur: jd[0], domain: [0, top(jd, 10)], fmt: (v) => num(v), better: "lower" },
    { id: "freight", label: "Freight", unit: "US dollars, added shipments", base: fr[1], cur: fr[0], domain: [0, top(fr, 100)], fmt: (v) => money(v), better: "lower" },
    { id: "cost", label: "Modeled decision cost", unit: "US dollars, freight plus waiting", base: cost[1], cur: cost[0], domain: [0, top(cost, 100)], fmt: (v) => money(v), better: "lower" },
  ];
}

/* ---------------------------------------------------------------- methods */

function Methods({ r, o }: { r: InterviewResult; o: OptionResult }) {
  const sc = useScenario();
  const [open, setOpen] = useState(false);
  const bench = useLatest<BenchmarkSummary>();
  useEffect(() => {
    if (open && !bench.data && !bench.loading) bench.run("synthetic", (sig) => api.get<BenchmarkSummary>("/api/benchmarks/latest?dataset=synthetic", sig));
  }, [open, bench]);
  const R = bench.data?.result;
  const best = R?.ranking_by_mean_cost[0];
  return (
    <details className="lead-methods" data-testid="lead-methods" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Formulas, benchmark method, and confidence intervals</summary>
      <div className="lead-methods-body">
        <div>
          <h4>This decision</h4>
          <p><b>Modeled decision cost</b> = freight added over Wait + ${r.inputs.job_day_cost} x waiting job-days (Prairie Ridge plus Cedar Hollow). For {OPTION_NAME[o.id as OptionId]}: {o.score_arithmetic}.</p>
          <p><b>Waiting job-days</b>: for each job, days between its need date (requested day + 1) and the day all its parts are reserved, counted through day {r.inputs.horizon_days - 1}.</p>
          <p><b>All parts ready</b>: the simulator has reserved every part the repair needs. It does not schedule technicians.</p>
          <p>{r.ranking.rule}</p>
        </div>
        <div>
          <h4>Operating-policy benchmark</h4>
          {!R ? <p className="muted">{bench.error ?? "Loading the saved benchmark"}</p> : (
            <>
              <p>Four replenishment policies on {R.scenario_count} held-out 60-day scenarios that were never used for training or tuning. Lowest observed mean modeled operating cost: <b>{best}</b>, {money(R.summary[best!].total_cost.mean, 2)} per scenario (95% CI {money(R.summary[best!].total_cost.lo ?? 0, 2)} to {money(R.summary[best!].total_cost.hi ?? 0, 2)}).</p>
              <p>On-time parts-ready rate for that policy: {pct(R.service[best!].pooled_on_time_rate ?? 0, 1)}. Interval method: {R.ci_method}.</p>
              <button className="btn" onClick={() => { const u = new URL(window.location.href); u.searchParams.set("sec", "benchmark"); window.history.replaceState(null, "", u); sc.setView("forecast"); }} data-testid="open-benchmark">Open the full benchmark</button>
            </>
          )}
        </div>
      </div>
    </details>
  );
}

