import { useRef, type ReactNode } from "react";

export interface Series {
  label: string;
  color: string;
  values: (number | null)[];
  step?: boolean;
  dashed?: boolean;
  width?: number;
}

/** Small SVG line chart with direct labels at the line ends. Values share one y axis. */
export function LineChart({
  x, series, height = 220, yLabel, markers, cursor, bars, onScrub, scrubLabel,
}: {
  x: number[];
  series: Series[];
  height?: number;
  yLabel?: string;
  markers?: { x: number; y: number; color: string; label: string; shape?: "up" | "down" | "dot" }[];
  cursor?: number;
  bars?: { values: number[]; color: string; label: string };
  /** When set, click or drag on the plot sets the day; arrow keys step it. */
  onScrub?: (x: number) => void;
  scrubLabel?: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const W = 460, H = height, L = 30, R = 78, T = 12, B = 22;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null)).concat(bars?.values ?? []);
  const yMax = Math.max(1, ...all) * 1.1;
  const yMin = Math.min(0, ...all);
  const xMin = x[0] ?? 0, xMax = x[x.length - 1] ?? 1;
  const sx = (v: number) => L + ((v - xMin) / Math.max(1, xMax - xMin)) * (W - L - R);
  const sy = (v: number) => T + (1 - (v - yMin) / (yMax - yMin)) * (H - T - B);
  const ticks = niceTicks(yMin, yMax);
  const path = (s: Series) => {
    let d = "";
    s.values.forEach((v, i) => {
      if (v === null) return;
      const px = sx(x[i]), py = sy(v);
      if (!d) d = `M${px},${py}`;
      else if (s.step) d += `H${px}V${py}`;
      else d += `L${px},${py}`;
    });
    return d;
  };
  const bw = (W - L - R) / Math.max(1, x.length) * 0.6;
  const fromPointer = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const v = xMin + ((px - L) / (W - L - R)) * (xMax - xMin);
    onScrub?.(Math.max(xMin, Math.min(xMax, Math.round(v))));
  };
  const scrubProps = onScrub ? {
    tabIndex: 0, role: "slider", "aria-label": scrubLabel ?? "Scrub chart day", "aria-valuemin": xMin, "aria-valuemax": xMax,
    "aria-valuenow": Math.round(cursor ?? xMin),
    onPointerDown: (e: React.PointerEvent) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); fromPointer(e); },
    onPointerMove: (e: React.PointerEvent) => { if (e.buttons & 1) fromPointer(e); },
    onKeyDown: (e: React.KeyboardEvent) => {
      const c = Math.round(cursor ?? xMin);
      if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); onScrub(Math.min(xMax, c + 1)); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); onScrub(Math.max(xMin, c - 1)); }
    },
    style: { display: "block", cursor: "ew-resize", touchAction: "none" } as React.CSSProperties,
  } : { role: "img", "aria-label": yLabel ?? "chart", style: { display: "block" } };
  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} width="100%" {...scrubProps} className={onScrub ? "scrub-chart" : undefined}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} stroke="#e1e6e9" />
          <text x={L - 6} y={sy(t) + 4} fontSize={11} textAnchor="end" fill="#66747e">{t}</text>
        </g>
      ))}
      {x.filter((_, i) => i % Math.ceil(x.length / 10) === 0).map((v) => (
        <text key={v} x={sx(v)} y={H - 8} fontSize={11} textAnchor="middle" fill="#66747e">{v}</text>
      ))}
      {bars && bars.values.map((v, i) => v > 0 && (
        <rect key={i} x={sx(x[i]) - bw / 2} y={sy(v)} width={bw} height={sy(0) - sy(v)} fill={bars.color} opacity={0.35} />
      ))}
      {series.map((s) => (
        <path key={s.label} d={path(s)} fill="none" stroke={s.color} strokeWidth={s.width ?? 2}
          strokeDasharray={s.dashed ? "5 4" : undefined} />
      ))}
      {series.map((s, si) => {
        const lastIdx = [...s.values].reverse().findIndex((v) => v !== null);
        if (lastIdx < 0) return null;
        const i = s.values.length - 1 - lastIdx;
        return (
          <text key={s.label} x={W - R + 6} y={sy(s.values[i] as number) + 4 + labelNudge(series, si, sy)} fontSize={11} fill={s.color} fontWeight={600}>
            {s.label}
          </text>
        );
      })}
      {markers?.map((m, i) => (
        <g key={i} transform={`translate(${sx(m.x)},${sy(m.y)})`}>
          {m.shape === "down" ? <path d="M-5,-8 L5,-8 L0,0 Z" fill={m.color} /> :
            m.shape === "up" ? <path d="M-5,8 L5,8 L0,0 Z" fill={m.color} /> : <circle r={4} fill={m.color} />}
          <title>{m.label}</title>
        </g>
      ))}
      {cursor !== undefined && <line x1={sx(cursor)} x2={sx(cursor)} y1={T} y2={H - B} stroke="#1c2730" strokeDasharray="2 3" />}
      {bars && <text x={W - R + 6} y={H - B - 4} fontSize={11} fill={bars.color} fontWeight={600}>{bars.label}</text>}
    </svg>
  );
}

function labelNudge(series: Series[], si: number, sy: (v: number) => number) {
  // push apart end labels that would overlap
  const ends = series.map((s) => {
    const v = [...s.values].reverse().find((x) => x !== null);
    return v === undefined || v === null ? null : sy(v);
  });
  const mine = ends[si];
  if (mine === null) return 0;
  const earlier = ends.slice(0, si).filter((e): e is number => e !== null && Math.abs(e - mine) < 12);
  return earlier.length * 12;
}

function niceTicks(min: number, max: number): number[] {
  const span = max - min;
  const step = span <= 10 ? 2 : span <= 25 ? 5 : span <= 60 ? 10 : span <= 150 ? 25 : Math.pow(10, Math.floor(Math.log10(span)));
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

/** Horizontal bars for comparing a few labelled values. */
export function BarRows({ rows, format, max }: { rows: { label: ReactNode; value: number; color: string; testId?: string }[]; format: (v: number) => string; max?: number }) {
  const m = max ?? Math.max(...rows.map((r) => r.value), 1e-9);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", gap: "4px 8px", alignItems: "center", fontSize: "0.86rem" }}>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "contents" }}>
          <span>{r.label}</span>
          <div style={{ background: "#eef1f3", height: 12, borderRadius: 2 }}>
            <div style={{ width: `${Math.max(0, (r.value / m) * 100)}%`, height: "100%", background: r.color, borderRadius: 2 }} />
          </div>
          <span className="num" data-testid={r.testId}>{format(r.value)}</span>
        </div>
      ))}
    </div>
  );
}
