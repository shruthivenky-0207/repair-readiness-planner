import { lazy, Suspense, useState, type PointerEvent } from "react";
import type { InterviewResult, OptionResult } from "../api/types";
import { useWidth } from "../components/DashCharts";
import { scenarioLabel } from "../components/ScenarioBar";
import { changeTrace, firstReadyDifference, focusJobs, lcFirst, listIds, partName, readyBy, recoveryDay } from "../lib/derive";
import { money } from "../lib/format";
import { sectionFromUrl, setParams, type SectionId } from "../lib/links";
import { STATUS_COLOR } from "../lib/status";
import { inputChanges, OPTION_NAME, sameInputs, useScenario, type OptionId } from "../state/scenario";

const OpeningStock = lazy(() => import("./OpeningStock"));
const PolicyBenchmark = lazy(() => import("./PolicyBenchmark"));
const Replenishment = lazy(() => import("./Replenishment"));

/*
 * Forecast & Impact: how the change made in the Digital Twin plays out over the run. The pinned baseline and
 * the current run share one time axis; three timelines share one day cursor. Evidence sections below.
 */

interface Run { r: InterviewResult; o: OptionResult; label: string }

export default function Forecast() {
  const s = useScenario();
  if (!s.shown || !s.opt) return <div className="empty">{s.error ?? "Running the scenario"}</div>;
  const r = s.shown.result, o = s.opt;
  const br = s.baseResult, bo = s.baseOpt;
  const horizon = r.inputs.horizon_days - 1;
  const cur: Run = { r, o, label: `This run, ${OPTION_NAME[o.id as OptionId]}` };
  const base: Run | null = br && bo ? { r: br, o: bo, label: `Baseline, ${OPTION_NAME[bo.id as OptionId]}` } : null;
  const changes = inputChanges(s.baseline.inputs, s.shown.inputs);
  return (
    <div className="forecast" data-testid="forecast">
      <header className="fc-head">
        <h2>How the change plays out</h2>
        <p data-testid="fc-scope">
          Forecast horizon: day 0 to day {horizon}, one deterministic simulator run per plan. Comparing <b>{lcFirst(scenarioLabel(s.shown.inputs))}, {OPTION_NAME[o.id as OptionId]}</b> ({s.shown.runId})
          {" "}with the baseline, <b>{s.baseline.pinnedRun ? `pinned ${s.baseline.pinnedRun}` : lcFirst(scenarioLabel(s.baseline.inputs))}, {OPTION_NAME[s.baseline.option]}</b>{s.baseRunId ? ` (${s.baseRunId})` : ""}.
        </p>
        <ul className="fc-kinds" aria-label="What kind of number each is">
          <li><b>Input demand</b>: {focusJobs(r, o).length} repair jobs at {s.locName(r.snapshot.focus_location)} ({r.inputs.demand_extra_jobs ? `${r.inputs.demand_extra_jobs} walk-ins added` : "the booked jobs"}) and {r.donor_capacity.commitments.length} at {s.locName(r.snapshot.donor_location)}, given as inputs, not predicted.</li>
          <li><b>Deterministic projection</b>: what the simulator records for those jobs, shipments, and lead times. No randomness, so no range.</li>
          <li><b>Uncertainty ranges</b>: none on this page's timelines, because there is no ensemble. Ranges appear below only where they come from many scenarios: the opening-stock evaluation and the policy benchmark.</li>
        </ul>
      </header>

      {base ? (
        <div className="fc-grid">
          <Timelines cur={cur} base={base} horizon={horizon} />
          <aside className="fc-side">
            <Summary cur={cur} base={base} />
            <Trace curR={r} baseR={br!} option={s.option} changes={changes} planChanged={s.baseline.option !== s.option} cur={cur} base={base} />
          </aside>
        </div>
      ) : <div className="empty">Loading the baseline run</div>}

      <Evidence />
    </div>
  );
}

/* ---------------------------------------------------------------- synchronized timelines */

function Timelines({ cur, base, horizon }: { cur: Run; base: Run; horizon: number }) {
  const s = useScenario();
  const [ref, W] = useWidth(720);
  const L = 132, R = 24;
  const x = (d: number) => L + ((d + 0.5) / (horizon + 1)) * (W - L - R);
  const dayAt = (px: number) => Math.max(0, Math.min(horizon, Math.round(((px - L) / (W - L - R)) * (horizon + 1) - 0.5)));
  const part = partName(s.net, cur.r.snapshot.focus_part);
  const focus = cur.r.snapshot.focus_location;

  // panel 1: shipments as bars from dispatch to arrival
  const ships = (run: Run) => {
    const m = new Map<string, { id: string; source: string; destination: string; mode: string; qty: number; dispatch: number; eta: number; delayed: boolean }>();
    for (const f of run.o.frames) for (const sh of f.shipments) m.set(sh.id, { id: sh.id, source: sh.source, destination: sh.destination, mode: sh.mode, qty: sh.qty, dispatch: sh.dispatch_day, eta: sh.eta_day, delayed: sh.delayed });
    return [...m.values()].filter((sh) => sh.destination === focus || sh.source === focus);
  };
  const supplyRows = [{ run: base, items: ships(base) }, { run: cur, items: ships(cur) }];
  const rowH = 34;
  const supplyH = 18 + supplyRows.reduce((a, rw) => a + Math.max(1, rw.items.length) * rowH + 8, 0);

  // panel 2: kits physically at the service center (free plus reserved), from the recorded series
  const stock = (run: Run) => run.o.series.map((p) => p.on_hand + p.reserved);
  const invH = 120;
  const sb = stock(base), sc = stock(cur);
  const invMax = Math.max(2, ...sb, ...sc);

  // panel 3: cumulative jobs with all parts reserved
  const readyH = 140;
  const n = Math.max(focusJobs(cur.r, cur.o).length, focusJobs(base.r, base.o).length);
  const rb = Array.from({ length: horizon + 1 }, (_, d) => readyBy(base.r, base.o, d));
  const rc = Array.from({ length: horizon + 1 }, (_, d) => readyBy(cur.r, cur.o, d));
  const diffDay = firstReadyDifference(base.r, base.o, cur.r, cur.o);

  const gap = 34;
  const y1 = 8, y2 = y1 + supplyH + gap, y3 = y2 + invH + gap, H = y3 + readyH + 30;
  const sy2 = (v: number) => y2 + invH - (v / invMax) * (invH - 10);
  const sy3 = (v: number) => y3 + readyH - (v / Math.max(1, n)) * (readyH - 10);
  const half = (W - L - R) / (horizon + 1) / 2;
  const step = (vals: number[], sy: (v: number) => number) =>
    vals.reduce((p, v, d) => p + (d === 0 ? `M${x(0) - half},${sy(v)}H${x(0) + half}` : `V${sy(v)}H${x(d) + half}`), "");
  const gapArea = (() => {
    let d = "";
    for (let i = 0; i <= horizon; i++) {
      if (rb[i] === rc[i]) continue;
      const half = (W - L - R) / (horizon + 1) / 2;
      d += `M${x(i) - half},${sy3(rb[i])}H${x(i) + half}V${sy3(rc[i])}H${x(i) - half}Z`;
    }
    return d;
  })();
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    s.tl.jump(dayAt(((e.clientX - rect.left) / rect.width) * W));
  };
  const col = (mode: string, delayed: boolean) => delayed ? STATUS_COLOR.delayed : mode === "transfer" ? STATUS_COLOR.transfer : mode === "expedite" ? STATUS_COLOR.expedite : "#3f5a70";
  const day = s.tl.day;
  let yy = y1 + 18;
  return (
    <section className="fc-timelines" aria-labelledby="tl3-title" data-testid="fc-timelines">
      <h3 id="tl3-title">Supply, stock, and readiness on one time axis</h3>
      <div ref={ref} className="fc-svg">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="slider" tabIndex={0} aria-label="Day cursor" aria-valuemin={0} aria-valuemax={horizon} aria-valuenow={day}
          onPointerDown={pick} onPointerMove={(e) => { if (e.buttons & 1) pick(e); }}
          onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); s.tl.step(1); } if (e.key === "ArrowLeft") { e.preventDefault(); s.tl.step(-1); } }}
          style={{ display: "block", cursor: "ew-resize", touchAction: "none" }} data-testid="fc-svg">
          {/* day grid */}
          {Array.from({ length: horizon + 1 }, (_, d) => (
            <g key={d}>
              <line x1={x(d)} x2={x(d)} y1={y1} y2={H - 22} stroke="#edf0f2" />
              <text x={x(d)} y={H - 6} fontSize={11} textAnchor="middle" fill="#66747e" className="tnum">{d}</text>
            </g>
          ))}
          <text x={L - 8} y={H - 6} fontSize={11} textAnchor="end" fill="#66747e">Day</text>

          {/* 1. supply events */}
          <text x={0} y={y1 + 10} fontSize={12} fontWeight={650} fill="#17232d">1. Supply to {s.locName(focus)}</text>
          {supplyRows.map((rw) => {
            const top = yy;
            const items = rw.items.length ? rw.items : [null];
            const g = (
              <g key={rw.run.label}>
                <text x={0} y={top + 26} fontSize={11} fill="#5c6b75">{rw.run === cur ? "This run" : "Baseline"}</text>
                {items.map((sh, i) => {
                  const yy0 = top + i * rowH;
                  if (!sh) return <text key={i} x={L} y={yy0 + 26} fontSize={11} fill="#5c6b75">No shipment</text>;
                  const x0 = x(Math.max(0, sh.dispatch)) - (sh.dispatch < 0 ? (W - L - R) / (horizon + 1) / 2 : 0);
                  const x1 = x(Math.min(horizon, sh.eta));
                  const orig = sh.id === cur.r.snapshot.delayed_shipment.id ? cur.r.snapshot.delayed_shipment.original_eta_day : null;
                  return (
                    <g key={sh.id} data-testid={`fc-ship-${rw.run === cur ? "cur" : "base"}-${sh.id}`}>
                      <rect x={x0} y={yy0 + 17} width={Math.max(4, x1 - x0)} height={12} rx={3} fill={col(sh.mode, sh.delayed)} opacity={0.85} />
                      <circle cx={x1} cy={yy0 + 23} r={6} fill="#fff" stroke={col(sh.mode, sh.delayed)} strokeWidth={3} />
                      {orig !== null && sh.delayed && <line x1={x(orig)} x2={x(orig)} y1={yy0 + 14} y2={yy0 + 32} stroke="#17232d" strokeDasharray="3 2" />}
                      <text x={x1 > W * 0.55 ? x1 + 6 : x0} y={yy0 + 11} fontSize={11} fill="#17232d" className="tnum" textAnchor={x1 > W * 0.55 ? "end" : "start"}>
                        {sh.qty} {part}s, {sh.mode === "standard" ? sh.id : sh.mode}, day {sh.eta}{orig !== null && sh.delayed ? ` (was day ${orig})` : ""}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
            yy += items.length * rowH + 8;
            return g;
          })}

          {/* 2. inventory */}
          <text x={0} y={y2 - 8} fontSize={12} fontWeight={650} fill="#17232d">2. {cap(part)}s at {s.locName(focus)}, free plus reserved</text>
          {[0, invMax].map((v) => <text key={v} x={L - 8} y={sy2(v) + 4} fontSize={11} textAnchor="end" fill="#66747e" className="tnum">{v}</text>)}
          <line x1={L} x2={W - R} y1={sy2(0)} y2={sy2(0)} stroke="#b9c3c9" />
          <path d={step(sb, sy2)} fill="none" stroke="#8c9aa5" strokeWidth={2} strokeDasharray="5 3" />
          <path d={step(sc, sy2)} fill="none" stroke="#17232d" strokeWidth={2} />
          <text x={W - R} y={y2 - 8} fontSize={11} fill="#5c6b75" textAnchor="end" data-testid="fc-reorder">No reorder triggered: this run has no reorder rule</text>

          {/* 3. readiness */}
          <text x={0} y={y3 - 8} fontSize={12} fontWeight={650} fill="#17232d">3. Jobs with all parts reserved, of {n}</text>
          {[0, n].map((v) => <text key={v} x={L - 8} y={sy3(v) + 4} fontSize={11} textAnchor="end" fill="#66747e" className="tnum">{v}</text>)}
          <line x1={L} x2={W - R} y1={sy3(0)} y2={sy3(0)} stroke="#b9c3c9" />
          <path d={gapArea} fill={STATUS_COLOR.projected} opacity={0.16} data-testid="fc-gap" />
          <path d={step(rb, sy3)} fill="none" stroke="#8c9aa5" strokeWidth={2} strokeDasharray="5 3" />
          <path d={step(rc, sy3)} fill="none" stroke={STATUS_COLOR.ready} strokeWidth={2.5} />
          {diffDay !== null && (
            <g data-testid="fc-first-diff">
              <line x1={x(diffDay)} x2={x(diffDay)} y1={y3 - 2} y2={y3 + readyH} stroke={STATUS_COLOR.projected} strokeWidth={1.5} />
              <text x={x(diffDay) + 6} y={y3 + 10} fontSize={11} fill="#17232d" fontWeight={650}>first change, day {diffDay}: {rb[diffDay]} to {rc[diffDay]}</text>
            </g>
          )}

          {/* the job selected in the Planner or the twin, on the same axis */}
          {(() => {
            const jc = s.job ? cur.o.jobs.find((j) => j.id === s.job) : null;
            if (!jc) return null;
            const jb = base.o.jobs.find((j) => j.id === s.job);
            const yJ = y3 + readyH + 2;
            const at = (d: number | null | undefined) => (d === null || d === undefined ? null : x(Math.min(horizon, d)));
            const xc = at(jc.ready_day), xb = at(jb?.ready_day);
            return (
              <g data-testid="fc-job" data-job={jc.id} data-ready={jc.ready_day ?? ""}>
                {xb !== null && <circle cx={xb} cy={yJ - 8} r={5} fill="#fff" stroke="#8c9aa5" strokeWidth={2} />}
                {xc !== null && <circle cx={xc} cy={yJ - 8} r={5.5} fill={STATUS_COLOR.ready} stroke="#fff" strokeWidth={1.5} />}
                <text x={(xc ?? x(horizon)) + 9} y={yJ - 4} fontSize={11} fontWeight={650} fill="#17232d">
                  {jc.id}: {jc.ready_day === null ? "still waiting at end of run" : `ready day ${jc.ready_day}`}
                  {jb && jb.ready_day !== jc.ready_day ? ` (baseline ${jb.ready_day === null ? "still waiting" : `day ${jb.ready_day}`})` : ""}
                </text>
              </g>
            );
          })()}

          {/* shared cursor */}
          <line x1={x(day)} x2={x(day)} y1={y1} y2={H - 22} stroke="#1f6feb" strokeWidth={1.5} data-testid="fc-cursor" data-day={day} />
        </svg>
      </div>
      <div className="fc-legend small">
        <span><i className="ln dash" />Baseline</span>
        <span><i className="ln solid" />This run</span>
        <span><i className="sw" style={{ background: STATUS_COLOR.projected, opacity: 0.4 }} />Gap in ready jobs</span>
        <span><i className="sw" style={{ background: STATUS_COLOR.delayed }} />Delayed shipment, dashed tick at its planned day</span>
        <span className="tnum" data-testid="fc-day-read">Day {day}: stock {sc[day] ?? "n/a"} (baseline {sb[day] ?? "n/a"}), ready {rc[day]} (baseline {rb[day]})</span>
      </div>
    </section>
  );
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/* ---------------------------------------------------------------- summary and trace */

function Summary({ cur, base }: { cur: Run; base: Run }) {
  const rc = recoveryDay(cur.r, cur.o), rb = recoveryDay(base.r, base.o);
  const d = (a: number, b: number, f: (v: number) => string) => (a === b ? "no change" : `${a < b ? "" : "+"}${f(a - b)}`);
  return (
    <section className="fc-sum" aria-label="Impact summary" data-testid="fc-summary">
      <div><span>Day every job has parts</span><b className="tnum" data-testid="fc-recovery">{rc === null ? "not within the run" : `day ${rc}`}</b><em>baseline {rb === null ? "not within the run" : `day ${rb}`}</em></div>
      <div><span>Waiting job-days</span><b className="tnum" data-testid="fc-jobdays">{cur.o.metrics.job_days_waiting}</b><em>baseline {base.o.metrics.job_days_waiting}, {d(cur.o.metrics.job_days_waiting, base.o.metrics.job_days_waiting, String)}</em></div>
      <div><span>Extra freight</span><b className="tnum" data-testid="fc-freight">{d(cur.o.metrics.freight, base.o.metrics.freight, (v) => money(v))}</b><em>{money(cur.o.metrics.freight)} against {money(base.o.metrics.freight)}</em></div>
      <div><span>Modeled cost difference</span><b className="tnum" data-testid="fc-cost">{d(cur.o.score, base.o.score, (v) => money(v))}</b><em>{money(cur.o.score)} against {money(base.o.score)}</em></div>
    </section>
  );
}

function Trace({ curR, baseR, option, changes, planChanged, cur, base }: {
  curR: InterviewResult; baseR: InterviewResult; option: OptionId; changes: string[]; planChanged: boolean; cur: Run; base: Run;
}) {
  const s = useScenario();
  // isolate the input change: the same plan under the baseline inputs and under the current inputs
  const inputsChanged = !sameInputs(s.baseline.inputs, s.shown!.inputs);
  const steps = inputsChanged ? changeTrace(baseR, curR, option, changes) : [];
  const planSteps = planChanged
    ? [{ label: "Plan", from: OPTION_NAME[base.o.id as OptionId], to: OPTION_NAME[cur.o.id as OptionId] }]
    : [];
  const diffDay = firstReadyDifference(base.r, base.o, cur.r, cur.o);
  const job = diffDay === null ? null : (() => {
    const bj = new Map(focusJobs(base.r, base.o).map((j) => [j.id, j.ready_day]));
    return focusJobs(cur.r, cur.o).find((j) => bj.get(j.id) !== j.ready_day)?.id ?? null;
  })();
  const sameOptionBase = baseR.options.find((x) => x.id === option);
  const lostJobs = inputsChanged && sameOptionBase
    ? focusJobs(baseR, sameOptionBase).filter((j) => { const c = focusJobs(curR, cur.r.options.find((x) => x.id === option)!).find((k) => k.id === j.id); return c && c.ready_day !== j.ready_day; }).map((j) => j.id)
    : [];
  return (
    <section className="fc-trace" aria-labelledby="trace-title" data-testid="fc-trace">
      <h3 id="trace-title">First downstream change</h3>
      {inputsChanged ? <p className="small muted">Same plan, {OPTION_NAME[option]}, under the baseline inputs and under this run's inputs.</p>
        : planChanged ? <p className="small muted">Same inputs; the plan differs from the baseline.</p>
          : <p className="small muted">This run and plan match the baseline. Change an input in the Digital Twin to see its effect.</p>}
      <ol className="trace">
        {[...planSteps, ...steps].map((st, i) => (
          <li key={i} data-testid={`trace-${i}`}>
            <span className="trace-l">{st.label}</span>
            {st.from === "baseline" ? <b>{st.to}</b> : <span className="tnum"><span className="muted">{st.from}</span> to <b>{st.to}</b></span>}
          </li>
        ))}
      </ol>
      {lostJobs.length > 0 && <p className="small" data-testid="trace-jobs">Jobs whose ready day moved: {listIds(lostJobs)}.</p>}
      {(diffDay !== null || inputsChanged) && (
        <button className="btn primary" data-testid="replay-change"
          onClick={() => (inputsChanged && s.shown!.inputs.donor_extra_job !== s.baseline.inputs.donor_extra_job
            ? s.inspect("donor", undefined, 0)
            : job ? s.inspect("bay", job, diffDay ?? 0) : s.inspect("shipment", undefined, 0))}>
          Replay this change in the Digital Twin
        </button>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- evidence */

function Evidence() {
  const s = useScenario();
  const [open, setOpen] = useState<SectionId | null>(sectionFromUrl());
  const toggle = (id: SectionId, isOpen: boolean) => {
    setOpen((cur) => (isOpen ? id : cur === id ? null : cur));
    setParams({ sec: isOpen ? id : null });
  };
  const items: { id: SectionId; title: string; note: string }[] = [
    { id: "opening", title: "Opening stock: ABC rule or CP-SAT", note: "How projected demand becomes local and regional stock. Change the budget or lead time and run a new solve." },
    { id: "benchmark", title: "Operating-policy benchmark", note: "Four replenishment policies on 300 held-out scenarios, with paired differences and 95% intervals." },
    { id: "replenishment", title: "Replenishment check", note: "Fixed and adaptive min/max on the same part, demand, and lead time." },
  ];
  return (
    <section className="fc-evidence" aria-labelledby="ev-title">
      <h3 id="ev-title">Evidence</h3>
      {items.map((it) => (
        <details key={it.id} className="fc-ev" open={open === it.id} onToggle={(e) => toggle(it.id, (e.target as HTMLDetailsElement).open)} data-testid={`ev-${it.id}`}>
          <summary><b>{it.title}</b><span className="small muted">{it.note}</span></summary>
          {open === it.id && (
            <Suspense fallback={<div className="empty">Loading</div>}>
              {it.id === "opening" && <OpeningStock net={s.net} reducedMotion={s.reducedMotion} />}
              {it.id === "benchmark" && <PolicyBenchmark net={s.net} reducedMotion={s.reducedMotion} />}
              {it.id === "replenishment" && <Replenishment net={s.net} reducedMotion={s.reducedMotion} />}
            </Suspense>
          )}
        </details>
      ))}
    </section>
  );
}
