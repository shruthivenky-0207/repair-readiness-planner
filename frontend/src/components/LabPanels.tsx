import { useEffect, useState } from "react";
import type { InterviewResult, OptionResult } from "../api/types";
import { money } from "../lib/format";
import type { Bay, BayStatus } from "../scene/LabScene";

type OptionId = OptionResult["id"];
export const OPTION_NAME: Record<OptionId, string> = { wait: "Wait", transfer: "Transfer", expedite: "Expedite" };
const STATUS: Record<string, BayStatus> = { scheduled: "booked", open: "waiting", ready: "ready", completed: "done" };
const STATUS_TEXT: Record<BayStatus, string> = { booked: "booked later", waiting: "kit missing", ready: "parts-ready", done: "repair done" };

/** Bays at the focus center for one option on one day, straight from the recorded frame. */
export function baysAt(result: InterviewResult, opt: OptionResult, day: number): Bay[] {
  const frame = opt.frames[Math.min(day, opt.frames.length - 1)];
  return opt.jobs
    .filter((j) => j.location === result.snapshot.focus_location)
    .map((j) => ({
      id: j.id,
      label: j.label,
      status: STATUS[frame.jobs[j.id]?.status ?? "scheduled"] ?? "booked",
      requestedDay: j.requested_day,
      readyDay: j.ready_day,
    }));
}

/**
 * Keyboard-selectable bay board. Mirrors the bays drawn in the scene and works the same in the 2D fallback.
 * In compare mode it shows one row per side, so both traces stay visible while the scene shows one side.
 */
export function BayBoard({ rows, selected, highlighted, onSelect, day }: {
  rows: { key: string; label: string; color: string; bays: Bay[]; primary: boolean }[];
  selected: string | null;
  highlighted: string[];
  onSelect: (id: string | null) => void;
  day: number;
}) {
  return (
    <div className="bay-board" data-testid="bay-board" role="group" aria-label={`Prairie Ridge job bays on day ${day}`}>
      {rows.map((r) => (
        <div className={`bay-row${r.primary ? " primary" : ""}`} key={r.key} data-testid={`bay-row-${r.key}`}>
          <span className="bay-row-name"><i className="sw" style={{ background: r.color }} />{r.label}</span>
          <div className="bay-cells">
            {r.bays.map((b) => (
              <button key={b.id} className={`bay-cell ${b.status}${highlighted.includes(b.id) ? " hi" : ""}`}
                aria-pressed={selected === b.id} data-testid={r.primary ? `bay-${b.id}` : `bay-other-${b.id}`} data-status={b.status}
                onClick={() => onSelect(selected === b.id ? null : b.id)}
                title={`${b.id}, ${b.label}: ${STATUS_TEXT[b.status]}${b.readyDay !== null ? `, parts-ready day ${b.readyDay}` : ""}`}>
                <b>{b.id.split("-").pop()}</b>
                <span>{STATUS_TEXT[b.status]}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Where the selected job's mounting kit can come from, and the day each option makes it parts-ready. */
export function JobTrace({ result, jobId, shown, day, onShowSources, onClose }: {
  result: InterviewResult;
  jobId: string;
  shown: OptionId;
  day: number;
  onShowSources: () => void;
  onClose: () => void;
}) {
  const jobs = Object.fromEntries(result.options.map((o) => [o.id, o.jobs.find((j) => j.id === jobId)]));
  const job = jobs[shown];
  if (!job) return null;
  const d = result.snapshot.delayed_shipment;
  const waitReady = jobs.wait?.ready_day ?? null;
  const opt = result.options.find((o) => o.id === shown)!;
  const frameJob = opt.frames[Math.min(day, opt.frames.length - 1)].jobs[jobId];
  const status = STATUS[frameJob?.status ?? "scheduled"];
  const fromShelf = waitReady !== null && waitReady <= 0;
  const row = (o: OptionResult) => {
    const rd = jobs[o.id]?.ready_day ?? null;
    const sooner = rd !== null && (waitReady === null || rd < waitReady);
    const src = o.id === "wait" ? `${d.id} from Trinity DC, ${d.qty} kits` : `${o.action.qty} kits from ${o.action.source === "SC-CDH" ? "Cedar Hollow" : "Trinity DC"}`;
    const when = o.id === "wait" ? `due day ${d.original_eta_day}, now day ${d.eta_day}` : o.action.qty ? `arrive day ${o.action.eta_day}` : "not feasible";
    return (
      <tr key={o.id} className={o.id === shown ? "shown" : ""} data-testid={`trace-${o.id}`}>
        <td>{OPTION_NAME[o.id]}</td>
        <td>{src}<div className="muted">{when}</div></td>
        <td className={rd === null ? "waiting" : sooner ? "ready" : ""}>{rd === null ? "not ready" : `day ${rd}`}{sooner && !fromShelf ? <div className="muted">{(waitReady ?? 0) - rd} days sooner</div> : null}</td>
      </tr>
    );
  };
  return (
    <section className="block trace" aria-label={`Kit trace for ${jobId}`} data-testid="job-trace">
      <header>
        <h3>{jobId}: {STATUS_TEXT[status]} on day {day}</h3>
        <button className="btn ghost" onClick={onClose} aria-label="Close job trace">Close</button>
      </header>
      <p className="small">
        {job.label}, requested day {job.requested_day}. Actuator: on the Prairie Ridge shelf.{" "}
        {fromShelf ? "Mounting kit: reserved from the one kit on the shelf on day 0."
          : status === "ready" || status === "done" ? <>Mounting kit: reserved on day {job.ready_day} under {OPTION_NAME[shown].toLowerCase()}.</>
          : status === "booked" ? <>Not requested yet: the job opens on day {job.requested_day}.</>
          : <>Mounting kit: <b className="t-short">missing</b> until a shipment lands.</>}
      </p>
      {!fromShelf && (
        <>
          <table className="cmp trace-table">
            <thead><tr><th>Option</th><th>Kit source</th><th>This job ready</th></tr></thead>
            <tbody>{result.options.map(row)}</tbody>
          </table>
          <button className="btn" onClick={onShowSources} data-testid="trace-kit">Show kit sources on the map</button>
        </>
      )}
    </section>
  );
}

/**
 * Cost of one waiting job-day, with the transfer and expedite break-even and an explicit tie at that point.
 * Typing is debounced so one request goes out per pause, and the latest request wins.
 */
export function WaitingCost({ result, loading, onChange }: { result: InterviewResult; loading: boolean; onChange: (cost: number) => void }) {
  const cost = result.inputs.job_day_cost;
  const pw = result.ranking.pairwise;
  const [text, setText] = useState(String(cost));
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => { if (pending === null) setText(String(+cost.toFixed(4))); }, [cost, pending]);
  useEffect(() => {
    if (pending === null) return;
    const id = setTimeout(() => { onChange(pending); setPending(null); }, 350);
    return () => clearTimeout(id);
  }, [pending, onChange]);
  const set = (v: number) => { const c = Math.max(0, Math.min(200, Math.round(v * 100) / 100)); setText(String(c)); setPending(c); };
  const be = pw?.break_even_job_day_cost ?? null;
  const exact = pw?.break_even_exact ?? be;
  const tied = result.ranking.tied ?? [];
  const atBreakEven = exact !== null && Math.abs(cost - exact) < 1e-4;
  // "tie" only for the expedite break-even; another tie (for example wait and transfer) is reported in the tie note
  const side = be === null ? null : tied.includes("expedite") ? "tie" : cost > (exact ?? be) ? "expedite" : "base";
  return (
    <div className="waiting-cost" data-testid="waiting-cost">
      <label>
        Cost of one waiting job-day
        <span className="money-input">
          $<input type="number" min={0} max={200} step={0.25} value={text} data-testid="jobday-input"
            aria-describedby="break-even-note"
            onChange={(e) => { setText(e.target.value); const v = Number(e.target.value); if (e.target.value !== "" && Number.isFinite(v)) set(v); }} />
        </span>
      </label>
      <div className="seg" role="group" aria-label="Waiting cost presets">
        {[10, 15, 20].map((v) => (
          <button key={v} aria-pressed={Math.abs(cost - v) < 1e-9 && pending === null} onClick={() => set(v)} data-testid={`jobday-${v}`}>${v}</button>
        ))}
        <button aria-pressed={atBreakEven && pending === null} disabled={exact === null}
          title={exact === null ? "Expedite avoids no more job-days than transfer here, so there is no break-even" : undefined}
          onClick={() => { if (exact !== null) { setText(String(+exact.toFixed(4))); setPending(exact); } }} data-testid="set-break-even">
          Break-even {be !== null ? money(be, 2) : ""}
        </button>
      </div>
      <p className="small" id="break-even-note" data-testid="break-even-note">
        {be === null ? `No break-even between ${OPTION_NAME[(pw?.base ?? "transfer") as OptionId].toLowerCase()} and expedite in this run.`
          : <>{OPTION_NAME[(pw?.base ?? "transfer") as OptionId]} wins below <b>{money(be, 2)}</b> per job-day, expedite wins above it{side === "tie" ? ", and at exactly that cost they tie; the tie goes to the lower-freight option." : "."}</>}
        {pending !== null || loading ? <span className="muted"> Updating</span> : null}
      </p>
      {tied.length > 1 && (
        <div className="note tie" data-testid="tie-note">
          <b>Tie.</b> {tied.map((t) => OPTION_NAME[t as OptionId] ?? t).join(" and ")} both have a modeled decision cost of {money(result.options.find((o) => o.id === tied[0])?.score ?? 0, 2)}.
        </div>
      )}
    </div>
  );
}
