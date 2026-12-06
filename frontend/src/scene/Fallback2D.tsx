import type { SceneModel } from "./NetworkScene";
import { STATE_COLORS, modeColor, tripFraction } from "./geometry";

/** Top-down SVG rendering of the same scene model, used when WebGL is unavailable. */
export default function Fallback2D({
  model,
  t,
  selected,
  onSelect,
}: {
  model: SceneModel;
  t: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const xs = model.locations.map((l) => l.x);
  const zs = model.locations.map((l) => l.z);
  const minX = Math.min(...xs) - 4, maxX = Math.max(...xs) + 4;
  const minZ = Math.min(...zs) - 3, maxZ = Math.max(...zs) + 4;
  const W = 800, H = 560;
  const sx = (x: number) => ((x - minX) / (maxX - minX)) * W;
  const sz = (z: number) => ((z - minZ) / (maxZ - minZ)) * H;
  const byId = Object.fromEntries(model.locations.map((l) => [l.id, l]));
  const lanes = new Map<string, { a: string; b: string; state: string; mode: string }>();
  const rank: Record<string, number> = { idle: 0, active: 1, disrupted: 2 };
  for (const r of model.routes) {
    if (!byId[r.source] || !byId[r.destination]) continue;
    const key = [r.source, r.destination].sort().join("|");
    const state = model.disruptedRoutes.includes(r.id) ? "disrupted" : model.activeRoutes.includes(r.id) ? "active" : "idle";
    const prev = lanes.get(key);
    if (!prev || rank[state] > rank[prev.state]) lanes.set(key, { a: r.source, b: r.destination, state, mode: r.mode });
  }
  return (
    <div style={{ position: "absolute", inset: 0 }} data-testid="webgl-fallback">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" role="img" aria-label="2D network map (WebGL unavailable)">
        <rect width={W} height={H} fill="#eef1f3" />
        {[...lanes.values()].map(({ a, b, state, mode }) => (
          <line key={a + b} x1={sx(byId[a].x)} y1={sz(byId[a].z)} x2={sx(byId[b].x)} y2={sz(byId[b].z)}
            stroke={state === "disrupted" ? STATE_COLORS.delay : state === "active" ? modeColor(mode) : STATE_COLORS.route}
            strokeWidth={state === "idle" ? 1.5 : 4} strokeDasharray={state === "disrupted" ? "10 6" : undefined} />
        ))}
        {model.shipments
          .filter((s) => t >= s.dispatch && t < s.eta && byId[s.source] && byId[s.destination])
          .map((s) => {
            const f = tripFraction(t, s.dispatch, s.eta);
            const a = byId[s.source], b = byId[s.destination];
            const x = sx(a.x + (b.x - a.x) * f), y = sz(a.z + (b.z - a.z) * f);
            return (
              <g key={s.id}>
                <rect x={x - 9} y={y - 7} width={18} height={14} fill={modeColor(s.mode, s.delayed)} />
                <text x={x + 12} y={y + 4} fontSize={12}>{s.qty} {s.part === "KIT-DR" ? "kits" : s.part}{s.delayed ? " late" : ""}, arrives day {s.eta}</text>
              </g>
            );
          })}
        {model.locations.map((l) => {
          const bl = model.backlog[l.id];
          return (
            <g key={l.id} onClick={() => onSelect(l.id)} style={{ cursor: "pointer" }}>
              <rect x={sx(l.x) - 26} y={sz(l.z) - 18} width={52} height={36} rx={l.kind === "service_center" ? 4 : 0}
                fill={l.id === model.focus ? "#f2f4f5" : "#c4cfd6"} stroke={selected === l.id ? "#1f6feb" : model.highlight?.includes(l.id) ? STATE_COLORS.expedite : STATE_COLORS.ink}
                strokeWidth={selected === l.id || l.id === model.focus || model.highlight?.includes(l.id) ? 3 : 1} />
              <text x={sx(l.x)} y={sz(l.z) + 34} fontSize={13} textAnchor="middle" fontWeight={650}>{l.name.replace(" Service Center", "")}</text>
              <text x={sx(l.x)} y={sz(l.z) + 50} fontSize={12} textAnchor="middle">{model.labels[l.id]}</text>
              {bl && bl.waiting > 0 && (
                <text x={sx(l.x)} y={sz(l.z) + 4} fontSize={12} textAnchor="middle" fill={STATE_COLORS.short} fontWeight={700}>{bl.waiting} waiting</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
