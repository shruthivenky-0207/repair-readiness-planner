import type { KeyboardEvent } from "react";
import { STATUS_COLOR } from "../lib/status";
import { tripFraction } from "./geometry";
import type { Selection, TwinModel } from "./TwinScene";

/*
 * 2D plan of the same twin model, used when WebGL is unavailable. Same objects, same selection, same status
 * colors and shapes; every object is a keyboard button.
 */

const KIT: Record<string, string> = { free: STATUS_COLOR.transfer, reserved: STATUS_COLOR.ready, earmarked: STATUS_COLOR.delayed, protected: "#7d8a93" };
const BAY: Record<string, string> = { waiting: STATUS_COLOR.waiting, ready: STATUS_COLOR.ready, booked: "#8c9aa5", done: "#5c6b75" };

function btn(onSelect: (s: Selection) => void, s: Selection, label: string) {
  return {
    role: "button", tabIndex: 0, "aria-label": label, style: { cursor: "pointer" },
    onClick: () => onSelect(s),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s); } },
  };
}

export default function Twin2D({ model, onSelect }: { model: TwinModel; onSelect: (s: Selection) => void }) {
  const sel = (k: Selection["kind"], id: string) => model.selected?.kind === k && model.selected.id === id;
  if (model.scale === "network") {
    const xs = model.sites.map((s) => s.x), zs = model.sites.map((s) => s.z);
    const [x0, x1, z0, z1] = [Math.min(...xs) - 4, Math.max(...xs) + 4, Math.min(...zs) - 4, Math.max(...zs) + 4];
    const W = 640, H = 420;
    const px = (x: number) => ((x - x0) / (x1 - x0)) * W, pz = (z: number) => ((z - z0) / (z1 - z0)) * H;
    const at = (id: string) => model.sites.find((s) => s.id === id)!;
    const col = { delayed: STATUS_COLOR.delayed, transfer: STATUS_COLOR.transfer, expedite: STATUS_COLOR.expedite, idle: "#b9c3c9" };
    return (
      <svg viewBox={`0 0 ${W} ${H}`} className="twin2d" data-testid="twin-2d" aria-label="Network map, 2D">
        {model.routes.map((r) => (
          <line key={`${r.a}${r.b}`} x1={px(at(r.a).x)} y1={pz(at(r.a).z)} x2={px(at(r.b).x)} y2={pz(at(r.b).z)}
            stroke={col[r.state]} strokeWidth={r.state === "idle" ? 4 : 7} strokeDasharray={r.state === "delayed" ? "10 6" : undefined} strokeLinecap="round" />
        ))}
        {model.sites.map((s) => (
          <g key={s.id} {...btn(onSelect, { kind: "site", id: s.id }, s.name)} transform={`translate(${px(s.x)},${pz(s.z)})`}>
            <rect x={-46} y={-20} width={92} height={40} rx={6} fill="#fff" stroke={sel("site", s.id) ? "#1f6feb" : "#17232d"} strokeWidth={sel("site", s.id) ? 3 : 1.5} />
            <text textAnchor="middle" y={5} fontSize={13} fontWeight={650} fill="#17232d">{s.name}</text>
          </g>
        ))}
        {model.trucks.filter((t) => model.t >= t.dispatch && model.t < t.eta).map((t) => {
          const a = at(t.source), b = at(t.destination);
          if (!a || !b) return null;
          const u = tripFraction(model.t, t.dispatch, t.eta);
          const c = t.delayed ? STATUS_COLOR.delayed : t.mode === "transfer" ? STATUS_COLOR.transfer : t.mode === "expedite" ? STATUS_COLOR.expedite : "#3f5a70";
          return (
            <g key={t.id} {...btn(onSelect, { kind: "shipment", id: t.id }, `Shipment ${t.id}`)} transform={`translate(${px(a.x + (b.x - a.x) * u)},${pz(a.z + (b.z - a.z) * u)})`}>
              <rect x={-12} y={-8} width={24} height={16} rx={3} fill={c} stroke={sel("shipment", t.id) ? "#1f6feb" : "#fff"} strokeWidth={2} />
            </g>
          );
        })}
      </svg>
    );
  }
  const W = 680, H = 480, sx = W / 34, sz = H / 24;
  const X = (x: number) => (x + 17) * sx, Z = (z: number) => (z + 12) * sz;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="twin2d" data-testid="twin-2d" aria-label={`${model.siteName} floor plan, 2D`}>
      <rect x={0} y={0} width={W} height={H} fill="#e9edef" stroke="#17232d" />
      <g {...btn(onSelect, { kind: "dock", id: model.docked?.id ?? "dock" }, "Receiving dock")}>
        <rect x={X(-17)} y={Z(-9)} width={6 * sx} height={10 * sz} fill="#dfe4e7" stroke="#e8b923" strokeWidth={2} />
        <text x={X(-14)} y={Z(-9) + 16} textAnchor="middle" fontSize={12}>Receiving dock</text>
        {model.docked && <text x={X(-14)} y={Z(-4)} textAnchor="middle" fontSize={11} fill="#17232d">{model.docked.id} unloading</text>}
      </g>
      <g>
        <rect x={X(-9)} y={Z(-9.5)} width={14 * sx} height={6 * sz} fill="#f4f6f7" stroke="#2f5f8f" />
        <text x={X(-2)} y={Z(-9.5) + 15} textAnchor="middle" fontSize={12}>Parts storage</text>
        <g {...btn(onSelect, { kind: "shelf", id: "kits" }, `Mounting kit bin, ${model.kits.length} kits`)}>
          <rect x={X(-4.4)} y={Z(-8)} width={4.6 * sx} height={2.2 * sz} fill="#fff" stroke={sel("shelf", "kits") ? "#1f6feb" : "#0e6f7e"} strokeWidth={sel("shelf", "kits") ? 3 : 1.5} />
          {model.kits.map((k, i) => <rect key={i} x={X(-4.2) + (i % 6) * 15} y={Z(-7.7) + Math.floor(i / 6) * 15} width={12} height={12} fill={KIT[k.state]} />)}
        </g>
        <g {...btn(onSelect, { kind: "actuators", id: "actuators" }, `Actuator bin, ${model.actuators} actuators`)}>
          <rect x={X(-8.6)} y={Z(-8)} width={3.8 * sx} height={2.2 * sz} fill="#fff" stroke="#3f5a70" />
          {Array.from({ length: model.actuators }, (_, i) => <rect key={i} x={X(-8.4) + (i % 5) * 15} y={Z(-7.7) + Math.floor(i / 5) * 15} width={12} height={12} fill="#a98552" />)}
        </g>
      </g>
      <g {...btn(onSelect, { kind: "staging", id: "staging" }, "Dispatch staging")}>
        <rect x={X(6)} y={Z(-9)} width={6 * sx} height={5 * sz} fill="#f4f6f7" stroke="#e8b923" strokeWidth={2} />
        <text x={X(9)} y={Z(-9) + 15} textAnchor="middle" fontSize={12}>Dispatch staging</text>
        {Array.from({ length: model.staged }, (_, i) => <rect key={i} x={X(6.6) + i * 15} y={Z(-6.5)} width={12} height={12} fill={STATUS_COLOR.transfer} />)}
      </g>
      {model.siteKind === "service_center" && model.bays.map((b, i) => (
        <g key={b.id} {...btn(onSelect, { kind: "bay", id: b.id }, `${b.id}, ${b.status}`)}>
          <rect x={X(-12.5 + i * 4.25)} y={Z(3.2)} width={3.9 * sx} height={7 * sz} fill="#fff" stroke={sel("bay", b.id) ? "#1f6feb" : BAY[b.status]} strokeWidth={sel("bay", b.id) ? 4 : 2.5} />
          {b.status === "waiting"
            ? <circle cx={X(-12.5 + i * 4.25) + 1.95 * sx} cy={Z(4.4)} r={9} fill="#fff" stroke={BAY[b.status]} strokeWidth={3} />
            : <circle cx={X(-12.5 + i * 4.25) + 1.95 * sx} cy={Z(4.4)} r={9} fill={BAY[b.status]} />}
          <text x={X(-12.5 + i * 4.25) + 1.95 * sx} y={Z(7)} textAnchor="middle" fontSize={12} fontWeight={650}>{b.id}</text>
          <text x={X(-12.5 + i * 4.25) + 1.95 * sx} y={Z(8.3)} textAnchor="middle" fontSize={11}>{b.status === "waiting" ? "waiting" : b.status === "ready" ? "parts ready" : b.status}</text>
        </g>
      ))}
    </svg>
  );
}
