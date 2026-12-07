import { useMemo, useState } from "react";
import type { InterviewResult, OptionResult } from "../api/types";
import { actionQueue, focusJobs, listIds, partName, readyBy, type Job, type QueueRow } from "../lib/derive";
import { money, num } from "../lib/format";
import { STATUS_COLOR, StatusGlyph, StatusTag } from "../lib/status";
import { OPTION_NAME, useScenario, type OptionId } from "../state/scenario";

/*
 * Planner: what to do today. A ranked action queue on the left stays put while the selected action's detail
 * changes on the right. Below, the repair deadline timeline and the stock-to-action flow for the selected part.
 */

export default function Planner() {
  const s = useScenario();
  const [picked, setPicked] = useState<OptionId | null>(null);
  if (!s.shown || !s.opt) return <div className="empty">{s.error ?? "Running the scenario"}</div>;
  const r = s.shown.result;
  const queue = actionQueue(r, s.net, s.locName);
  const sel = picked ?? s.option;
  const row = queue.find((q) => q.id === sel) ?? queue[0];
  const o = r.options.find((x) => x.id === row.id)!;
  return (
    <div className="planner" data-testid="planner">
      <div className="pl-top">
        <section className="pl-queue" aria-labelledby="queue-title">
          <header className="pl-head">
            <h2 id="queue-title">Today's actions, ranked</h2>
            <span className="small muted">Lowest modeled decision cost first: freight added plus ${r.inputs.job_day_cost} per waiting job-day.</span>
          </header>
          <ol className="queue" data-testid="action-queue">
            {queue.map((q) => <QueueItem key={q.id} q={q} selected={q.id === row.id} onSelect={() => setPicked(q.id)} />)}
          </ol>
        </section>
        <ActionDetail r={r} o={o} row={row} />
      </div>
      <DeadlineTimeline r={r} />
      <StockFlow r={r} o={o} />
    </div>
  );
}

function QueueItem({ q, selected, onSelect }: { q: QueueRow; selected: boolean; onSelect: () => void }) {
  const s = useScenario();
  const isPlan = s.option === q.id;
  return (
    <li className={`qrow${selected ? " on" : ""}${q.feasible ? "" : " off"}`} data-testid={`queue-${q.id}`}>
      <button className="qrow-main" onClick={onSelect} aria-pressed={selected} data-testid={`queue-select-${q.id}`}>
        <span className="qrow-rank tnum">{q.rank}</span>
        <span className="qrow-body">
          <span className="qrow-title">{q.title}</span>
          <span className="qrow-meta tnum">
            {q.id !== "wait" && q.feasible && <>to {s.locName(q.to)}, dispatch day {q.dispatchDay ?? 0}, arrives day {q.arriveDay}. </>}
            {q.helps.length ? <>Helps {listIds(q.helps)}.</> : q.id === "wait" ? "No job gets parts sooner." : "Helps no job sooner."}
          </span>
        </span>
        <span className="qrow-cost tnum"><b>{money(q.score)}</b><span>{money(q.freight)} freight</span></span>
      </button>
      <span className="qrow-tags">
        {q.rank === 1 && <StatusTag status="ready">Ranks first</StatusTag>}
        {isPlan && <span className="tag-plan" data-testid={`plan-tag-${q.id}`}>Current plan</span>}
      </span>
    </li>
  );
}

/* ---------------------------------------------------------------- selected action detail */

function ActionDetail({ r, o, row }: { r: InterviewResult; o: OptionResult; row: QueueRow }) {
  const s = useScenario();
  const cap = r.donor_capacity;
  const f0 = o.frames[0];
  const part = partName(s.net, r.snapshot.focus_part);
  const target = o.id === "transfer" ? "donor" : o.id === "expedite" ? "dc" : "shipment";
  const inspectLabel = o.id === "transfer" ? "Inspect donor stock in Digital Twin" : o.id === "expedite" ? "Inspect Trinity DC in Digital Twin" : "Follow the delayed shipment in Digital Twin";
  const locs = [r.snapshot.focus_location, r.snapshot.donor_location];
  return (
    <section className="pl-detail" aria-labelledby="detail-title" data-testid="action-detail">
      <header className="pl-head">
        <h2 id="detail-title">{OPTION_NAME[o.id as OptionId]}: {row.title}</h2>
        <div className="row-actions">
          {s.option === o.id ? <span className="tag-plan">Current plan</span>
            : <button className="btn primary" onClick={() => s.setOption(o.id as OptionId)} data-testid="use-plan">Use as the plan</button>}
          <button className="btn" onClick={() => s.inspect(target, o.id === "wait" ? r.snapshot.delayed_shipment.id : undefined, o.id === "wait" ? 0 : 0)} data-testid="inspect-action">{inspectLabel}</button>
        </div>
      </header>

      <div className="pl-detail-grid">
        <div>
          <h3>Alternatives</h3>
          <table className="cmp compact" data-testid="alternatives">
            <thead><tr><th scope="col">Option</th><th scope="col">Kits</th><th scope="col">Arrives</th><th scope="col">Ready by day {r.deadline.day}</th><th scope="col">Job-days</th><th scope="col">Cost</th></tr></thead>
            <tbody>
              {r.ranking.order.map((id) => {
                const x = r.options.find((y) => y.id === id)!;
                return (
                  <tr key={id} className={x.id === o.id ? "sel" : ""}>
                    <th scope="row">{OPTION_NAME[x.id as OptionId]}</th>
                    <td className="tnum">{x.action.qty}</td>
                    <td className="tnum">{x.id === "wait" ? `day ${r.snapshot.delayed_shipment.eta_day}` : x.action.qty > 0 ? `day ${x.action.eta_day}` : "none"}</td>
                    <td className="tnum">{readyBy(r, x, r.deadline.day)} of {focusJobs(r, x).length}</td>
                    <td className="tnum">{x.metrics.job_days_waiting}</td>
                    <td className="tnum">{money(x.score)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div>
          <h3>Feasibility</h3>
          <ul className="facts" data-testid="feasibility">
            <li>Short {o.action.shortfall} {part}s until the next scheduled receipt.</li>
            {o.id !== "wait" && <li>Most that can ship: {o.action.max_qty}. Quantity sent: {o.action.qty} = min(shortfall {o.action.shortfall}, feasible {o.action.max_qty}).</li>}
            {o.id !== "wait" && <li>Lead time {o.action.lead_days} {o.action.lead_days === 1 ? "day" : "days"}; {o.action.reason}.</li>}
            {o.id === "wait" && <li>{r.snapshot.delayed_shipment.id} lands day {r.snapshot.delayed_shipment.eta_day} instead of day {r.snapshot.delayed_shipment.original_eta_day}.</li>}
          </ul>
        </div>

        <div>
          <h3>Donor commitments at {s.locName(cap.donor)}</h3>
          <ul className="facts" data-testid="commitments">
            {cap.commitments.map((c) => <li key={c.job_id}><b>{c.job_id}</b>, day {c.requested_day}: {c.qty} kit reserved for its own repair{c.job_id === r.donor_capacity_change?.added_job ? " (added)" : ""}</li>)}
            <li>{cap.protected_qty} kit held as protected reserve.</li>
            <li className="tnum"><b>{cap.feasible_qty} free to transfer</b> = {cap.formula}</li>
          </ul>
        </div>

        <div>
          <h3>Inventory position, day 0</h3>
          <table className="cmp compact inv" data-testid="inventory-position">
            <thead><tr><th scope="col">Site</th><th scope="col">Part</th><th scope="col">On hand</th><th scope="col">Reserved</th><th scope="col">Inbound</th></tr></thead>
            <tbody>
              {locs.flatMap((l) => Object.entries(f0.locations[l]?.parts ?? {}).map(([p, v]) => (
                <tr key={l + p}><th scope="row">{s.locName(l)}</th><td>{partName(s.net, p, false)}</td><td className="tnum">{v.on_hand}</td><td className="tnum">{v.reserved}</td><td className="tnum">{v.inbound}</td></tr>
              )))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- deadline timeline */

function DeadlineTimeline({ r }: { r: InterviewResult }) {
  const s = useScenario();
  const [mode, setMode] = useState<"proposed" | "baseline">("proposed");
  const o = s.opt!;
  const br = s.baseResult, bo = s.baseOpt;
  const run = mode === "baseline" && br && bo ? { r: br, o: bo } : { r, o };
  const horizon = r.inputs.horizon_days - 1;
  const atRisk = useMemo(() => {
    const ids = new Set<string>();
    const late = (j: Job) => j.ready_day === null || j.ready_day > j.need_day;
    focusJobs(r, o).filter(late).forEach((j) => ids.add(j.id));
    if (br && bo) focusJobs(br, bo).filter(late).forEach((j) => ids.add(j.id));
    return [...ids].sort();
  }, [r, o, br, bo]);
  const x = (d: number) => `${(d / (horizon + 1)) * 100}%`;
  const jobs = focusJobs(run.r, run.o);
  return (
    <section className="pl-section" aria-labelledby="dl-title" data-testid="deadline-timeline">
      <header className="pl-head">
        <h2 id="dl-title">Repair deadlines</h2>
        <div className="seg" role="group" aria-label="Plan shown">
          <button aria-pressed={mode === "proposed"} onClick={() => setMode("proposed")} data-testid="dl-proposed">Proposed: {OPTION_NAME[s.option]}</button>
          <button aria-pressed={mode === "baseline"} onClick={() => setMode("baseline")} disabled={!bo} data-testid="dl-baseline">Baseline: {OPTION_NAME[s.baseline.option]}</button>
        </div>
        <span className="small muted dl-key">
          <span><i className="dl-due-key" />need date</span>
          <span><StatusGlyph status="ready" size={11} />parts ready</span>
          <span><i className="dl-gap-key" />days late</span>
        </span>
      </header>
      {atRisk.length === 0 ? <p className="small">No job is late in either run.</p> : (
        <div className="dl" role="list">
          <div className="dl-axis tnum" aria-hidden="true">
            {Array.from({ length: horizon + 1 }, (_, d) => <span key={d} style={{ left: x(d + 0.5) }}>{d}</span>)}
          </div>
          {atRisk.map((id) => {
            const j = jobs.find((k) => k.id === id);
            if (!j) return null;
            const ready = j.ready_day;
            const late = ready === null ? horizon + 1 - j.need_day : ready - j.need_day;
            const end = ready === null ? horizon + 1 : ready;
            return (
              <div key={id} role="listitem" className={`dl-row${s.job === id ? " on" : ""}`} data-testid={`dl-row-${id}`}>
                <button className="dl-name" onClick={() => s.setJob(s.job === id ? null : id)} aria-pressed={s.job === id}>
                  <b>{id}</b><span>{j.label}</span>
                </button>
                <div className="dl-track">
                  {Array.from({ length: horizon + 1 }, (_, d) => <i key={d} className="dl-tick" style={{ left: x(d) }} />)}
                  {late > 0 && <span className="dl-gap" style={{ left: x(j.need_day + 0.5), width: `calc(${x(end - j.need_day)})` }} />}
                  <span className="dl-due" style={{ left: x(j.need_day + 0.5) }} title={`Need date day ${j.need_day}`} />
                  {ready !== null && <span className="dl-ready" style={{ left: x(ready + 0.5), background: late > 0 ? STATUS_COLOR.projected : STATUS_COLOR.ready }} title={`Parts ready day ${ready}`} />}
                  <span className="dl-label tnum" style={{ left: `calc(${x(Math.min(end, horizon) + 0.5)} + 12px)` }} data-testid={`dl-label-${id}`}>
                    {ready === null ? "Still waiting at end of run" : late > 0 ? `${late} ${late === 1 ? "day" : "days"} late` : "on time"}
                  </span>
                </div>
                <button className="btn ghost dl-inspect" onClick={() => s.inspect("bay", id, ready ?? undefined)} aria-label={`Inspect ${id} in Digital Twin`}>Inspect</button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- stock-to-action flow */

function StockFlow({ r, o }: { r: InterviewResult; o: OptionResult }) {
  const s = useScenario();
  const cap = r.donor_capacity;
  const [part, setPart] = useState(r.snapshot.focus_part);
  const parts = [r.snapshot.focus_part, ...Object.keys(o.frames[0].locations[r.snapshot.focus_location]?.parts ?? {}).filter((p) => p !== r.snapshot.focus_part)];
  const transfer = r.options.find((x) => x.id === "transfer")!;
  const moved = o.id === "transfer" ? o.action.qty : 0;
  const helped = o.id === "transfer" ? o.jobs_ready_earlier : [];
  const f0 = o.frames[0];
  const isFocus = part === r.snapshot.focus_part;
  const committed = cap.commitments.flatMap((c) => Array.from({ length: c.qty }, () => c.job_id));
  const blocks = [
    ...committed.map((j) => ({ kind: "committed", label: j })),
    ...Array.from({ length: cap.protected_qty }, () => ({ kind: "protected", label: "reserve" })),
    ...Array.from({ length: cap.feasible_qty }, (_, i) => ({ kind: i < moved ? "moving" : "free", label: i < moved ? "moves" : "free" })),
  ];
  const dest = f0.locations[r.snapshot.focus_location]?.parts[part];
  const donorP = f0.locations[r.snapshot.donor_location]?.parts[part];
  return (
    <section className="pl-section" aria-labelledby="flow-title" data-testid="stock-flow">
      <header className="pl-head">
        <h2 id="flow-title">Stock to action</h2>
        <label className="small">Part{" "}
          <select value={part} onChange={(e) => setPart(e.target.value)} data-testid="flow-part">
            {parts.map((p) => <option key={p} value={p}>{partName(s.net, p, false)}</option>)}
          </select>
        </label>
      </header>
      {isFocus ? (
        <div className="flow">
          <div className="flow-col">
            <button className="flow-site" onClick={() => s.inspect("donor")} data-testid="flow-source">{s.locName(cap.donor)} shelf, day 0</button>
            <div className="flow-blocks" aria-label={`${blocks.length} kits on the Cedar Hollow shelf`}>
              {blocks.map((b, i) => <span key={i} className={`fb fb-${b.kind}`} title={b.label}>{b.kind === "committed" ? b.label.replace("CDH-", "") : ""}</span>)}
            </div>
            <div className="flow-legend tnum" data-testid="flow-split">
              <span className="fl fl-committed"><b>{cap.committed_qty}</b> committed to {listIds(cap.commitments.map((c) => c.job_id))}</span>
              <span className="fl fl-protected"><b>{cap.protected_qty}</b> protected reserve</span>
              <span className="fl fl-free"><b>{cap.feasible_qty}</b> transferable</span>
            </div>
          </div>
          <div className="flow-arrow" aria-hidden="true">
            <span>{moved ? `${moved} kits, day 0 to day ${o.action.eta_day}` : o.id === "transfer" ? "nothing transferable" : `plan is ${OPTION_NAME[o.id as OptionId]}`}</span>
          </div>
          <div className="flow-col">
            <button className="flow-site" onClick={() => s.inspect("shelf")} data-testid="flow-dest">{s.locName(r.snapshot.focus_location)}</button>
            <p className="small tnum">{dest?.on_hand ?? 0} on hand, {dest?.reserved ?? 0} reserved at day 0.</p>
            <div className="flow-jobs">
              {helped.length ? helped.map((j) => (
                <button key={j} className="btn" onClick={() => s.inspect("bay", j, o.action.eta_day ?? undefined)} data-testid={`flow-job-${j}`}>{j}</button>
              )) : <span className="small muted">{o.id === "transfer" ? "No job helped" : `A transfer would move ${transfer.action.qty} and help ${listIds(transfer.jobs_ready_earlier) || "no job"}.`}</span>}
            </div>
            {moved > 0 && <button className="btn ghost" onClick={() => s.inspect("shipment", undefined, 0)} data-testid="flow-shipment">Follow the shipment</button>}
          </div>
        </div>
      ) : (
        <p className="small" data-testid="flow-other">
          {partName(s.net, part, false)}: {dest?.on_hand ?? 0} on hand and {dest?.reserved ?? 0} reserved at {s.locName(r.snapshot.focus_location)};
          {" "}{donorP ? `${donorP.on_hand} on hand at ${s.locName(r.snapshot.donor_location)}` : "none at the donor"}.{" "}
          {(() => {
            const need = focusJobs(r, o).length;
            const have = (dest?.on_hand ?? 0) + (dest?.reserved ?? 0) + (dest?.inbound ?? 0);
            return have >= need ? `${num(have)} on hand, reserved, or inbound cover all ${need} jobs, so no recovery action moves this part.`
              : `${num(have)} on hand, reserved, or inbound for ${need} jobs: ${need - have} short. The recovery options in this scenario move only ${partName(s.net, r.snapshot.focus_part)}s.`;
          })()}
        </p>
      )}
    </section>
  );
}
