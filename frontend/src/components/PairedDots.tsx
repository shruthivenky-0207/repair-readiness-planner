/**
 * Paired-dot outcome comparison. One row per metric, each with its own labeled scale and unit, so dollars and
 * job-days are never read on one axis. Baseline is an open ring, the current plan a filled dot; both values and
 * the difference are printed on the row, so the chart reads on a shared screen without hovering.
 */
export interface PairedRow {
  id: string;
  label: string;
  unit: string;
  base: number | null;
  cur: number | null;
  /** Inclusive scale for this row. */
  domain: [number, number];
  fmt: (v: number) => string;
  /** Which direction is better, used for the difference wording. */
  better: "lower" | "higher";
  /** Text when a value is null, such as "still waiting". */
  nullText?: string;
}

export function PairedDots({ rows, baseLabel, curLabel }: { rows: PairedRow[]; baseLabel: string; curLabel: string }) {
  return (
    <div className="pd" data-testid="outcome-chart">
      <div className="pd-legend" aria-hidden="true">
        <span><svg width={14} height={14}><circle cx={7} cy={7} r={5} fill="#fff" stroke="#5c6b75" strokeWidth={2} /></svg>{baseLabel}</span>
        <span><svg width={14} height={14}><circle cx={7} cy={7} r={6} fill="#17232d" /></svg>{curLabel}</span>
      </div>
      {rows.map((r) => <Row key={r.id} r={r} />)}
    </div>
  );
}

function Row({ r }: { r: PairedRow }) {
  const W = 100;
  const [lo, hi] = r.domain;
  const x = (v: number) => ((Math.max(lo, Math.min(hi, v)) - lo) / Math.max(1e-9, hi - lo)) * W;
  const diff = r.base !== null && r.cur !== null ? r.cur - r.base : null;
  const good = diff === null || diff === 0 ? null : (r.better === "lower") === diff < 0;
  const diffText = diff === null ? "" : diff === 0 ? "no change" : `${r.fmt(Math.abs(diff))} ${diff < 0 ? "lower" : "higher"}`;
  const val = (v: number | null) => (v === null ? r.nullText ?? "n/a" : r.fmt(v));
  return (
    <div className="pd-row" data-testid={`pd-${r.id}`}>
      <div className="pd-head">
        <span className="pd-label">{r.label}</span>
        <span className="pd-unit">{r.unit}</span>
      </div>
      <div className="pd-vals tnum">
        <span className="pd-base" data-testid={`pd-${r.id}-base`}>{val(r.base)}</span>
        <span className="pd-arrow" aria-hidden="true">to</span>
        <b className="pd-cur" data-testid={`pd-${r.id}-cur`}>{val(r.cur)}</b>
        <span className={`pd-diff${good === true ? " good" : good === false ? " bad" : ""}`} data-testid={`pd-${r.id}-diff`}>{diffText}</span>
      </div>
      <div className="pd-track">
        <svg viewBox={`-4 0 ${W + 8} 22`} preserveAspectRatio="none" width="100%" height={22} aria-hidden="true">
          <line x1={0} x2={W} y1={11} y2={11} stroke="#d5dce0" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {r.base !== null && r.cur !== null && (
            <line x1={x(r.base)} x2={x(r.cur)} y1={11} y2={11} stroke={good === false ? "#b3263a" : "#1f7a4d"} strokeWidth={3} vectorEffect="non-scaling-stroke" opacity={0.55} />
          )}
        </svg>
        {r.base !== null && <i className="pd-dot base" style={{ left: `${(x(r.base) + 4) / (W + 8) * 100}%` }} />}
        {r.cur !== null && <i className="pd-dot cur" style={{ left: `${(x(r.cur) + 4) / (W + 8) * 100}%` }} />}
        <div className="pd-scale tnum"><span>{r.fmt(lo)}</span><span>{r.fmt(hi)}</span></div>
      </div>
    </div>
  );
}
