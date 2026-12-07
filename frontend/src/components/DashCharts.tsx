import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";

/** The plot's real width in CSS pixels, so 11px text renders at 11px whatever the card width. */
export function useWidth(fallback = 480): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.max(260, Math.round(el.getBoundingClientRect().width)));
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/**
 * Dashboard charts: plain SVG, one y axis each, thin marks, hover and keyboard tooltips.
 * Identity is never color alone: lines carry end labels, dots carry a shape and a legend.
 */

export type Shape = "circle" | "square" | "diamond" | "triangle";
export interface SeriesSpec { id: string; label: string; color: string; shape?: Shape }

const AXIS = "#66747e";
const GRID = "#e6eaed";

export function niceTicks(min: number, max: number, count = 5): number[] {
  const span = Math.max(1e-9, max - min);
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 0.5) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

function niceDomain(min: number, max: number, zero = false): [number, number] {
  const lo = zero ? Math.min(0, min) : min;
  const pad = (max - lo || Math.abs(max) || 1) * 0.08;
  const t = niceTicks(zero ? lo : lo - pad, max + pad);
  const step = t.length > 1 ? t[1] - t[0] : 1;
  return [zero ? lo : Math.min(t[0], Math.floor((lo - pad) / step) * step), Math.max(t[t.length - 1], Math.ceil((max + pad) / step) * step)];
}

export function Mark({ shape = "circle", x, y, r = 5, color, ring = true }: { shape?: Shape; x: number; y: number; r?: number; color: string; ring?: boolean }) {
  const common = { fill: color, stroke: ring ? "#fff" : "none", strokeWidth: ring ? 2 : 0 };
  if (shape === "square") return <rect x={x - r * 0.9} y={y - r * 0.9} width={r * 1.8} height={r * 1.8} rx={1.5} {...common} />;
  if (shape === "diamond") return <path d={`M${x},${y - r * 1.25}L${x + r * 1.25},${y}L${x},${y + r * 1.25}L${x - r * 1.25},${y}Z`} {...common} />;
  if (shape === "triangle") return <path d={`M${x},${y - r * 1.2}L${x + r * 1.15},${y + r * 0.85}L${x - r * 1.15},${y + r * 0.85}Z`} {...common} />;
  return <circle cx={x} cy={y} r={r} {...common} />;
}

export function Legend({ items }: { items: (SeriesSpec & { note?: string })[] }) {
  return (
    <ul className="dc-legend">
      {items.map((s) => (
        <li key={s.id}>
          <svg width={14} height={14} aria-hidden="true">{s.shape ? <Mark shape={s.shape} x={7} y={7} r={4.5} color={s.color} ring={false} /> : <rect x={1} y={6} width={12} height={2.5} rx={1} fill={s.color} />}</svg>
          {s.label}{s.note && <span className="muted"> {s.note}</span>}
        </li>
      ))}
    </ul>
  );
}

export function ChartCard({ title, note, children, testId, wide }: { title: string; note?: ReactNode; children: ReactNode; testId?: string; wide?: boolean }) {
  return (
    <figure className={`dc-card${wide ? " wide" : ""}`} data-testid={testId}>
      <figcaption><h4>{title}</h4>{note && <p className="dc-note">{note}</p>}</figcaption>
      {children}
    </figure>
  );
}

interface Tip { x: number; y: number; body: ReactNode }
function TipBox({ tip, W, H }: { tip: Tip | null; W: number; H: number }) {
  if (!tip) return null;
  const left = (tip.x / W) * 100;
  return (
    <div className={`dc-tip${left > 60 ? " flip" : ""}`} role="status" data-testid="chart-tip" style={{ left: `${left}%`, top: `${(tip.y / H) * 100}%` }}>
      {tip.body}
    </div>
  );
}

function YAxis({ ticks, sy, L, R, W, fy }: { ticks: number[]; sy: (v: number) => number; L: number; R: number; W: number; fy: (v: number) => string }) {
  return <>{ticks.map((t) => (
    <g key={t}>
      <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} stroke={GRID} />
      <text x={L - 6} y={sy(t) + 4} fontSize={11} textAnchor="end" fill={AXIS} className="tnum">{fy(t)}</text>
    </g>
  ))}</>;
}

/** Separate end labels that would overlap; returns adjusted y positions in the same order. */
function spread(ys: number[], gap = 13): number[] {
  const idx = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < idx.length; k++) if (idx[k].y - idx[k - 1].y < gap) idx[k].y = idx[k - 1].y + gap;
  const out = [...ys];
  idx.forEach(({ y, i }) => { out[i] = y; });
  return out;
}

/* ------------------------------------------------------------------ lines */

export interface LineSeries extends SeriesSpec { values: (number | null)[]; step?: boolean }

export function LinesChart({
  x, series, fx, fy, xTitle, height = 230, cursor, cursorLabel, onPick, pickLabel, points, testId, zero = true, tipTitle, yMax,
}: {
  x: number[]; series: LineSeries[]; fx: (v: number) => string; fy: (v: number) => string; xTitle: string; height?: number;
  cursor?: number; cursorLabel?: string; onPick?: (x: number) => void; pickLabel?: string;
  points?: { x: number; y: number; label: string }[]; testId?: string; zero?: boolean; tipTitle?: (x: number) => string; yMax?: number;
}) {
  const [ref, W] = useWidth();
  const H = height, L = 52, R = 104, T = 14, B = 36;
  const vals = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const [y0, y1] = yMax !== undefined ? [0, yMax] : niceDomain(Math.min(...vals), Math.max(...vals), zero);
  const x0 = x[0], x1 = x[x.length - 1];
  const sx = (v: number) => L + ((v - x0) / Math.max(1e-9, x1 - x0)) * (W - L - R);
  const sy = (v: number) => T + (1 - (v - y0) / Math.max(1e-9, y1 - y0)) * (H - T - B);
  const [hover, setHover] = useState<number | null>(null);
  const path = (s: LineSeries) => {
    let d = "";
    s.values.forEach((v, i) => {
      if (v === null) return;
      const px = sx(x[i]), py = sy(v);
      d += !d ? `M${px},${py}` : s.step ? `H${px}V${py}` : `L${px},${py}`;
    });
    return d;
  };
  const nearest = (px: number) => x.reduce((best, v, i) => (Math.abs(sx(v) - px) < Math.abs(sx(x[best]) - px) ? i : best), 0);
  const fromEvent = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return nearest(((e.clientX - r.left) / r.width) * W);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const i = hover ?? Math.max(0, x.findIndex((v) => v >= (cursor ?? x0)));
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault(); e.stopPropagation();
      setHover(Math.max(0, Math.min(x.length - 1, i + (e.key === "ArrowRight" ? 1 : -1))));
    } else if ((e.key === "Enter" || e.key === " ") && onPick) { e.preventDefault(); onPick(x[i]); }
    else if (e.key === "Escape") setHover(null);
  };
  const ends = series.map((s) => {
    const i = s.values.length - 1 - [...s.values].reverse().findIndex((v) => v !== null);
    return sy(s.values[i] ?? 0);
  });
  const labelY = spread(ends);
  const xt = x.length <= 12 ? x : niceTicks(x0, x1, 7);
  const tip: Tip | null = hover === null ? null : {
    x: sx(x[hover]), y: T + 4,
    body: <>
      <b>{tipTitle ? tipTitle(x[hover]) : fx(x[hover])}</b>
      {[...series].sort((a, b) => (b.values[hover] ?? -Infinity) - (a.values[hover] ?? -Infinity)).map((s) => (
        <div key={s.id} className="dc-tip-row"><i style={{ background: s.color }} />{s.label}<span className="tnum">{s.values[hover] === null ? "n/a" : fy(s.values[hover]!)}</span></div>
      ))}
      {onPick && <div className="dc-tip-hint">Click to use {fx(x[hover])}</div>}
    </>,
  };
  return (
    <div className="dc-plot" ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" tabIndex={0} data-testid={testId}
        role={onPick ? "slider" : "img"} aria-label={pickLabel ?? xTitle}
        {...(onPick ? { "aria-valuemin": x0, "aria-valuemax": x1, "aria-valuenow": cursor ?? x0 } : {})}
        onPointerMove={(e) => setHover(fromEvent(e))} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
        onClick={(e) => onPick?.(x[fromEvent(e as unknown as PointerEvent<SVGSVGElement>)])} onKeyDown={onKey}
        style={{ cursor: onPick ? "pointer" : "crosshair", display: "block" }}>
        <YAxis ticks={niceTicks(y0, y1)} sy={sy} L={L} R={R} W={W} fy={fy} />
        <line x1={L} x2={W - R} y1={sy(y0)} y2={sy(y0)} stroke="#b9c3c9" />
        {xt.map((v) => <text key={v} x={sx(v)} y={H - B + 15} fontSize={11} textAnchor="middle" fill={AXIS} className="tnum">{fx(v)}</text>)}
        <text x={(L + W - R) / 2} y={H - 4} fontSize={11} textAnchor="middle" fill={AXIS}>{xTitle}</text>
        {cursor !== undefined && cursor >= x0 && cursor <= x1 && <>
          <line x1={sx(cursor)} x2={sx(cursor)} y1={T} y2={H - B} stroke="#17232d" strokeWidth={1} />
          {cursorLabel && <text x={sx(cursor) + 4} y={T + 9} fontSize={11} fill="#17232d" fontWeight={600}>{cursorLabel}</text>}
        </>}
        {series.map((s) => <path key={s.id} d={path(s)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" data-series={s.id} />)}
        {points?.map((p, i) => (
          <g key={i}>
            <Mark x={sx(p.x)} y={sy(p.y)} r={4.5} color="#17232d" />
            <text x={sx(p.x)} y={sy(p.y) - 10} fontSize={11} textAnchor="middle" fill="#17232d" fontWeight={600}>{p.label}</text>
          </g>
        ))}
        {series.map((s, i) => (
          <g key={s.id}>
            <rect x={W - R + 6} y={labelY[i] - 4} width={8} height={2.5} rx={1} fill={s.color} />
            <text x={W - R + 18} y={labelY[i]} fontSize={11.5} fill="#17232d" dominantBaseline="middle">{s.label}</text>
          </g>
        ))}
        {hover !== null && <>
          <line x1={sx(x[hover])} x2={sx(x[hover])} y1={T} y2={H - B} stroke="#5c6b75" strokeWidth={1} />
          {series.map((s) => s.values[hover] !== null && <Mark key={s.id} x={sx(x[hover])} y={sy(s.values[hover]!)} r={4} color={s.color} />)}
        </>}
      </svg>
      <TipBox tip={tip} W={W} H={H} />
    </div>
  );
}

/* ---------------------------------------------------------------- scatter */

export interface ScatterPoint extends SeriesSpec { x: number; y: number; lo?: number; hi?: number; tip: ReactNode }

export function ScatterChart({ points, fx, fy, xTitle, yTitle, height = 260, testId, better, xCap }: {
  points: ScatterPoint[]; fx: (v: number) => string; fy: (v: number) => string; xTitle: string; yTitle: string;
  height?: number; testId?: string; better?: string; xCap?: number;
}) {
  const [ref, W] = useWidth();
  const H = height, L = 64, R = 150, T = 16, B = 38;
  const [x0, xRaw] = niceDomain(Math.min(...points.map((p) => p.x)), Math.max(...points.map((p) => p.x)));
  const x1 = xCap !== undefined ? Math.min(xCap, xRaw) : xRaw;
  const [y0, y1] = niceDomain(Math.min(...points.map((p) => p.lo ?? p.y)), Math.max(...points.map((p) => p.hi ?? p.y)));
  const sx = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const sy = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const [hover, setHover] = useState<string | null>(null);
  const labelY = spread(points.map((p) => sy(p.y)), 14);
  const hp = points.find((p) => p.id === hover);
  return (
    <div className="dc-plot" ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${yTitle} against ${xTitle}`} data-testid={testId} style={{ display: "block" }}>
        <YAxis ticks={niceTicks(y0, y1)} sy={sy} L={L} R={R} W={W} fy={fy} />
        {niceTicks(x0, x1, 6).map((t) => <text key={t} x={sx(t)} y={H - B + 15} fontSize={11} textAnchor="middle" fill={AXIS} className="tnum">{fx(t)}</text>)}
        <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="#b9c3c9" />
        <text x={(L + W - R) / 2} y={H - 4} fontSize={11} textAnchor="middle" fill={AXIS}>{xTitle}</text>
        <text x={12} y={(T + H - B) / 2} fontSize={11} textAnchor="middle" fill={AXIS} transform={`rotate(-90 12 ${(T + H - B) / 2})`}>{yTitle}</text>
        {better && <text x={W - R - 4} y={H - B - 8} fontSize={11} textAnchor="end" fill={AXIS}>{better}</text>}
        {points.map((p, i) => (
          <g key={p.id} tabIndex={0} role="button" aria-label={p.label} data-testid={`pt-${p.id}`}
            onPointerEnter={() => setHover(p.id)} onPointerLeave={() => setHover(null)} onFocus={() => setHover(p.id)} onBlur={() => setHover(null)}>
            {p.lo !== undefined && p.hi !== undefined && <>
              <line x1={sx(p.x)} x2={sx(p.x)} y1={sy(p.lo)} y2={sy(p.hi)} stroke={p.color} strokeWidth={1.5} />
              <line x1={sx(p.x) - 4} x2={sx(p.x) + 4} y1={sy(p.lo)} y2={sy(p.lo)} stroke={p.color} strokeWidth={1.5} />
              <line x1={sx(p.x) - 4} x2={sx(p.x) + 4} y1={sy(p.hi)} y2={sy(p.hi)} stroke={p.color} strokeWidth={1.5} />
            </>}
            <circle cx={sx(p.x)} cy={sy(p.y)} r={14} fill="transparent" />
            <Mark shape={p.shape} x={sx(p.x)} y={sy(p.y)} r={hover === p.id ? 7 : 5.5} color={p.color} />
            <text x={sx(p.x) + 11} y={labelY[i]} fontSize={11.5} fill="#17232d" dominantBaseline="middle" fontWeight={hover === p.id ? 650 : 400}>{p.label}</text>
          </g>
        ))}
      </svg>
      <TipBox tip={hp ? { x: sx(hp.x), y: sy(hp.y) + 12, body: hp.tip } : null} W={W} H={H} />
    </div>
  );
}

/* --------------------------------------------------------------- dot rows */

export function DotRows({ rows, series, fx, xTitle, zero, testId }: {
  rows: { label: string; sub?: string; values: Record<string, number> }[]; series: SeriesSpec[];
  fx: (v: number) => string; xTitle: string; zero?: boolean; testId?: string;
}) {
  const [ref, W] = useWidth();
  const rowH = 34, L = 150, R = 24, T = 6, B = 36, H = T + rows.length * rowH + B;
  const all = rows.flatMap((r) => series.map((s) => r.values[s.id]));
  const [x0, x1] = niceDomain(Math.min(...all), Math.max(...all), zero);
  const sx = (v: number) => L + ((v - x0) / (x1 - x0)) * (W - L - R);
  const [hover, setHover] = useState<{ r: number; s: string } | null>(null);
  const tip: Tip | null = hover === null ? null : (() => {
    const row = rows[hover.r];
    return {
      x: sx(row.values[hover.s]), y: T + hover.r * rowH + rowH / 2 + 10,
      body: <>
        <b>{row.label}</b>
        {[...series].sort((a, b) => row.values[a.id] - row.values[b.id]).map((s) => (
          <div key={s.id} className={`dc-tip-row${s.id === hover.s ? " on" : ""}`}><i style={{ background: s.color }} />{s.label}<span className="tnum">{fx(row.values[s.id])}</span></div>
        ))}
      </>,
    };
  })();
  return (
    <div className="dc-plot" ref={ref}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={xTitle} data-testid={testId} style={{ display: "block" }}>
        {niceTicks(x0, x1, 5).map((t) => (
          <g key={t}>
            <line x1={sx(t)} x2={sx(t)} y1={T} y2={H - B} stroke={GRID} />
            <text x={sx(t)} y={H - B + 15} fontSize={11} textAnchor="middle" fill={AXIS} className="tnum">{fx(t)}</text>
          </g>
        ))}
        <text x={(L + W - R) / 2} y={H - 4} fontSize={11} textAnchor="middle" fill={AXIS}>{xTitle}</text>
        {rows.map((row, ri) => {
          const cy = T + ri * rowH + rowH / 2;
          const vs = series.map((s) => row.values[s.id]);
          return (
            <g key={row.label}>
              <text x={0} y={cy - (row.sub ? 5 : 0)} fontSize={12} fill="#17232d" dominantBaseline="middle">{row.label}</text>
              {row.sub && <text x={0} y={cy + 9} fontSize={10.5} fill={AXIS} dominantBaseline="middle">{row.sub}</text>}
              <line x1={sx(Math.min(...vs))} x2={sx(Math.max(...vs))} y1={cy} y2={cy} stroke="#c4ccd2" strokeWidth={2} />
              {series.map((s) => (
                <g key={s.id} tabIndex={0} role="button" aria-label={`${row.label}, ${s.label}: ${fx(row.values[s.id])}`} data-testid={`dot-${ri}-${s.id}`}
                  onPointerEnter={() => setHover({ r: ri, s: s.id })} onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover({ r: ri, s: s.id })} onBlur={() => setHover(null)}>
                  <circle cx={sx(row.values[s.id])} cy={cy} r={12} fill="transparent" />
                  <Mark shape={s.shape} x={sx(row.values[s.id])} y={cy} r={hover?.r === ri && hover.s === s.id ? 6.5 : 5} color={s.color} />
                </g>
              ))}
            </g>
          );
        })}
      </svg>
      <TipBox tip={tip} W={W} H={H} />
    </div>
  );
}
