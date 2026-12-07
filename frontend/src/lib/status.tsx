/**
 * The one status palette used by every view and the 3D scene. Each status also has a shape and a word,
 * so it never depends on color alone.
 */
export type Status = "ready" | "projected" | "waiting" | "delayed" | "transfer" | "expedite";

export const STATUS_COLOR: Record<Status, string> = {
  ready: "#1f7a4d",
  projected: "#2a6fb0",
  waiting: "#b3263a",
  delayed: "#b7791f",
  transfer: "#0e6f7e",
  expedite: "#5a3fa0",
};

export const STATUS_WORD: Record<Status, string> = {
  ready: "All parts ready",
  projected: "Projected ready",
  waiting: "Waiting for parts",
  delayed: "Delayed",
  transfer: "Transfer",
  expedite: "Expedite",
};

/** Small shape glyph: filled circle with a check (ready), half-filled (projected), open ring (waiting), triangle (delayed). */
export function StatusGlyph({ status, size = 14 }: { status: Status; size?: number }) {
  const c = STATUS_COLOR[status];
  const r = size / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="status-glyph">
      {status === "ready" && <>
        <circle cx={r} cy={r} r={r - 0.5} fill={c} />
        <path d={`M${size * 0.28},${size * 0.52} L${size * 0.44},${size * 0.68} L${size * 0.73},${size * 0.36}`} stroke="#fff" strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {status === "projected" && <>
        <circle cx={r} cy={r} r={r - 1.2} fill="#fff" stroke={c} strokeWidth={1.8} />
        <path d={`M${r},${1.2} A${r - 1.2},${r - 1.2} 0 0 1 ${r},${size - 1.2} Z`} fill={c} />
      </>}
      {status === "waiting" && <circle cx={r} cy={r} r={r - 1.5} fill="#fff" stroke={c} strokeWidth={2.4} />}
      {status === "delayed" && <path d={`M${r},1 L${size - 1},${size - 1.5} L1,${size - 1.5} Z`} fill={c} />}
      {(status === "transfer" || status === "expedite") && <rect x={1} y={r - 2} width={size - 2} height={4} rx={2} fill={c} />}
    </svg>
  );
}

export function StatusTag({ status, children }: { status: Status; children?: React.ReactNode }) {
  return <span className={`status-tag st-${status}`}><StatusGlyph status={status} size={12} />{children ?? STATUS_WORD[status]}</span>;
}
