import { useMemo } from "react";
import type { Decision, DifferenceDetail, SeriesPoint, WindowOutcome } from "../api/types";
import { money, num } from "../lib/format";
import type { CameraPreset, SceneModel } from "../scene/NetworkScene";
import { CameraSync } from "../scene/cameraSync";
import { CameraTools, Viewport, type TimelineState } from "../scene/Stage";

export interface CompareSide {
  key: string;
  label: string;
  color: string;
  model: SceneModel | null;
  series: SeriesPoint[];
  /** Full-run modeled cost and how it was computed, for example "45 + 15 x 12 = 225". */
  modeledCost: number;
  costNote: string;
}

/* ---------- pure helpers, mirrored from backend/rrp/simulation/compare.py ---------- */

export function differenceDays(a: Decision[], b: Decision[]): number[] {
  const byDay = new Map(b.map((d) => [d.day, d]));
  return a.filter((d) => {
    const o = byDay.get(d.day);
    return o && (o.chosen !== d.chosen || (o.detail || "") !== (d.detail || ""));
  }).map((d) => d.day);
}

export function windowOutcome(series: SeriesPoint[], day: number, window: number): WindowOutcome {
  const start = day > 0 ? series[day - 1] : { parts_ready: 0, job_days: 0, freight: 0 };
  const end = series[Math.min(day + window, series.length - 1)];
  return {
    through_day: end.day,
    parts_ready_added: end.parts_ready - start.parts_ready,
    job_days_added: end.job_days - start.job_days,
    freight_added: Math.round((end.freight - start.freight) * 100) / 100,
    waiting_at_end: end.waiting,
  };
}

export function detailAt(a: Decision[], b: Decision[], sa: SeriesPoint[], sb: SeriesPoint[], day: number, window: number): DifferenceDetail | null {
  const da = a.find((d) => d.day === day), db = b.find((d) => d.day === day);
  if (!da || !db) return null;
  return {
    day,
    a: { ...da, outcome: windowOutcome(sa, day, window), state_at_day: sa[day] },
    b: { ...db, outcome: windowOutcome(sb, day, window), state_at_day: sb[day] },
    window_days: window,
  };
}

/* ---------- side-by-side stage ---------- */

export function CompareStage({ sides, tl, reducedMotion, preset, setPreset, nonce, bumpNonce, presets, runId }: {
  sides: [CompareSide, CompareSide];
  tl: TimelineState;
  reducedMotion: boolean;
  preset: CameraPreset;
  setPreset: (p: CameraPreset) => void;
  nonce: number;
  bumpNonce: () => void;
  presets: CameraPreset[];
  runId?: string;
}) {
  const sync = useMemo(() => new CameraSync(), []);
  return (
    <div className="compare" data-testid="compare-stage" data-run={runId ?? ""}>
      <div className="compare-panes">
        {sides.map((s, i) => (
          <div className="pane" key={s.key} data-testid={`pane-${i === 0 ? "a" : "b"}`}>
            <div className="pane-head">
              <i style={{ background: s.color }} aria-hidden />
              <b>{s.label}</b>
              <span className="muted small">day {tl.day}</span>
            </div>
            <div className="scene-wrap">
              {s.model ? (
                <Viewport model={s.model} t={tl.t} selected={null} onSelect={() => undefined} reducedMotion={reducedMotion}
                  preset={preset} presetNonce={nonce} sync={sync} syncId={s.key} ariaLabel={`3D network, ${s.label}`} />
              ) : <div className="empty">Loading</div>}
            </div>
          </div>
        ))}
        <CameraTools presets={presets} preset={preset} setPreset={setPreset} bumpNonce={bumpNonce} />
      </div>
    </div>
  );
}

/** Readable difference of b against a: "$85 lower", "2 more", "Same". */
export function versus(a: number, b: number, fmt: (v: number) => string, nouns: [string, string] = ["lower", "higher"]): { text: string; better: boolean | null } {
  const d = Math.round((b - a) * 100) / 100;
  if (Math.abs(d) < 0.005) return { text: "Same", better: null };
  return { text: `${fmt(Math.abs(d))} ${d < 0 ? nouns[0] : nouns[1]}`, better: d < 0 };
}

/** Selected-day state next to full-run totals. Each block names its scope; the last column names the comparison. */
export function CompareNumbers({ sides, day, costPerJobDay, lastDay, costLabel = "Modeled decision cost" }: {
  sides: [CompareSide, CompareSide]; day: number; costPerJobDay: number; lastDay?: number; costLabel?: string;
}) {
  const [a, b] = sides;
  const pa = a.series[Math.min(day, a.series.length - 1)], pb = b.series[Math.min(day, b.series.length - 1)];
  const ea = a.series[a.series.length - 1], eb = b.series[b.series.length - 1];
  const end = lastDay ?? ea.day;
  const cell = (x: number, y: number, f: (v: number) => string, lowerBetter: boolean, nouns: [string, string]) => {
    const v = versus(x, y, f, nouns);
    const good = v.better === null ? null : lowerBetter ? v.better : !v.better;
    return <span className={good === null ? "muted" : good ? "pos" : "neg"}>{v.text}</span>;
  };
  const rows: [string, (p: SeriesPoint) => number, (v: number) => string, boolean, [string, string]][] = [
    ["Jobs parts-ready so far", (p) => p.parts_ready, (v) => num(v), false, ["fewer", "more"]],
    ["Overdue jobs at close", (p) => p.waiting, (v) => num(v), true, ["fewer", "more"]],
    ["Waiting job-days so far", (p) => p.job_days, (v) => num(v), true, ["fewer", "more"]],
    ["Total simulated freight so far", (p) => p.freight, (v) => money(v), true, ["lower", "higher"]],
  ];
  const vsLabel = `${b.label} vs ${a.label}`;
  return (
    <table className="cmp compare-table" data-testid="compare-numbers">
      <thead>
        <tr><th /><th><i className="sw" style={{ background: a.color }} />{a.label}</th><th><i className="sw" style={{ background: b.color }} />{b.label}</th><th>{vsLabel}</th></tr>
      </thead>
      <tbody>
        <tr className="group"><td colSpan={4}>Selected replay day: close of day {day}</td></tr>
        {rows.map(([label, f, fmt, low, nouns]) => (
          <tr key={label} data-testid={`day-${label.split(" ")[0].toLowerCase()}-${label.split(" ")[1]}`}>
            <td>{label}</td><td>{fmt(f(pa))}</td><td>{fmt(f(pb))}</td><td>{cell(f(pa), f(pb), fmt, low, nouns)}</td>
          </tr>
        ))}
        <tr className="group"><td colSpan={4}>Full run, day 0 through day {end}</td></tr>
        <tr><td>Waiting job-days</td><td>{num(ea.job_days)}</td><td>{num(eb.job_days)}</td><td>{cell(ea.job_days, eb.job_days, (v) => num(v), true, ["fewer", "more"])}</td></tr>
        <tr><td>Total simulated freight</td><td>{money(ea.freight)}</td><td>{money(eb.freight)}</td><td>{cell(ea.freight, eb.freight, (v) => money(v), true, ["lower", "higher"])}</td></tr>
        <tr data-testid="full-run-cost">
          <td>{costLabel}<div className="muted small">waiting job-day at {money(costPerJobDay)}</div></td>
          <td>{money(a.modeledCost)}<div className="muted small">{a.costNote}</div></td>
          <td>{money(b.modeledCost)}<div className="muted small">{b.costNote}</div></td>
          <td>{cell(a.modeledCost, b.modeledCost, (v) => money(v), true, ["lower", "higher"])}</td>
        </tr>
      </tbody>
    </table>
  );
}

const OBS_LABELS: Record<string, string> = {
  unreserved: "Kits on the shelf",
  kits_on_hand: "Kits on the shelf",
  inbound: "Kits inbound",
  backorder: "Kits owed to due jobs",
  position: "Inventory position",
  overdue_jobs: "Jobs overdue",
  jobs_waiting_for_kits: "Jobs a kit would unblock",
  days_to_next_receipt: "Days to next receipt",
  delayed_shipment_eta: "Delayed shipment arrives",
  regime: "Demand regime",
  donor_feasible: "Donor can transfer",
  quoted_lead: "Quoted standard lead (days)",
  need_before_receipt: "Kits needed before next receipt",
  forecast_per_day: "Forecast jobs per day",
};

function Side({ label, color, d, other }: { label: string; color: string; d: DifferenceDetail["a"]; other: DifferenceDetail["a"] }) {
  const obs = Object.entries(d.obs).filter(([k]) => k !== "day" && OBS_LABELS[k]);
  return (
    <div className="diff-side" data-testid="diff-side">
      <h4><i className="sw" style={{ background: color }} />{label}</h4>
      <div className="diff-sec">
        <h5>What it could see</h5>
        <dl className="kv">
          {obs.map(([k, v]) => {
            const changed = other.obs[k] !== undefined && other.obs[k] !== v;
            return (
              <div key={k} className={changed ? "changed" : ""}><dt>{OBS_LABELS[k]}</dt><dd>{v === null ? "none" : String(v)}</dd></div>
            );
          })}
        </dl>
      </div>
      <div className="diff-sec">
        <h5>Feasible options</h5>
        <ul className="menu">
          {d.menu.map((m) => (
            <li key={m.action} className={`${m.action === d.chosen ? "chosen" : ""}${m.feasible ? "" : " off"}`}>
              <span>{m.feasible ? (m.detail || m.action) : `${m.action} (not feasible)`}</span>
              <span className="num">{m.feasible ? money(m.freight) : ""}</span>
              {d.q_values && m.feasible && <span className="num muted">Q {num(d.q_values[m.action], 1)}</span>}
            </li>
          ))}
        </ul>
      </div>
      <div className="diff-sec">
        <h5>Chose</h5>
        <p><b data-testid="diff-chosen">{d.detail || d.chosen}</b></p>
        <p className="small muted">{d.reason}</p>
      </div>
      <div className="diff-sec">
        <h5>What happened, day {d.state_at_day.day} through day {d.outcome.through_day}</h5>
        <dl className="kv">
          <div><dt>Jobs became parts-ready</dt><dd>{d.outcome.parts_ready_added}</dd></div>
          <div className={d.outcome.job_days_added !== other.outcome.job_days_added ? "changed" : ""}><dt>Waiting job-days added</dt><dd data-testid="diff-jobdays">{d.outcome.job_days_added}</dd></div>
          <div className={d.outcome.freight_added !== other.outcome.freight_added ? "changed" : ""}><dt>Freight spent</dt><dd>{money(d.outcome.freight_added)}</dd></div>
          <div><dt>Overdue at close of day {d.outcome.through_day}</dt><dd>{d.outcome.waiting_at_end}</dd></div>
        </dl>
      </div>
    </div>
  );
}

export function DifferencePanel({ detail, labels, colors, title }: { detail: DifferenceDetail; labels: [string, string]; colors: [string, string]; title: string }) {
  return (
    <section className="diff" aria-label="Decision difference" data-testid="difference-panel">
      <header><h3>{title}</h3><span className="small muted">Day {detail.day}. Both runs share the seed and every event before this day's decision.</span></header>
      <div className="diff-cols">
        <Side label={labels[0]} color={colors[0]} d={detail.a} other={detail.b} />
        <Side label={labels[1]} color={colors[1]} d={detail.b} other={detail.a} />
      </div>
    </section>
  );
}
