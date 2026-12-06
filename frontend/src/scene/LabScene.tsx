import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Location } from "../api/types";
import { LabelOverlay, LabelProjector, type SceneLabel } from "./Labels";
import { STATE_COLORS, modeColor, tripFraction } from "./geometry";

/*
 * Disruption Lab diorama. Orthographic isometric view of three sites: Trinity DC, the Cedar Hollow donor,
 * and Prairie Ridge drawn as a cut-away building with one painted bay per repair job. Every state shown here
 * comes from the recorded simulator frame for the current day: bays change status only on the day the
 * simulator records a complete kit reservation, and trucks move only between recorded dispatch and arrival.
 */

export type BayStatus = "booked" | "waiting" | "ready" | "done";
export interface Bay {
  id: string;
  label: string;
  status: BayStatus;
  requestedDay: number;
  readyDay: number | null;
}
export interface LabShipment {
  id: string;
  source: string;
  destination: string;
  dispatch: number;
  eta: number;
  qty: number;
  mode: string;
  delayed: boolean;
}
export interface DonorRack {
  /** Kits physically at the donor today (free plus reserved). */
  onHand: number;
  committed: number;
  protectedQty: number;
  /** Transferable kits already loaded on the transfer truck, drawn as empty slots. */
  shipped: number;
  /** Index of the kit that the added donor repair claims, to mark it. */
  addedIndex: number | null;
}
export type LabView = "network" | "service" | "donor";

export interface LabSceneModel {
  t: number;
  bays: Bay[];
  shelf: { act: number; kit: number };
  donor: DonorRack;
  shipments: LabShipment[];
  /** Road keys ("A|B", sorted) to draw highlighted, with a color. */
  highlightRoads: Record<string, string>;
  highlightBays: string[];
  selectedBay: string | null;
  /** Shipment the camera follows, if any. */
  followId: string | null;
}

export const roadKey = (a: string, b: string) => [a, b].sort().join("|");
const SITES = ["DC-TRN", "SC-CDH", "SC-PRR"];
const ROADS: [string, string][] = [["DC-TRN", "SC-PRR"], ["SC-CDH", "SC-PRR"], ["DC-TRN", "SC-CDH"]];

const C = {
  floor: "#dfe5e8",
  grid: "#cfd7dc",
  slab: "#c3ccd2",
  wall: "#f4f6f7",
  roof: "#2b3944",
  road: "#a7b2b9",
  roadEdge: "#93a0a8",
  vehicle: "#e9edf0",
  cabin: "#7f8f9a",
  done: "#9aa8b1",
};

/* ---------------------------------------------------------------- geometry helpers */

/** A gently bent road between two sites, on the ground plane. */
function roadCurve(a: Location, b: Location): THREE.QuadraticBezierCurve3 {
  const pa = new THREE.Vector3(a.x, 0.02, a.z);
  const pb = new THREE.Vector3(b.x, 0.02, b.z);
  const mid = pa.clone().add(pb).multiplyScalar(0.5);
  const d = pb.clone().sub(pa);
  mid.add(new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(0.08));
  return new THREE.QuadraticBezierCurve3(pa, mid, pb);
}

/** Flat ribbon mesh along a curve, `width` world units wide, from u0 to u1 along the curve. */
function ribbonGeometry(curve: THREE.Curve<THREE.Vector3>, width: number, y: number, u0 = 0, u1 = 1, n = 48) {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const u = u0 + ((u1 - u0) * i) / n;
    const p = curve.getPoint(u);
    const tg = curve.getTangent(u);
    const nx = -tg.z, nz = tg.x;
    const l = Math.hypot(nx, nz) || 1;
    pos.push(p.x + (nx / l) * width / 2, y, p.z + (nz / l) * width / 2, p.x - (nx / l) * width / 2, y, p.z - (nz / l) * width / 2);
    if (i < n) idx.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Bay grid inside Prairie Ridge: three columns, rows as needed. Returns bay centers and the building size. */
export function bayLayout(n: number) {
  const cols = 3, bw = 1.55, bd = 1.45, gap = 0.18;
  const rows = Math.max(2, Math.ceil(n / cols));
  const w = cols * bw + (cols - 1) * gap + 0.9;
  const d = rows * bd + (rows - 1) * gap + 1.3;
  const centers = Array.from({ length: n }, (_, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    return new THREE.Vector3(-w / 2 + 0.45 + bw / 2 + c * (bw + gap), 0, -d / 2 + 0.95 + bd / 2 + r * (bd + gap));
  });
  return { centers, w, d, bw, bd };
}

/* ---------------------------------------------------------------- camera */

const VIEW_DIR = new THREE.Vector3(1, 1.25, 1.05).normalize();

type Controls = { target: THREE.Vector3; update: () => void };

function viewBox(view: LabView, byId: Record<string, Location>, prrSize: { w: number; d: number }): THREE.Vector3[] {
  const pts = (id: string, rx: number, rz: number) => {
    const l = byId[id];
    return [new THREE.Vector3(l.x - rx, 0, l.z - rz), new THREE.Vector3(l.x + rx, 1.6, l.z + rz)];
  };
  if (view === "service") return pts("SC-PRR", prrSize.w / 2 + 0.3, prrSize.d / 2 + 0.3);
  if (view === "donor") return [...pts("SC-CDH", 2.6, 2.6), ...pts("SC-PRR", prrSize.w / 2, prrSize.d / 2)];
  return [...pts("DC-TRN", 3.6, 2.2), ...pts("SC-CDH", 2.6, 2.6), ...pts("SC-PRR", prrSize.w / 2, prrSize.d / 2)];
}

// screen space kept clear for the toolbar (top) and the caption and legend (bottom)
const PAD = { top: 92, bottom: 128, side: 24 };

function fitZoom(points: THREE.Vector3[], size: { width: number; height: number }, margin: number) {
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), VIEW_DIR).normalize();
  const up = new THREE.Vector3().crossVectors(VIEW_DIR, right).normalize();
  const xs = points.map((p) => p.dot(right)), ys = points.map((p) => p.dot(up));
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = Math.max(80, size.width - 2 * PAD.side), h = Math.max(80, size.height - PAD.top - PAD.bottom);
  const zoom = Math.min(w / ((x1 - x0) * margin), h / ((y1 - y0) * margin));
  // center of the projected box, then nudge so the content sits in the clear band between the overlays
  const shift = (PAD.bottom - PAD.top) / 2 / zoom;
  const center = right.multiplyScalar((x0 + x1) / 2).add(up.clone().multiplyScalar((y0 + y1) / 2 - shift));
  return { zoom, center };
}

function CameraRig({ view, nonce, reducedMotion, byId, prrSize, follow }: {
  view: LabView;
  nonce: number;
  reducedMotion: boolean;
  byId: Record<string, Location>;
  prrSize: { w: number; d: number };
  follow: (() => THREE.Vector3 | null) | null;
}) {
  const { camera, controls, size } = useThree() as unknown as { camera: THREE.OrthographicCamera; controls: Controls | null; size: { width: number; height: number } };
  const goal = useRef<{ center: THREE.Vector3; zoom: number } | null>(null);

  useEffect(() => {
    // leave room for the toolbar on top and the legend at the bottom
    goal.current = fitZoom(viewBox(view, byId, prrSize), size, (view === "service" ? 1.08 : 1.06) * (size.width < 640 ? 1.2 : 1));
    if (reducedMotion && controls && goal.current) {
      controls.target.copy(goal.current.center);
      camera.position.copy(goal.current.center.clone().addScaledVector(VIEW_DIR, 60));
      camera.zoom = goal.current.zoom;
      camera.updateProjectionMatrix();
      controls.update();
      goal.current = null;
    }
  }, [view, nonce, reducedMotion, byId, prrSize, size, camera, controls]);

  useFrame((_, dt) => {
    if (!controls) return;
    const f = follow?.();
    if (f) {
      const k = reducedMotion ? 1 : 1 - Math.pow(0.01, dt);
      controls.target.lerp(f, k);
      camera.position.copy(controls.target.clone().addScaledVector(VIEW_DIR, 60));
      controls.update();
      return;
    }
    if (!goal.current) return;
    const k = 1 - Math.pow(0.004, dt);
    controls.target.lerp(goal.current.center, k);
    camera.position.lerp(goal.current.center.clone().addScaledVector(VIEW_DIR, 60), k);
    camera.zoom += (goal.current.zoom - camera.zoom) * k;
    camera.updateProjectionMatrix();
    controls.update();
    if (controls.target.distanceTo(goal.current.center) < 0.02 && Math.abs(camera.zoom - goal.current.zoom) < 0.05) goal.current = null;
  });
  return null;
}

/* ---------------------------------------------------------------- pieces */

function Road({ curve, color, width, dashed, animate }: { curve: THREE.Curve<THREE.Vector3>; color: string; width: number; dashed: boolean; animate: boolean }) {
  const base = useMemo(() => ribbonGeometry(curve, width + 0.14, 0.015), [curve, width]);
  const top = useMemo(() => ribbonGeometry(curve, width, 0.02), [curve, width]);
  const chev = useRef<THREE.Group>(null);
  const N = 14;
  useFrame(({ clock }) => {
    if (!dashed || !chev.current) return;
    const off = animate ? (clock.elapsedTime * 0.06) % (1 / N) : 0;
    chev.current.children.forEach((m, i) => {
      const u = Math.min(0.97, 0.03 + i / N + off);
      const p = curve.getPoint(u), tg = curve.getTangent(u);
      m.position.set(p.x, 0.035, p.z);
      m.rotation.set(-Math.PI / 2, 0, Math.atan2(tg.x, tg.z) + Math.PI);
    });
  });
  return (
    <group>
      <mesh geometry={base} receiveShadow><meshStandardMaterial color={C.roadEdge} /></mesh>
      <mesh geometry={top} receiveShadow><meshStandardMaterial color={color} /></mesh>
      {dashed && (
        <group ref={chev}>
          {Array.from({ length: N }, (_, i) => (
            <mesh key={i}>
              <circleGeometry args={[0.2, 3]} />
              <meshBasicMaterial color="#fff6df" />
            </mesh>
          ))}
        </group>
      )}
    </group>
  );
}

function Truck({ s, t, curve }: { s: LabShipment; t: number; curve: THREE.Curve<THREE.Vector3> }) {
  const u = tripFraction(t, s.dispatch, s.eta);
  const p = curve.getPoint(u), tg = curve.getTangent(u);
  const color = modeColor(s.mode, s.delayed);
  return (
    <group position={[p.x, 0, p.z]} rotation={[0, Math.atan2(tg.x, tg.z), 0]}>
      <mesh position={[0, 0.32, -0.15]} castShadow>
        <boxGeometry args={[0.55, 0.5, 0.9]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.26, 0.45]} castShadow>
        <boxGeometry args={[0.5, 0.38, 0.32]} />
        <meshStandardMaterial color={C.roof} />
      </mesh>
    </group>
  );
}

function Warehouse({ loc }: { loc: Location }) {
  const w = 5.2, d = 2.8, h = 1.25;
  return (
    <group position={[loc.x, 0, loc.z]}>
      <mesh position={[0, h / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial color={C.wall} roughness={0.9} />
      </mesh>
      {[-1.95, -0.65, 0.65, 1.95].map((x) => (
        <mesh key={x} position={[x, h + 0.22, 0]} rotation={[0, 0, Math.PI / 4]} castShadow>
          <boxGeometry args={[0.6, 0.6, d - 0.02]} />
          <meshStandardMaterial color="#c8d1d7" />
        </mesh>
      ))}
      {/* dock doors face Prairie Ridge */}
      {[-1.8, -0.9, 0, 0.9, 1.8].map((x) => (
        <mesh key={x} position={[x, 0.33, d / 2 + 0.005]}>
          <planeGeometry args={[0.6, 0.62]} />
          <meshStandardMaterial color="#4f5d67" />
        </mesh>
      ))}
    </group>
  );
}

function DonorCenter({ loc, rack, pulse }: { loc: Location; rack: DonorRack; pulse: boolean }) {
  const w = 3.4, d = 2.4, h = 1.0;
  const kits = useRef<THREE.Group>(null);
  const t0 = useRef(0);
  useEffect(() => { t0.current = performance.now(); }, [rack.addedIndex, rack.committed]);
  useFrame(() => {
    if (!kits.current || rack.addedIndex === null) return;
    const m = kits.current.children[rack.addedIndex];
    if (!m) return;
    const el = (performance.now() - t0.current) / 1000;
    const s = pulse && el < 1.6 ? 1 + 0.35 * Math.sin(el * Math.PI * 3) * (1 - el / 1.6) : 1;
    m.scale.setScalar(s);
  });
  const color = (i: number) => (i < rack.committed ? STATE_COLORS.ink : i < rack.committed + rack.protectedQty ? "#9aa8b1" : STATE_COLORS.transfer);
  return (
    <group position={[loc.x, 0, loc.z]}>
      <mesh position={[0, h / 2, -0.3]} castShadow receiveShadow>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial color={C.wall} roughness={0.9} />
      </mesh>
      <mesh position={[0, h + 0.05, -0.3]} castShadow>
        <boxGeometry args={[w + 0.15, 0.1, d + 0.15]} />
        <meshStandardMaterial color={STATE_COLORS.transfer} />
      </mesh>
      {[-1.0, 0, 1.0].map((x) => (
        <mesh key={x} position={[x, 0.32, -0.3 + d / 2 + 0.005]}>
          <planeGeometry args={[0.66, 0.6]} />
          <meshStandardMaterial color="#4f5d67" />
        </mesh>
      ))}
      {/* the kit pallet in front: committed (ink), protected reserve (grey), transferable (teal) */}
      <mesh position={[0, 0.04, d / 2 + 0.6]} receiveShadow>
        <boxGeometry args={[3.4, 0.08, 0.8]} />
        <meshStandardMaterial color="#b49a74" />
      </mesh>
      <group ref={kits}>
        {Array.from({ length: Math.min(rack.onHand, 8) }, (_, i) => (
          <mesh key={i} position={[-1.4 + i * 0.4, 0.26, d / 2 + 0.6]} castShadow={i < rack.onHand - rack.shipped}>
            <boxGeometry args={[0.32, 0.32, 0.32]} />
            {i < rack.onHand - rack.shipped
              ? <meshStandardMaterial color={color(i)} />
              : <meshBasicMaterial color={STATE_COLORS.transfer} wireframe />}
          </mesh>
        ))}
      </group>
      {rack.addedIndex !== null && rack.addedIndex < rack.onHand && (
        <mesh position={[-1.4 + rack.addedIndex * 0.4, 0.09, d / 2 + 0.6]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.26, 0.34, 32]} />
          <meshBasicMaterial color={STATE_COLORS.short} />
        </mesh>
      )}
    </group>
  );
}

const STATUS_FLOOR: Record<BayStatus, string> = { booked: "#d3dade", waiting: "#f1d3d8", ready: "#cfe9da", done: "#dfe5e8" };
const STATUS_LINE: Record<BayStatus, string> = { booked: "#9aa8b1", waiting: STATE_COLORS.short, ready: STATE_COLORS.go, done: "#9aa8b1" };

function BayMesh({ bay, center, bw, bd, selected, highlighted, onSelect, animate }: {
  bay: Bay; center: THREE.Vector3; bw: number; bd: number; selected: boolean; highlighted: boolean; onSelect: (id: string) => void; animate: boolean;
}) {
  const group = useRef<THREE.Group>(null);
  const ghost = useRef<THREE.Mesh>(null);
  const changedAt = useRef(0);
  const prev = useRef(bay.status);
  useEffect(() => {
    if (prev.current !== bay.status) changedAt.current = performance.now();
    prev.current = bay.status;
  }, [bay.status]);
  useFrame(({ clock }) => {
    // a short lift when the simulator records the reservation, and a slow pulse on a missing kit
    if (group.current) {
      const el = (performance.now() - changedAt.current) / 1000;
      group.current.position.y = animate && el < 0.7 ? Math.sin((el / 0.7) * Math.PI) * 0.12 : 0;
    }
    if (ghost.current) ghost.current.scale.setScalar(animate ? 1 + 0.07 * Math.sin(clock.elapsedTime * 3) : 1);
  });
  const hasKit = bay.status === "ready" || bay.status === "done";
  const line = selected ? "#1f6feb" : highlighted ? STATE_COLORS.go : STATUS_LINE[bay.status];
  const lw = selected || highlighted ? 0.09 : 0.05;
  const edges: [number, number, number, number][] = [
    [0, -bd / 2, bw, lw], [0, bd / 2, bw, lw], [-bw / 2, 0, lw, bd], [bw / 2, 0, lw, bd],
  ];
  return (
    <group position={[center.x, 0, center.z]}>
      <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow
        onClick={(e) => { e.stopPropagation(); onSelect(bay.id); }}
        onPointerOver={() => (document.body.style.cursor = "pointer")}
        onPointerOut={() => (document.body.style.cursor = "")}>
        <planeGeometry args={[bw, bd]} />
        <meshStandardMaterial color={STATUS_FLOOR[bay.status]} />
      </mesh>
      {edges.map(([x, z, w, d], i) => (
        <mesh key={i} position={[x, 0.04, z]}>
          <boxGeometry args={[w, 0.02, d]} />
          <meshBasicMaterial color={line} />
        </mesh>
      ))}
      <group ref={group}>
        {/* the vehicle on the lift */}
        <mesh position={[-0.22, 0.2, 0.05]} castShadow onClick={(e) => { e.stopPropagation(); onSelect(bay.id); }}>
          <boxGeometry args={[0.62, 0.26, 1.0]} />
          <meshStandardMaterial color={bay.status === "done" ? C.done : C.vehicle} />
        </mesh>
        <mesh position={[-0.22, 0.42, 0.0]} castShadow>
          <boxGeometry args={[0.5, 0.2, 0.52]} />
          <meshStandardMaterial color={C.cabin} />
        </mesh>
        {/* parts pedestals: actuator (blue cylinder) and mounting kit (orange box, or a crimson outline when missing) */}
        {bay.status !== "done" && (
          <>
            <mesh position={[0.45, 0.17, -0.3]} castShadow>
              <cylinderGeometry args={[0.11, 0.11, 0.34, 20]} />
              <meshStandardMaterial color={STATE_COLORS.actuator} />
            </mesh>
            {hasKit ? (
              <mesh position={[0.45, 0.12, 0.2]} castShadow>
                <boxGeometry args={[0.24, 0.24, 0.24]} />
                <meshStandardMaterial color={STATE_COLORS.kit} />
              </mesh>
            ) : bay.status === "waiting" ? (
              <mesh ref={ghost} position={[0.45, 0.13, 0.2]}>
                <boxGeometry args={[0.26, 0.26, 0.26]} />
                <meshBasicMaterial color={STATE_COLORS.short} wireframe />
              </mesh>
            ) : null}
          </>
        )}
      </group>
    </group>
  );
}

function ServiceCenter({ loc, bays, shelf, layout, selectedBay, highlightBays, onSelectBay, animate }: {
  loc: Location; bays: Bay[]; shelf: { act: number; kit: number }; layout: ReturnType<typeof bayLayout>;
  selectedBay: string | null; highlightBays: string[]; onSelectBay: (id: string) => void; animate: boolean;
}) {
  const { w, d, centers, bw, bd } = layout;
  const h = 0.95;
  return (
    <group position={[loc.x, 0, loc.z]}>
      <mesh position={[0, 0.01, 0]} receiveShadow>
        <boxGeometry args={[w, 0.02, d]} />
        <meshStandardMaterial color={C.slab} />
      </mesh>
      {/* cut-away: only the two walls away from the camera are standing */}
      <mesh position={[0, h / 2, -d / 2]} castShadow receiveShadow>
        <boxGeometry args={[w, h, 0.12]} />
        <meshStandardMaterial color={C.wall} />
      </mesh>
      <mesh position={[-w / 2, h / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[0.12, h, d]} />
        <meshStandardMaterial color={C.wall} />
      </mesh>
      <mesh position={[0, h + 0.03, -d / 2]}><boxGeometry args={[w + 0.06, 0.06, 0.2]} /><meshStandardMaterial color={C.roof} /></mesh>
      <mesh position={[-w / 2, h + 0.03, 0]}><boxGeometry args={[0.2, 0.06, d + 0.06]} /><meshStandardMaterial color={C.roof} /></mesh>
      {/* front curb and right curb show the footprint without hiding the bays */}
      <mesh position={[0, 0.06, d / 2]}><boxGeometry args={[w, 0.12, 0.08]} /><meshStandardMaterial color={C.roof} /></mesh>
      <mesh position={[w / 2, 0.06, 0]}><boxGeometry args={[0.08, 0.12, d]} /><meshStandardMaterial color={C.roof} /></mesh>
      {/* parts shelf along the back wall: unreserved actuators and kits */}
      <mesh position={[0, 0.3, -d / 2 + 0.3]} castShadow>
        <boxGeometry args={[w - 0.6, 0.06, 0.32]} />
        <meshStandardMaterial color="#9aa8b1" />
      </mesh>
      {Array.from({ length: Math.min(shelf.act, 9) }, (_, i) => (
        <mesh key={`a${i}`} position={[-w / 2 + 0.55 + i * 0.26, 0.47, -d / 2 + 0.3]} castShadow>
          <cylinderGeometry args={[0.08, 0.08, 0.28, 14]} />
          <meshStandardMaterial color={STATE_COLORS.actuator} />
        </mesh>
      ))}
      {Array.from({ length: Math.min(shelf.kit, 9) }, (_, i) => (
        <mesh key={`k${i}`} position={[w / 2 - 0.55 - i * 0.26, 0.43, -d / 2 + 0.3]} castShadow>
          <boxGeometry args={[0.2, 0.2, 0.2]} />
          <meshStandardMaterial color={STATE_COLORS.kit} />
        </mesh>
      ))}
      {bays.map((b, i) => (
        <BayMesh key={b.id} bay={b} center={centers[i]} bw={bw} bd={bd} selected={selectedBay === b.id}
          highlighted={highlightBays.includes(b.id)} onSelect={onSelectBay} animate={animate} />
      ))}
    </group>
  );
}

/* ---------------------------------------------------------------- scene */

export interface LabSceneProps {
  model: LabSceneModel;
  locations: Location[];
  view: LabView;
  viewNonce: number;
  reducedMotion: boolean;
  onSelectBay: (id: string | null) => void;
  ariaLabel?: string;
}

const STATUS_TEXT: Record<BayStatus, string> = { booked: "booked", waiting: "kit missing", ready: "parts-ready", done: "repair done" };

export default function LabScene({ model, locations, view, viewNonce, reducedMotion, onSelectBay, ariaLabel }: LabSceneProps) {
  const byId = useMemo(() => Object.fromEntries(locations.filter((l) => SITES.includes(l.id)).map((l) => [l.id, l])), [locations]);
  const layout = useMemo(() => bayLayout(model.bays.length), [model.bays.length]);
  const prrSize = useMemo(() => ({ w: layout.w, d: layout.d }), [layout.w, layout.d]);
  const curves = useMemo(() => Object.fromEntries(ROADS.filter(([a, b]) => byId[a] && byId[b]).map(([a, b]) => [roadKey(a, b), roadCurve(byId[a], byId[b])])), [byId]);
  const curveFor = (s: LabShipment) => {
    const c = curves[roadKey(s.source, s.destination)];
    if (!c) return null;
    // curves run from the first sorted id; reverse when the shipment goes the other way
    return roadKey(s.source, s.destination).startsWith(s.source) ? c : new ReversedCurve(c);
  };
  const moving = model.shipments.filter((s) => model.t >= s.dispatch && model.t < s.eta);
  const lateKey = model.shipments.filter((s) => s.delayed && model.t < s.eta).map((s) => roadKey(s.source, s.destination));

  // follow: track the followed truck while it is on the road
  const tRef = useRef(model.t);
  tRef.current = model.t;
  const follow = useMemo(() => {
    const s = model.shipments.find((x) => x.id === model.followId);
    const c = s ? curveFor(s) : null;
    if (!s || !c) return null;
    return () => c.getPoint(tripFraction(tRef.current, s.dispatch, s.eta)).setY(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model.followId, model.shipments, curves]);

  const labelRefs = useRef(new Map<string, HTMLDivElement>());
  const showBays = view === "service" || model.selectedBay !== null || model.highlightBays.length > 0;
  const labels: SceneLabel[] = useMemo(() => {
    const out: SceneLabel[] = [];
    const prr = byId["SC-PRR"], cdh = byId["SC-CDH"], dc = byId["DC-TRN"];
    if (dc) out.push({ id: "dc", pos: [dc.x, 2.1, dc.z], testId: "label-DC-TRN", content: <><b>Trinity DC</b><span>regional stock</span></> });
    if (cdh) {
      const free = Math.max(0, model.donor.onHand - model.donor.committed - model.donor.protectedQty);
      out.push({ id: "cdh", pos: [cdh.x, 1.7, cdh.z - 0.3], className: `donor${model.donor.addedIndex !== null ? " changed" : ""}`, testId: "label-SC-CDH",
        content: <><b>Cedar Hollow</b><span>{model.donor.onHand} on hand {"\u2212"} {model.donor.committed} committed {"\u2212"} {model.donor.protectedQty} protected = {free} transferable</span></> });
    }
    if (prr) {
      const ready = model.bays.filter((b) => b.status === "ready" || b.status === "done").length;
      out.push({ id: "prr", pos: [prr.x - layout.w / 2 + 0.6, 1.5, prr.z - layout.d / 2], className: "focus", testId: "label-SC-PRR",
        content: <><b>Prairie Ridge</b><span>{ready} of {model.bays.length} jobs parts-ready</span></> });
      if (showBays)
        model.bays.forEach((b, i) => {
          const c = layout.centers[i];
          out.push({ id: `bay-${b.id}`, pos: [prr.x + c.x, 0.75, prr.z + c.z], className: `bay ${b.status}${model.selectedBay === b.id ? " sel" : ""}`,
            testId: `bay-label-${b.id}`, content: <><b>{b.id.replace("PRR-", "")}</b> {STATUS_TEXT[b.status]}</> });
        });
    }
    for (const s of moving) {
      const c = curveFor(s);
      if (!c) continue;
      const p = c.getPoint(tripFraction(model.t, s.dispatch, s.eta));
      out.push({ id: `ship-${s.id}`, pos: [p.x, 1.0, p.z], className: `ship ${s.delayed ? "late" : s.mode}`, testId: `ship-${s.id}`,
        content: <>{s.qty} kits{s.delayed ? <em> late</em> : null}, arrives day {s.eta}</> });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, byId, layout, showBays, curves]);

  const animate = !reducedMotion;
  return (
    <>
      <Canvas orthographic shadows dpr={[1, 2]} camera={{ position: [40, 50, 42], zoom: 28, near: 0.1, far: 400 }}
        onPointerMissed={() => onSelectBay(null)} gl={{ preserveDrawingBuffer: true, antialias: true }} aria-label={ariaLabel ?? "3D service network"}>
        <color attach="background" args={[C.floor]} />
        <hemisphereLight args={["#ffffff", "#b9c4cb", 0.9]} />
        <directionalLight position={[14, 22, 9]} intensity={1.25} castShadow shadow-mapSize={[2048, 2048]}
          shadow-camera-left={-20} shadow-camera-right={20} shadow-camera-top={20} shadow-camera-bottom={-20} shadow-bias={-0.0005} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[-1, 0, -3]}>
          <planeGeometry args={[80, 80]} />
          <meshStandardMaterial color={C.floor} />
        </mesh>
        <gridHelper args={[80, 40, C.grid, C.grid]} position={[-1, 0.004, -3]} />
        {ROADS.map(([a, b]) => {
          const k = roadKey(a, b);
          const c = curves[k];
          if (!c) return null;
          const late = lateKey.includes(k);
          const hi = model.highlightRoads[k];
          return (
            <group key={k}>
              {hi && <mesh geometry={ribbonGeometry(c, 1.25, 0.01)}><meshBasicMaterial color={hi} transparent opacity={0.35} /></mesh>}
              <Road curve={c} color={late ? STATE_COLORS.delay : hi ?? C.road} width={late || hi ? 0.62 : 0.5} dashed={late} animate={animate} />
            </group>
          );
        })}
        {byId["DC-TRN"] && <Warehouse loc={byId["DC-TRN"]} />}
        {byId["SC-CDH"] && <DonorCenter loc={byId["SC-CDH"]} rack={model.donor} pulse={animate} />}
        {byId["SC-PRR"] && (
          <ServiceCenter loc={byId["SC-PRR"]} bays={model.bays} shelf={model.shelf} layout={layout} selectedBay={model.selectedBay}
            highlightBays={model.highlightBays} onSelectBay={(id) => onSelectBay(id)} animate={animate} />
        )}
        {moving.map((s) => {
          const c = curveFor(s);
          return c ? <Truck key={s.id} s={s} t={model.t} curve={c} /> : null;
        })}
        <OrbitControls makeDefault enableRotate minAzimuthAngle={0.35} maxAzimuthAngle={1.25} minPolarAngle={0.55} maxPolarAngle={1.1}
          minZoom={10} maxZoom={160} screenSpacePanning />
        <CameraRig view={view} nonce={viewNonce} reducedMotion={reducedMotion} byId={byId} prrSize={prrSize} follow={follow} />
        <LabelProjector labels={labels} refs={labelRefs} />
      </Canvas>
      <LabelOverlay labels={labels} refs={labelRefs} />
    </>
  );
}

class ReversedCurve extends THREE.Curve<THREE.Vector3> {
  constructor(private c: THREE.Curve<THREE.Vector3>) { super(); }
  getPoint(u: number, target = new THREE.Vector3()) { return target.copy(this.c.getPoint(1 - u)); }
}
