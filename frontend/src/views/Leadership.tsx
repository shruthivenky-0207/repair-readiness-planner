import { useEffect, useState } from "react";
import { api, useLatest } from "../api/client";
import type { BenchmarkSummary, InterviewResult, OptionResult } from "../api/types";
import { ChartCard, LinesChart } from "../components/DashCharts";
import { DayPicker } from "../components/DayPicker";
import { BarRows, Columns, Donut, Gauge } from "../components/KpiCharts";
import { cap, decisionSentence, focusJobs, headline, partName, readyBy, soonerJobs, sourceOf, type Job } from "../lib/derive";
import { money, num, pct } from "../lib/format";
import { STATUS_COLOR, StatusGlyph } from "../lib/status";
import { OPTION_IDS, OPTION_NAME, useScenario, type OptionId } from "../state/scenario";

/*
 * Leadership: a KPI dashboard. Part availability and the repair service level first, as gauges against a
 * target and the baseline; then the charts behind them: repair status, readiness over the run, service and
 * cost by option, stock by site, days late by repair, and the network service level from the benchmark.
 */

/** Service-level target used for the gauges and target lines. A setting of this demo, not a measured value. */
const TARGET = 0.95;
const OPTION_COLOR: Record<OptionId, string> = { wait: "#5c6b75", transfer: STATUS_COLOR.transfer, expedite: STATUS_COLOR.expedite };
const BASE_COLOR = "#aab4bb";
const slaColor = (_c: string, _s: string, v: number) => (v >= TARGET ? STATUS_COLOR.ready : STATUS_COLOR.waiting);

/* ---------------------------------------------------------------- KPI arithmetic */

/** Share of booked repairs whose parts are all reserved on or before their need date. */
export function onTime(r: InterviewResult, o: OptionResult) {
  const js = focusJobs(r, o);
  const ok = js.filter((j) => j.ready_day !== null && j.ready_day <= j.need_day).length;
  return { ok, n: js.length, share: js.length ? ok / js.length : 1 };
}

/**
 * Part availability at the focus center on a day: for each part the repairs use, units on the shelf
 * (free plus reserved) against units needed by repairs not yet completed, capped at the need.
 */
export function partAvailability(r: InterviewResult, o: OptionResult, day: number) {
  const js = focusJobs(r, o);
  const f = o.frames[Math.max(0, Math.min(day, o.frames.length - 1))];
  const loc = f.locations[r.snapshot.focus_location];
  const per: Record<string, number> = {};
  for (const j of js) for (const [p, q] of Object.entries(j.reservation ?? {})) per[p] = Math.max(per[p] ?? 0, q);
  if (!per[r.snapshot.focus_part]) per[r.snapshot.focus_part] = 1;
  const open = js.filter((j) => f.jobs[j.id]?.status !== "completed").length;
  const parts = Object.entries(per).map(([id, q]) => {
    const fp = loc?.parts[id];
    const have = fp ? fp.on_hand + fp.reserved : 0;
    const need = open * q;
    return { id, have, need, covered: Math.min(have, need), share: need ? Math.min(have, need) / need : 1 };
  });
  const need = parts.reduce((a, p) => a + p.need, 0);
  const covered = parts.reduce((a, p) => a + p.covered, 0);
  return { parts, share: need ? covered / need : 1, covered, need };
}

const avgLate = (r: InterviewResult, o: OptionResult) => {
  const js = focusJobs(r, o);
  return js.length ? js.reduce((a, j) => a + j.waiting_days, 0) / js.length : 0;
};

type Tone = "good" | "bad" | "flat";
function Delta({ text, tone, testId }: { text: string; tone: Tone; testId?: string }) {
  return <span className={`kpi-delta ${tone}`} data-testid={testId}>{tone === "good" ? "▲ " : tone === "bad" ? "▼ " : ""}{text}</span>;
}
const tone = (diff: number, higherBetter: boolean): Tone => (Math.abs(diff) < 1e-9 ? "flat" : (diff > 0) === higherBetter ? "good" : "bad");
const pts = (d: number) => `${d >= 0 ? "+" : "-"}${Math.abs(Math.round(d * 100))} pts`;

/* ---------------------------------------------------------------- view */

export default function Leadership() {
  const s = useScenario();
  if (!s.shown || !s.opt) return <div className="empty">{s.error ?? "Running the opening scenario"}</div>;
  const r = s.shown.result;
  const o = s.opt;
  const rec = r.options.find((x) => x.id === r.ranking.recommended)!;
  const hl = headline(r);
  const day = s.tl.day;
  const H = r.inputs.horizon_days - 1;
  const js = focusJobs(r, o);
  const br = s.baseResult;
  const bo = s.baseOpt;
  const plan = o.id as OptionId;
  const usingRec = s.option === rec.id;
  const part = partName(s.net, r.snapshot.focus_part);

  const av = partAvailability(r, o, day);
  const avB = br && bo ? partAvailability(br, bo, day) : null;
  const ot = onTime(r, o);
  const otB = br && bo ? onTime(br, bo) : null;
  const readyNow = readyBy(r, o, day);
  const readyB = br && bo ? readyBy(br, bo, day) : null;
  const sooner = br && bo ? soonerJobs(r, o, br, bo) : [];
  const late = avgLate(r, o);
  const lateB = br && bo ? avgLate(br, bo) : null;
  const extraFreight = bo ? o.metrics.freight - bo.metrics.freight : null;

  const status = {
    ready: js.filter((j) => j.ready_day !== null && j.ready_day <= day).length,
    arriving: js.filter((j) => j.ready_day !== null && j.ready_day > day).length,
    none: js.filter((j) => j.ready_day === null).length,
  };
  const sel = js.find((j) => j.id === s.job) ?? null;
  const baseJob = (id: string) => (br && bo ? focusJobs(br, bo).find((j) => j.id === id) ?? null : null);

  return (
    <div className="kpi" data-testid="leadership">
      {/* alert and decision */}
      <section className="kpi-alert" aria-label="Situation and recommended decision">
        <div className="kpi-alert-l">
          <span className="kpi-alert-icon" aria-hidden="true"><StatusGlyph status="delayed" size={18} /></span>
          <div>
            <h2 data-testid="lead-headline">{hl.title}</h2>
            <p>{hl.sub}</p>
          </div>
        </div>
        <div className="kpi-alert-r">
          <span className="kpi-k">Recommended</span>
          <p data-testid="lead-decision">{decisionSentence(r, rec, s.net, s.locName)}</p>
          <div className="kpi-actions">
            {usingRec && s.optionChoice !== null ? (
              <span className="status-tag st-ready" data-testid="plan-selected"><StatusGlyph status="ready" size={12} />Selected as the plan</span>
            ) : (
              <button className="btn primary" onClick={() => s.setOption(rec.id as OptionId)} data-testid="select-recommended">
                Select {OPTION_NAME[rec.id as OptionId].toLowerCase()} as the plan
              </button>
            )}
            <button className="btn" onClick={() => s.setView("planner")} data-testid="open-planner">Open in Planner</button>
          </div>
          {!usingRec && <p className="small muted" data-testid="plan-differs">Your plan is {OPTION_NAME[plan]}: {decisionSentence(r, o, s.net, s.locName)}</p>}
        </div>
      </section>

      <header className="kpi-head">
        <h3>Prairie Ridge service KPIs, {OPTION_NAME[plan]} plan</h3>
        <DayPicker label="As of the close of day" />
      </header>

      {/* KPI cards */}
      <section className="kpi-cards" aria-label="Key measures">
        <article className="kpi-card" data-testid="kpi-availability">
          <h4>Part availability</h4>
          <div className="kpi-card-body">
            <Gauge value={av.share} base={avB?.share} target={TARGET} color={av.share >= TARGET ? STATUS_COLOR.ready : STATUS_COLOR.waiting} label={`Part availability ${pct(av.share)}`} />
            <div className="kpi-card-txt">
              <span className="tnum">{av.covered} of {av.need} parts on the shelf</span>
              {avB && <Delta text={`${pts(av.share - avB.share)} vs baseline`} tone={tone(av.share - avB.share, true)} />}
              <span className="kpi-target">Target {pct(TARGET)}</span>
            </div>
          </div>
        </article>
        <article className="kpi-card" data-testid="kpi-sla">
          <h4>Repair SLA met</h4>
          <div className="kpi-card-body">
            <Gauge value={ot.share} base={otB?.share} target={TARGET} color={ot.share >= TARGET ? STATUS_COLOR.ready : STATUS_COLOR.waiting} label={`Repair SLA ${pct(ot.share)}`} />
            <div className="kpi-card-txt">
              <span className="tnum" data-testid="kpi-sla-count">{ot.ok} of {ot.n} repairs have parts by their need date</span>
              {otB && <Delta text={`${pts(ot.share - otB.share)} vs baseline`} tone={tone(ot.share - otB.share, true)} />}
              <span className={`kpi-target ${ot.share >= TARGET ? "met" : "miss"}`}>{ot.share >= TARGET ? "Meets" : "Below"} the {pct(TARGET)} target</span>
            </div>
          </div>
        </article>
        <article className="kpi-card" data-testid="m-ready">
          <h4>Repairs with all parts</h4>
          <b className="kpi-big tnum">{readyNow} of {js.length}</b>
          <div className="kpi-stack" aria-hidden="true">
            {js.map((j) => <i key={j.id} style={{ background: j.ready_day !== null && j.ready_day <= day ? STATUS_COLOR.ready : j.ready_day !== null ? STATUS_COLOR.projected : STATUS_COLOR.waiting }} />)}
          </div>
          <span className="kpi-sub">by day {day}</span>
          {readyB !== null && <Delta testId="m-sooner" text={`${sooner.length} sooner than baseline`} tone={sooner.length > 0 ? "good" : "flat"} />}
        </article>
        <article className="kpi-card" data-testid="kpi-late">
          <h4>Average days late</h4>
          <b className="kpi-big tnum">{num(late, 1)}<small> days</small></b>
          <span className="kpi-sub">per repair, past its need date</span>
          {lateB !== null && <Delta text={`${num(Math.abs(late - lateB), 1)} days ${late <= lateB ? "less" : "more"} than baseline`} tone={tone(late - lateB, false)} />}
        </article>
        <article className="kpi-card" data-testid="m-freight">
          <h4>Plan cost</h4>
          <b className="kpi-big tnum">{money(o.score)}</b>
          <span className="kpi-sub">{money(o.score_breakdown.freight)} freight + {money(o.score - o.score_breakdown.freight)} waiting</span>
          {extraFreight !== null && <Delta text={`${extraFreight >= 0 ? "+" : "-"}${money(Math.abs(extraFreight))} freight vs baseline`} tone={tone(extraFreight, false)} />}
        </article>
      </section>

      {/* charts */}
      <section className="kpi-grid">
        <ChartCard title={`Repair status, day ${day}`} note={`${js.length} booked repairs at Prairie Ridge. Select a slice to list its repairs.`} testId="kpi-status">
          <Donut testId="status-donut" center={`${status.ready}/${js.length}`} sub="ready"
            segments={[
              { id: "ready", label: "All parts ready", value: status.ready, color: STATUS_COLOR.ready },
              { id: "arriving", label: "Parts arriving later", value: status.arriving, color: STATUS_COLOR.projected },
              { id: "none", label: "No part in this run", value: status.none, color: STATUS_COLOR.waiting },
            ]} />
        </ChartCard>
        <div className="kpi-span2">
          <ChartCard title="Repairs with all parts over the run" note="Share of the booked repairs, by day. Select a day on the chart to move every view to it." testId="kpi-trend">
            <LinesChart x={Array.from({ length: H + 1 }, (_, d) => d)} xTitle="Day of the run" fx={(v) => String(v)} fy={(v) => `${Math.round(v)}%`} yMax={100}
              cursor={day} onPick={(d) => s.tl.jump(d)} pickLabel="Set the day"
              series={[
                { id: "plan", label: OPTION_NAME[plan], color: OPTION_COLOR[plan], step: true, values: Array.from({ length: H + 1 }, (_, d) => (readyBy(r, o, d) / Math.max(1, js.length)) * 100) },
                ...(br && bo ? [{ id: "base", label: `Baseline (${OPTION_NAME[s.baseline.option]})`, color: BASE_COLOR, step: true, values: Array.from({ length: H + 1 }, (_, d) => (readyBy(br, bo, d) / Math.max(1, focusJobs(br, bo).length)) * 100) }] : []),
              ]} />
          </ChartCard>
        </div>

        <ChartCard title="Repair SLA by option" note="Repairs with parts by their need date. The dashed line is the target." testId="kpi-sla-options">
          <Columns yMax={1} fmt={(v) => pct(v)} target={{ value: TARGET, label: `Target ${pct(TARGET)}` }} colorOf={slaColor}
            categories={OPTION_IDS.map((id) => ({ id, label: OPTION_NAME[id], sub: id === rec.id ? "ranks first" : id === plan ? "your plan" : undefined, strong: id === plan }))}
            series={[{ id: "sla", label: "On time", color: STATUS_COLOR.ready }]}
            values={Object.fromEntries(OPTION_IDS.map((id) => { const x = r.options.find((q) => q.id === id)!; return [id, { sla: onTime(r, x).share }]; }))} />
        </ChartCard>
        <ChartCard title="Cost by option" note="Modeled decision cost: freight added over Wait plus waiting job-days at the set daily cost." testId="kpi-cost-options">
          <Columns yMax={Math.max(100, Math.ceil(Math.max(...r.options.map((x) => x.score)) / 100) * 100)} fmt={(v) => money(v)} stacked
            categories={OPTION_IDS.map((id) => ({ id, label: OPTION_NAME[id], strong: id === plan }))}
            series={[{ id: "freight", label: "Freight", color: "#3f5a70" }, { id: "waiting", label: "Waiting", color: STATUS_COLOR.waiting }]}
            values={Object.fromEntries(OPTION_IDS.map((id) => { const x = r.options.find((q) => q.id === id)!; return [id, { freight: x.score_breakdown.freight, waiting: x.score - x.score_breakdown.freight }]; }))} />
        </ChartCard>
        <StockBySite r={r} o={o} day={day} part={part} />

        <div className="kpi-span2">
          <ChartCard title="Days late by repair" note={`Days between each repair's need date and the day all its parts are reserved, ${OPTION_NAME[plan]} plan against the baseline. Select a repair for the reason.`} testId="kpi-late-jobs">
            <BarRows testId="readiness-strip" labelW={190} valueW={170} rowTestId={(id) => `tile-${id}`} selected={s.job} onSelect={(id) => s.setJob(s.job === id ? null : id)}
              max={Math.max(1, ...js.map((j) => j.waiting_days), ...(br && bo ? focusJobs(br, bo).map((j) => j.waiting_days) : []))}
              fmt={(v) => (v === 0 ? "on time" : `${num(v)} ${v === 1 ? "day" : "days"} late`)}
              rows={js.map((j) => {
                const b = baseJob(j.id);
                return {
                  id: j.id, label: j.id, sub: j.label,
                  values: [
                    { id: "plan", label: OPTION_NAME[plan], value: j.waiting_days, color: OPTION_COLOR[plan], text: j.ready_day === null ? "still waiting at end of run" : undefined },
                    ...(b ? [{ id: "base", label: "Baseline", value: b.waiting_days, color: BASE_COLOR }] : []),
                  ],
                };
              })} />
            <ul className="dc-legend">
              <li><i className="kc-sw" style={{ background: OPTION_COLOR[plan] }} />{OPTION_NAME[plan]} plan</li>
              {br && <li><i className="kc-sw" style={{ background: BASE_COLOR }} />Baseline, {OPTION_NAME[s.baseline.option]}</li>}
            </ul>
          </ChartCard>
          {sel && <JobExplain r={r} o={o} j={sel} base={baseJob(sel.id)} />}
        </div>
        <ChartCard title={`Part availability by part, day ${day}`} note="Units on the Prairie Ridge shelf against units the open repairs need." testId="kpi-parts">
          <BarRows max={1} fmt={(v) => pct(v)} labelW={150} valueW={48} marker={{ value: TARGET, label: `target ${pct(TARGET)}` }}
            rows={av.parts.map((p) => {
              const pb = avB?.parts.find((x) => x.id === p.id);
              return {
                id: p.id, label: cap(partName(s.net, p.id, false)), sub: `${p.covered} of ${p.need} needed`,
                values: [
                  { id: "plan", label: OPTION_NAME[plan], value: p.share, color: p.share >= TARGET ? STATUS_COLOR.ready : STATUS_COLOR.waiting },
                  ...(pb ? [{ id: "base", label: "Baseline", value: pb.share, color: BASE_COLOR }] : []),
                ],
              };
            })} />
          <ul className="dc-legend">
            <li><i className="kc-sw" style={{ background: STATUS_COLOR.ready }} />At or above target</li>
            <li><i className="kc-sw" style={{ background: STATUS_COLOR.waiting }} />Below target</li>
            {br && <li><i className="kc-sw" style={{ background: BASE_COLOR }} />Baseline</li>}
          </ul>
        </ChartCard>
      </section>

      <NetworkService />
      <Methods r={r} o={o} />
    </div>
  );
}

function StockBySite({ r, o, day, part }: { r: InterviewResult; o: OptionResult; day: number; part: string }) {
  const s = useScenario();
  const f = o.frames[Math.max(0, Math.min(day, o.frames.length - 1))];
  const total = (l: string) => { const p = f.locations[l]?.parts[r.snapshot.focus_part]; return p ? p.on_hand + p.reserved + p.inbound : 0; };
  const sites = [r.snapshot.focus_location, r.snapshot.donor_location, ...Object.keys(f.locations).filter((l) => l !== r.snapshot.focus_location && l !== r.snapshot.donor_location && total(l) > 0)];
  const vals = Object.fromEntries(sites.map((l) => {
    const p = f.locations[l]?.parts[r.snapshot.focus_part];
    return [l, { reserved: p?.reserved ?? 0, free: p?.on_hand ?? 0, inbound: p?.inbound ?? 0 }];
  }));
  const top = Math.max(4, ...Object.values(vals).map((v) => v.reserved + v.free + v.inbound));
  return (
    <ChartCard title={`${part.charAt(0).toUpperCase()}${part.slice(1)} stock by site, day ${day}`} note="Reserved for repairs, free on the shelf, and on the way." testId="kpi-stock">
      <Columns stacked yMax={Math.ceil(top / 2) * 2} fmt={(v) => num(v)}
        categories={sites.map((l) => ({ id: l, label: s.locName(l), strong: l === r.snapshot.focus_location }))}
        series={[{ id: "reserved", label: "Reserved", color: STATUS_COLOR.ready }, { id: "free", label: "Free", color: STATUS_COLOR.transfer }, { id: "inbound", label: "Inbound", color: "#9dbfe0" }]}
        values={vals} />
    </ChartCard>
  );
}

function NetworkService() {
  const s = useScenario();
  const bench = useLatest<BenchmarkSummary>();
  useEffect(() => {
    bench.run("synthetic", (sig) => api.get<BenchmarkSummary>("/api/benchmarks/latest?dataset=synthetic", sig));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const B = bench.data;
  if (!B) return <section className="kpi-net"><div className="empty small">{bench.error ?? "Loading the network benchmark"}</div></section>;
  const R = B.result;
  const ids = R.ranking_by_mean_cost;
  const cats = ids.map((id, i) => ({ id, label: B.policies[id], sub: i === 0 ? "lowest cost" : undefined }));
  return (
    <section className="kpi-net" aria-labelledby="net-title" data-testid="kpi-network">
      <header className="kpi-head">
        <h3 id="net-title">Network service level across {R.scenario_count} simulated 60-day scenarios</h3>
        <button className="btn ghost" onClick={() => { const u = new URL(window.location.href); u.searchParams.set("sec", "benchmark"); window.history.replaceState(null, "", u); s.setView("forecast"); }}>Open the benchmark</button>
      </header>
      <div className="kpi-grid two">
        <ChartCard title="Repair SLA by replenishment policy" note="Due repairs with parts by their need date, pooled over all scenarios." testId="kpi-net-sla">
          <Columns yMax={1} fmt={(v) => pct(v, 1)} tickFmt={(v) => pct(v)} target={{ value: TARGET, label: `Target ${pct(TARGET)}` }} categories={cats} colorOf={slaColor}
            series={[{ id: "v", label: "On time", color: STATUS_COLOR.ready }]}
            values={Object.fromEntries(ids.map((id) => [id, { v: R.service[id].pooled_on_time_rate }]))} />
        </ChartCard>
        <ChartCard title="Mean operating cost by policy" note="Waiting, freight, holding, and donor cost per scenario." testId="kpi-net-cost">
          <Columns stacked yMax={Math.ceil(Math.max(...ids.map((id) => R.summary[id].total_cost.mean)) / 100) * 100} fmt={(v) => money(v)} categories={cats}
            series={[
              { id: "waiting", label: "Waiting", color: STATUS_COLOR.waiting },
              { id: "freight", label: "Freight", color: "#3f5a70" },
              { id: "holding", label: "Holding", color: "#9dbfe0" },
              { id: "donor", label: "Donor waiting", color: STATUS_COLOR.delayed },
            ]}
            values={Object.fromEntries(ids.map((id) => [id, R.cost_parts_mean[id]]))} />
        </ChartCard>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- job explanation */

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

