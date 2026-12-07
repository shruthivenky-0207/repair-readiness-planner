import { useState, type ReactNode } from "react";
import { useWidth } from "./DashCharts";

/*
 * KPI charts for the Leadership dashboard: a donut, a percent gauge with a target tick, horizontal bar rows,
 * and grouped or stacked columns. Every mark has a visible value label, so nothing depends on hover; hover
 * and focus add a short tooltip with the exact numbers.
 */

const AXIS = "#66747e";
const GRID = "#e6eaed";
const TRACK = "#e8ecef";

export interface Segment { id: string; label: string; value: number; color: string }

/** Ring of segments; 2px gaps between segments; the center shows a headline value. */
export function Donut({ segments, size = 168, thickness = 24, center, sub, testId, onSelect, selected }: {
  segments: Segment[]; size?: number; thickness?: number; center: ReactNode; sub?: ReactNode; testId?: string;
  onSelect?: (id: string) => void; selected?: string | null;
}) {
  const total = segments.reduce((a, s) => a + s.value, 0);
  const r = (size - thickness) / 2;
  const C = 2 * Math.PI * r;
  const live = segments.filter((s) => s.value > 0);
  const gap = live.length > 1 ? 3 : 0;
  let acc = 0;
  return (
    <div className="kc-donut" data-testid={testId}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
        aria-label={segments.map((s) => `${s.label} ${s.value}`).join(", ")}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={TRACK} strokeWidth={thickness} />
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {total > 0 && segments.map((s) => {
            const len = (s.value / total) * C;
            const el = s.value > 0 ? (
              <circle key={s.id} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color}
                strokeWidth={selected === s.id ? thickness + 6 : thickness}
                strokeDasharray={`${Math.max(0, len - gap)} ${C}`} strokeDashoffset={-acc}
                style={{ cursor: onSelect ? "pointer" : undefined }} onClick={() => onSelect?.(s.id)}>
                <title>{`${s.label}: ${s.value}`}</title>
              </circle>
            ) : null;
            acc += len;
            return el;
          })}
        </g>
        <text x={size / 2} y={size / 2 + 2} textAnchor="middle" fontSize={size * 0.2} fontWeight={720} fill="#17232d" className="tnum">{center}</text>
        {sub && <text x={size / 2} y={size / 2 + size * 0.15} textAnchor="middle" fontSize={11.5} fill={AXIS}>{sub}</text>}
      </svg>
      <ul className="kc-legend">
        {segments.map((s) => (
          <li key={s.id}>
            <button type="button" className={selected === s.id ? "on" : ""} onClick={() => onSelect?.(s.id)} disabled={!onSelect}
              data-testid={testId ? `${testId}-${s.id}` : undefined}>
              <i style={{ background: s.color }} />{s.label}<b className="tnum">{s.value}</b>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A share from 0 to 1 as an arc, with an optional target tick and the baseline as a thin inner arc. */
export function Gauge({ value, target, base, color, size = 112, thickness = 12, label }: {
  value: number; target?: number; base?: number | null; color: string; size?: number; thickness?: number; label?: string;
}) {
  const r = (size - thickness) / 2;
  const C = 2 * Math.PI * r;
  const rb = r - thickness / 2 - 4;
  const Cb = 2 * Math.PI * rb;
  const c = size / 2;
  const at = (f: number, rr: number) => [c + rr * Math.sin(2 * Math.PI * f), c - rr * Math.cos(2 * Math.PI * f)];
  const v = Math.max(0, Math.min(1, value));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label ?? `${Math.round(v * 100)}%`} className="kc-gauge">
      <circle cx={c} cy={c} r={r} fill="none" stroke={TRACK} strokeWidth={thickness} />
      <circle cx={c} cy={c} r={r} fill="none" stroke={color} strokeWidth={thickness} strokeLinecap={v > 0 && v < 1 ? "round" : "butt"}
        strokeDasharray={`${v * C} ${C}`} transform={`rotate(-90 ${c} ${c})`} />
      {base !== null && base !== undefined && (
        <circle cx={c} cy={c} r={rb} fill="none" stroke="#9aa6ae" strokeWidth={3}
          strokeDasharray={`${Math.max(0, Math.min(1, base)) * Cb} ${Cb}`} transform={`rotate(-90 ${c} ${c})`} />
      )}
      {target !== undefined && (() => {
        const [x1, y1] = at(target, r - thickness / 2 - 2), [x2, y2] = at(target, r + thickness / 2 + 2);
        return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#17232d" strokeWidth={2.5} />;
      })()}
      <text x={c} y={c + 7} textAnchor="middle" fontSize={size * 0.22} fontWeight={720} fill="#17232d" className="tnum">{Math.round(v * 100)}%</text>
    </svg>
  );
}

export interface BarValue { id: string; value: number; color: string; label: string; text?: string; pattern?: boolean }
export interface BarRow { id: string; label: string; sub?: string; values: BarValue[]; note?: ReactNode }

/**
 * Horizontal bars, one row per item, one thin bar per series. Values are labeled at the bar end.
 * Rows are buttons when onSelect is given.
 */
export function BarRows({ rows, max, fmt, onSelect, selected, testId, rowTestId, marker, labelW = 170, valueW = 150 }: {
  rows: BarRow[]; max: number; fmt: (v: number) => string; onSelect?: (id: string) => void; selected?: string | null;
  testId?: string; rowTestId?: (id: string) => string; marker?: { value: number; label: string }; labelW?: number; valueW?: number;
}) {
  const w = (v: number) => `${Math.max(0, Math.min(100, (v / Math.max(1e-9, max)) * 100))}%`;
  return (
    <div className="kc-bars" data-testid={testId} style={{ ["--kc-lw" as string]: `${labelW}px`, ["--kc-vw" as string]: `${valueW}px` }}>
      {rows.map((r) => {
        const body = (
          <>
            <span className="kc-bl"><b>{r.label}</b>{r.sub && <small>{r.sub}</small>}</span>
            <span className="kc-bt">
              {marker && <i className="kc-mark" style={{ left: w(marker.value) }} title={marker.label} />}
              {r.values.map((v) => (
                <span key={v.id} className="kc-bline" title={`${v.label}: ${v.text ?? fmt(v.value)}`}>
                  <span className={`kc-bfill${v.pattern ? " pat" : ""}`} style={{ width: w(v.value), background: v.pattern ? undefined : v.color, borderColor: v.color, color: v.color }} />
                  <span className="kc-bv tnum">{v.text ?? fmt(v.value)}</span>
                </span>
              ))}
            </span>
            {r.note && <span className="kc-bn">{r.note}</span>}
          </>
        );
        return onSelect ? (
          <button key={r.id} type="button" className={`kc-brow${selected === r.id ? " on" : ""}`} aria-pressed={selected === r.id}
            onClick={() => onSelect(r.id)} data-testid={rowTestId?.(r.id)}>{body}</button>
        ) : <div key={r.id} className="kc-brow" data-testid={rowTestId?.(r.id)}>{body}</div>;
      })}
    </div>
  );
}

export interface ColSeries { id: string; label: string; color: string }
export interface ColCategory { id: string; label: string; sub?: string; strong?: boolean }

/** Vertical columns: grouped by default, stacked with `stacked`. One y axis, a value label on each column. */
export function Columns({ categories, series, values, fmt, yMax, height = 220, target, stacked, testId, totalFmt, tickFmt, colorOf }: {
  categories: ColCategory[]; series: ColSeries[]; values: Record<string, Record<string, number | null>>; fmt: (v: number) => string;
  yMax: number; height?: number; target?: { value: number; label: string }; stacked?: boolean; testId?: string; totalFmt?: (v: number) => string;
  tickFmt?: (v: number) => string; colorOf?: (category: string, series: string, v: number) => string;
}) {
  const [ref, W] = useWidth(360);
  const [hover, setHover] = useState<string | null>(null);
  const L = 44, R = 10, T = 18, B = 40;
  const H = height;
  const sy = (v: number) => T + (1 - v / yMax) * (H - T - B);
  const band = (W - L - R) / categories.length;
  const inner = band * 0.62;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  return (
    <div className="dc-plot" ref={ref} data-testid={testId}>
      <svg width={W} height={H} role="img" aria-label={categories.map((c) => `${c.label}: ${series.map((s) => `${s.label} ${values[c.id]?.[s.id] === null || values[c.id]?.[s.id] === undefined ? "n/a" : fmt(values[c.id][s.id] as number)}`).join(", ")}`).join("; ")}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} stroke={GRID} />
            <text x={L - 6} y={sy(t) + 4} fontSize={11} textAnchor="end" fill={AXIS} className="tnum">{(tickFmt ?? fmt)(t)}</text>
          </g>
        ))}
        {categories.map((c, ci) => {
          const x0 = L + ci * band + (band - inner) / 2;
          const bw = stacked ? inner : (inner - (series.length - 1) * 3) / series.length;
          let acc = 0;
          const total = series.reduce((a, s) => a + (values[c.id]?.[s.id] ?? 0), 0);
          return (
            <g key={c.id} onPointerEnter={() => setHover(c.id)} onPointerLeave={() => setHover(null)} data-testid={testId ? `${testId}-${c.id}` : undefined}>
              <rect x={L + ci * band} y={T} width={band} height={H - T - B} fill={hover === c.id ? "#f3f6f8" : "transparent"} />
              {series.map((s, si) => {
                const v = values[c.id]?.[s.id];
                if (v === null || v === undefined) {
                  return stacked ? null : <text key={s.id} x={x0 + si * (bw + 3) + bw / 2} y={sy(0) - 6} fontSize={10.5} textAnchor="middle" fill={AXIS}>n/a</text>;
                }
                const x = stacked ? x0 : x0 + si * (bw + 3);
                const yTop = stacked ? sy(acc + v) : sy(v);
                const h = Math.max(0, (stacked ? sy(acc) : sy(0)) - yTop);
                acc += v;
                return (
                  <g key={s.id}>
                    <rect x={x} y={yTop + (stacked && si > 0 ? 1 : 0)} width={bw} height={Math.max(0, h - (stacked && si > 0 ? 1 : 0))} rx={stacked && si < series.length - 1 ? 0 : 3} fill={colorOf ? colorOf(c.id, s.id, v) : s.color}>
                      <title>{`${c.label}, ${s.label}: ${fmt(v)}`}</title>
                    </rect>
                    {!stacked && <text x={x + bw / 2} y={yTop - 5} fontSize={11} textAnchor="middle" fill="#17232d" fontWeight={650} className="tnum">{fmt(v)}</text>}
                  </g>
                );
              })}
              {stacked && <text x={x0 + inner / 2} y={sy(total) - 5} fontSize={11.5} textAnchor="middle" fill="#17232d" fontWeight={700} className="tnum">{(totalFmt ?? fmt)(total)}</text>}
              <text x={L + ci * band + band / 2} y={H - B + 16} fontSize={11.5} textAnchor="middle" fill="#17232d" fontWeight={c.strong ? 700 : 500}>{c.label}</text>
              {c.sub && <text x={L + ci * band + band / 2} y={H - B + 30} fontSize={10.5} textAnchor="middle" fill={AXIS}>{c.sub}</text>}
            </g>
          );
        })}
        {target && (
          <g>
            <line x1={L} x2={W - R} y1={sy(target.value)} y2={sy(target.value)} stroke="#17232d" strokeDasharray="5 4" strokeWidth={1.3}><title>{target.label}</title></line>
          </g>
        )}
        <line x1={L} x2={W - R} y1={sy(0)} y2={sy(0)} stroke="#b9c3c9" />
      </svg>
      {(series.length > 1 || target || colorOf) && (
        <ul className="dc-legend">
          {!colorOf && series.length > 1 && series.map((s) => <li key={s.id}><i className="kc-sw" style={{ background: s.color }} />{s.label}</li>)}
          {colorOf && <><li><i className="kc-sw" style={{ background: "#1f7a4d" }} />At or above target</li><li><i className="kc-sw" style={{ background: "#b3263a" }} />Below target</li></>}
          {target && <li><i className="kc-dash" />{target.label}</li>}
        </ul>
      )}
    </div>
  );
}
