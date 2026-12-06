import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, QuadraticBezierLine } from "@react-three/drei";
import { useEffect, useMemo, useRef } from "react";
import { LabelOverlay, LabelProjector, type SceneLabel } from "./Labels";
import * as THREE from "three";
import type { Location, Route } from "../api/types";
import { STATE_COLORS, locPos, modeColor, routeCurve, tripFraction } from "./geometry";
import type { CameraSync } from "./cameraSync";

export interface StockRow {
  part: string;
  qty: number;
  color: string;
  size: number;
}

export interface SceneShipment {
  id: string;
  source: string;
  destination: string;
  dispatch: number;
  eta: number;
  qty: number;
  part: string;
  delayed: boolean;
  mode: string;
}

export interface SceneModel {
  locations: Location[];
  routes: Route[];
  stock: Record<string, StockRow[]>;
  backlog: Record<string, { waiting: number; ready: number }>;
  labels: Record<string, string>;
  shipments: SceneShipment[];
  disruptedRoutes: string[];
  activeRoutes: string[];
  focus: string;
  donor?: string;
  /** Locations to outline, for example the source and destination of a reorder. */
  highlight?: string[];
}

export type CameraPreset = "network" | "focus" | "donor" | "dc";

export const PRESETS: Record<CameraPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  network: { pos: [3, 21, 17], target: [1.5, 0, -4.5] },
  focus: { pos: [2.5, 7, 9.5], target: [-0.5, 0, 0.5] },
  donor: { pos: [-3.5, 9, 11], target: [-3.5, 0, 1.5] },
  dc: { pos: [9, 11, 0], target: [3, 0, -8] },
};


type Controls = { target: THREE.Vector3; update: () => void; addEventListener: (e: string, f: () => void) => void; removeEventListener: (e: string, f: () => void) => void };

function CameraRig({ preset, nonce, reducedMotion, sync, syncId }: { preset: CameraPreset; nonce: number; reducedMotion: boolean; sync?: CameraSync; syncId: string }) {
  const { camera, controls } = useThree() as unknown as { camera: THREE.PerspectiveCamera; controls: Controls | null };
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const dragging = useRef(false);
  const seen = useRef(0);

  useEffect(() => {
    const p = PRESETS[preset];
    goal.current = { pos: new THREE.Vector3(...p.pos), target: new THREE.Vector3(...p.target) };
    if (reducedMotion && controls) {
      camera.position.copy(goal.current.pos);
      controls.target.copy(goal.current.target);
      controls.update();
      goal.current = null;
    }
  }, [preset, nonce, reducedMotion, camera, controls]);

  useEffect(() => {
    if (!controls || !sync) return;
    const start = () => { dragging.current = true; goal.current = null; };
    const end = () => { dragging.current = false; };
    const change = () => {
      if (!dragging.current) return;
      sync.pos.copy(camera.position);
      sync.target.copy(controls.target);
      sync.owner = syncId;
      sync.seq += 1;
      seen.current = sync.seq;
    };
    controls.addEventListener("start", start);
    controls.addEventListener("end", end);
    controls.addEventListener("change", change);
    return () => {
      controls.removeEventListener("start", start);
      controls.removeEventListener("end", end);
      controls.removeEventListener("change", change);
    };
  }, [controls, sync, syncId, camera]);

  useFrame((_, dt) => {
    if (!controls) return;
    if (sync && sync.seq !== seen.current && sync.owner !== syncId) {
      seen.current = sync.seq;
      goal.current = null;
      camera.position.copy(sync.pos);
      controls.target.copy(sync.target);
      controls.update();
      return;
    }
    if (!goal.current) return;
    const k = 1 - Math.pow(0.002, dt);
    camera.position.lerp(goal.current.pos, k);
    controls.target.lerp(goal.current.target, k);
    controls.update();
    if (camera.position.distanceTo(goal.current.pos) < 0.05) goal.current = null;
  });
  return null;
}

const DIMS: Record<Location["kind"], [number, number, number]> = {
  service_center: [2.2, 0.85, 1.6],
  regional_dc: [4.0, 1.3, 2.4],
  upstream_dc: [3.2, 2.0, 3.0],
};

function Facility({ loc, stock, backlog, selected, isFocus, isDonor, highlighted, onSelect }: {
  loc: Location;
  stock: StockRow[];
  backlog?: { waiting: number; ready: number };
  selected: boolean;
  isFocus: boolean;
  isDonor: boolean;
  highlighted: boolean;
  onSelect: (id: string) => void;
}) {
  const p = locPos(loc);
  const dims = DIMS[loc.kind];
  const [w, h, d] = dims;
  const center = loc.kind === "service_center";
  const body = center ? (isFocus ? "#f2f4f5" : "#d7dee2") : loc.kind === "regional_dc" ? "#b9c4cb" : "#a3afb7";
  const roof = isFocus ? STATE_COLORS.ink : isDonor ? STATE_COLORS.transfer : center ? "#7d8d98" : "#8e9ba4";
  return (
    <group position={p}>
      <mesh position={[0, h / 2, 0]} castShadow receiveShadow
        onClick={(e) => { e.stopPropagation(); onSelect(loc.id); }}
        onPointerOver={() => (document.body.style.cursor = "pointer")}
        onPointerOut={() => (document.body.style.cursor = "")}>
        <boxGeometry args={dims} />
        <meshStandardMaterial color={body} roughness={0.85} />
      </mesh>
      {center && (
        <>
          {/* flat roof band in the site's role color, and three service bay doors facing the camera */}
          <mesh position={[0, h + 0.04, 0]}>
            <boxGeometry args={[w + 0.12, 0.08, d + 0.12]} />
            <meshStandardMaterial color={roof} />
          </mesh>
          {[-0.62, 0, 0.62].map((x) => (
            <mesh key={x} position={[x, 0.3, d / 2 + 0.005]}>
              <planeGeometry args={[0.46, 0.56]} />
              <meshStandardMaterial color="#5d6b75" />
            </mesh>
          ))}
        </>
      )}
      {loc.kind === "regional_dc" && (
        <>
          {/* sawtooth roof and loading docks mark a warehouse */}
          {[-1.35, -0.45, 0.45, 1.35].map((x) => (
            <mesh key={x} position={[x, h + 0.2, 0]} rotation={[0, 0, Math.PI / 4]}>
              <boxGeometry args={[0.5, 0.5, d]} />
              <meshStandardMaterial color="#a2b0b9" />
            </mesh>
          ))}
          {[-1.4, -0.7, 0, 0.7, 1.4].map((x) => (
            <mesh key={x} position={[x, 0.28, d / 2 + 0.005]}>
              <planeGeometry args={[0.42, 0.5]} />
              <meshStandardMaterial color="#4c5a64" />
            </mesh>
          ))}
        </>
      )}
      {loc.kind === "upstream_dc" && (
        <mesh position={[0, h + 0.35, 0]}>
          <boxGeometry args={[w * 0.7, 0.7, d * 0.7]} />
          <meshStandardMaterial color="#95a2ab" />
        </mesh>
      )}
      {(selected || isFocus || highlighted) && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
          <ringGeometry args={[Math.max(w, d) * 0.82, Math.max(w, d) * 0.82 + 0.12, 48]} />
          <meshBasicMaterial color={selected ? "#1f6feb" : highlighted ? STATE_COLORS.expedite : STATE_COLORS.ink} />
        </mesh>
      )}
      {/* stock rows in front of the building, one cube per unit up to eight */}
      {stock.map((row, ri) =>
        Array.from({ length: Math.min(row.qty, 8) }, (_, i) => (
          <mesh key={`${row.part}-${i}`} position={[-w / 2 + 0.18 + i * 0.27, row.size / 2 + 0.01, d / 2 + 0.38 + ri * 0.4]} castShadow>
            <boxGeometry args={[row.size * 0.9, row.size, row.size]} />
            <meshStandardMaterial color={row.color} roughness={0.6} />
          </mesh>
        )),
      )}
      {/* job pins behind the building: crimson waiting for parts, green parts-ready */}
      {backlog &&
        Array.from({ length: Math.min(backlog.waiting + backlog.ready, 8) }, (_, i) => (
          <mesh key={i} position={[-w / 2 + 0.18 + i * 0.27, 0.3, -d / 2 - 0.35]}>
            <cylinderGeometry args={[0.09, 0.09, 0.6, 12]} />
            <meshStandardMaterial color={i < backlog.ready ? STATE_COLORS.go : STATE_COLORS.short} />
          </mesh>
        ))}
    </group>
  );
}

function ShipmentMarker({ s, t, from, to }: { s: SceneShipment; t: number; from: Location; to: Location }) {
  const curve = useMemo(() => routeCurve(from, to), [from, to]);
  const pos = curve.getPoint(tripFraction(t, s.dispatch, s.eta));
  return (
    <mesh position={pos} castShadow>
      <boxGeometry args={[0.5, 0.36, 0.36]} />
      <meshStandardMaterial color={modeColor(s.mode, s.delayed)} />
    </mesh>
  );
}

export interface NetworkSceneProps {
  model: SceneModel;
  t: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  preset: CameraPreset;
  presetNonce: number;
  reducedMotion: boolean;
  sync?: CameraSync;
  syncId?: string;
  ariaLabel?: string;
}

/** A shipment is drawn only between its recorded dispatch and arrival. */
export const inTransit = (s: SceneShipment, t: number) => t >= s.dispatch && t < s.eta;

export default function NetworkScene({ model, t, selected, onSelect, preset, presetNonce, reducedMotion, sync, syncId = "main", ariaLabel }: NetworkSceneProps) {
  const byId = useMemo(() => Object.fromEntries(model.locations.map((l) => [l.id, l])), [model.locations]);
  const lanes = useMemo(() => {
    // one drawn lane per location pair, colored by the strongest state on it
    const rank = { idle: 0, active: 1, disrupted: 2 } as const;
    const seen = new Map<string, { a: Location; b: Location; state: keyof typeof rank; mode: string }>();
    for (const r of model.routes) {
      if (!byId[r.source] || !byId[r.destination]) continue;
      const key = [r.source, r.destination].sort().join("|");
      const state = model.disruptedRoutes.includes(r.id) ? "disrupted" : model.activeRoutes.includes(r.id) ? "active" : "idle";
      const prev = seen.get(key);
      if (!prev || rank[state] > rank[prev.state]) seen.set(key, { a: byId[r.source], b: byId[r.destination], state, mode: r.mode });
    }
    return [...seen.entries()];
  }, [model.routes, model.disruptedRoutes, model.activeRoutes, byId]);

  const labelRefs = useRef(new Map<string, HTMLDivElement>());
  const labels: SceneLabel[] = useMemo(() => {
    const out: SceneLabel[] = model.locations.map((loc) => {
      const h = DIMS[loc.kind][1] + (loc.kind === "service_center" ? 0.1 : 0.5);
      const extra = model.labels[loc.id];
      return {
        id: `loc-${loc.id}`,
        pos: [loc.x, h + 0.55, loc.z] as [number, number, number],
        className: loc.id === model.focus ? "focus" : loc.id === model.donor ? "donor" : "",
        testId: `label-${loc.id}`,
        content: <><b>{loc.name.replace(" Service Center", "").replace(" Regional DC", " DC").replace(" Upstream DC", " DC")}</b>{extra ? <span>{extra}</span> : null}</>,
      };
    });
    for (const s of model.shipments) {
      if (!inTransit(s, t) || !byId[s.source] || !byId[s.destination]) continue;
      const p = routeCurve(byId[s.source], byId[s.destination]).getPoint(tripFraction(t, s.dispatch, s.eta));
      out.push({
        id: `ship-${s.id}`,
        pos: [p.x, p.y + 0.5, p.z],
        className: `ship ${s.delayed ? "late" : s.mode}`,
        testId: `ship-${s.id}`,
        content: <>{s.qty} {s.part === "KIT-DR" ? "kits" : s.part}{s.delayed ? <em> late</em> : null}, arrives day {s.eta}</>,
      });
    }
    return out;
  }, [model, t, byId]);

  return (
    <>
      <Canvas shadows dpr={[1, 2]} camera={{ position: PRESETS.network.pos, fov: 42 }} onPointerMissed={() => onSelect(null)}
        gl={{ preserveDrawingBuffer: true, antialias: true }} aria-label={ariaLabel ?? "3D network view"}>
        <color attach="background" args={["#e3e8eb"]} />
        <ambientLight intensity={0.8} />
        <directionalLight position={[10, 18, 8]} intensity={1.35} castShadow shadow-mapSize={[1024, 1024]}
          shadow-camera-left={-25} shadow-camera-right={25} shadow-camera-top={25} shadow-camera-bottom={-25} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[2, 0, -6]}>
          <planeGeometry args={[60, 50]} />
          <meshStandardMaterial color="#eef1f3" />
        </mesh>
        <gridHelper args={[60, 30, "#d6dde1", "#e3e8eb"]} position={[2, 0.005, -6]} />
        {lanes.map(([key, { a, b, state, mode }]) => {
          const c = routeCurve(a, b);
          return (
            <QuadraticBezierLine key={key} start={c.v0} mid={c.v1} end={c.v2}
              color={state === "disrupted" ? STATE_COLORS.delay : state === "active" ? modeColor(mode) : STATE_COLORS.route}
              lineWidth={state === "idle" ? 1.4 : 4} dashed={state === "disrupted"} dashSize={0.5} gapSize={0.3} />
          );
        })}
        {model.locations.map((loc) => (
          <Facility key={loc.id} loc={loc} stock={model.stock[loc.id] ?? []} backlog={model.backlog[loc.id]}
            selected={selected === loc.id} isFocus={loc.id === model.focus} isDonor={loc.id === model.donor}
            highlighted={!!model.highlight?.includes(loc.id)} onSelect={onSelect} />
        ))}
        {model.shipments.map((s) =>
          inTransit(s, t) && byId[s.source] && byId[s.destination] ? (
            <ShipmentMarker key={s.id} s={s} t={t} from={byId[s.source]} to={byId[s.destination]} />
          ) : null,
        )}
        <OrbitControls makeDefault maxPolarAngle={Math.PI / 2.15} minDistance={4} maxDistance={60} />
        <CameraRig preset={preset} nonce={presetNonce} reducedMotion={reducedMotion} sync={sync} syncId={syncId} />
        <LabelProjector labels={labels} refs={labelRefs} />
      </Canvas>
      <LabelOverlay labels={labels} refs={labelRefs} />
    </>
  );
}
