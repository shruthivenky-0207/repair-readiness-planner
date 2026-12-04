import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls, QuadraticBezierLine } from "@react-three/drei";
import { useEffect, useMemo, useRef } from "react";
import { LabelOverlay, LabelProjector, type SceneLabel } from "./Labels";
import * as THREE from "three";
import type { Location, Route } from "../api/types";
import { STATE_COLORS, locPos, routeCurve, tripFraction } from "./geometry";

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
}

export type CameraPreset = "network" | "focus" | "donor" | "dc";

const PRESETS: Record<CameraPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  network: { pos: [4, 22, 20], target: [2, 0, -5] },
  focus: { pos: [3, 7, 9], target: [0, 0, 0] },
  donor: { pos: [-3.5, 8, 11], target: [-3.5, 0, 1.5] },
  dc: { pos: [8, 10, -1], target: [3, 0, -9] },
};

function CameraRig({ preset, nonce, reducedMotion }: { preset: CameraPreset; nonce: number; reducedMotion: boolean }) {
  const { camera, controls } = useThree() as unknown as {
    camera: THREE.PerspectiveCamera;
    controls: { target: THREE.Vector3; update: () => void } | null;
  };
  const goal = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);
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
  useFrame((_, dt) => {
    if (!goal.current || !controls) return;
    const k = 1 - Math.pow(0.002, dt);
    camera.position.lerp(goal.current.pos, k);
    controls.target.lerp(goal.current.target, k);
    controls.update();
    if (camera.position.distanceTo(goal.current.pos) < 0.05) goal.current = null;
  });
  return null;
}

function Facility({
  loc,
  stock,
  backlog,
  selected,
  isFocus,
  isDonor,
  onSelect,
}: {
  loc: Location;
  stock: StockRow[];
  backlog?: { waiting: number; ready: number };
  selected: boolean;
  isFocus: boolean;
  isDonor: boolean;
  onSelect: (id: string) => void;
}) {
  const p = locPos(loc);
  const dims: [number, number, number] =
    loc.kind === "service_center" ? [2.2, 0.9, 1.6] : loc.kind === "regional_dc" ? [3.6, 1.4, 2.4] : [3.0, 2.2, 3.0];
  const body = loc.kind === "service_center" ? (isFocus ? "#e7ecef" : "#cfd8de") : loc.kind === "regional_dc" ? "#b5c2cb" : "#9aa8b2";
  return (
    <group position={p}>
      <mesh
        position={[0, dims[1] / 2, 0]}
        castShadow
        onClick={(e) => {
          e.stopPropagation();
          onSelect(loc.id);
        }}
        onPointerOver={() => (document.body.style.cursor = "pointer")}
        onPointerOut={() => (document.body.style.cursor = "")}
      >
        <boxGeometry args={dims} />
        <meshStandardMaterial color={body} roughness={0.85} />
      </mesh>
      {loc.kind === "regional_dc" &&
        [-1, 0, 1].map((i) => (
          <mesh key={i} position={[i * 1.1, dims[1] + 0.18, 0]} rotation={[0, 0, Math.PI / 4]}>
            <boxGeometry args={[0.45, 0.45, dims[2]]} />
            <meshStandardMaterial color="#a4b2bc" />
          </mesh>
        ))}
      {loc.kind === "service_center" && (
        <mesh position={[0, dims[1] + 0.04, 0]}>
          <boxGeometry args={[dims[0] + 0.15, 0.08, dims[2] + 0.15]} />
          <meshStandardMaterial color={isFocus ? STATE_COLORS.ink : isDonor ? "#55707f" : "#7d8d98"} />
        </mesh>
      )}
      {(selected || isFocus) && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
          <ringGeometry args={[Math.max(dims[0], dims[2]) * 0.85, Math.max(dims[0], dims[2]) * 0.85 + 0.12, 48]} />
          <meshBasicMaterial color={selected ? "#1f6feb" : STATE_COLORS.ink} />
        </mesh>
      )}
      {/* stock rows in front of the building */}
      {stock.map((row, ri) => {
        const shown = Math.min(row.qty, 8);
        return Array.from({ length: shown }, (_, i) => (
          <mesh
            key={`${row.part}-${i}`}
            position={[-dims[0] / 2 + 0.18 + i * 0.27, row.size / 2 + 0.01, dims[2] / 2 + 0.35 + ri * 0.4]}
            castShadow
          >
            <boxGeometry args={[row.size * 0.9, row.size, row.size]} />
            <meshStandardMaterial color={row.color} roughness={0.6} />
          </mesh>
        ));
      })}
      {/* job pins behind the building: crimson waiting for parts, green parts-ready */}
      {backlog &&
        Array.from({ length: Math.min(backlog.waiting + backlog.ready, 8) }, (_, i) => (
          <mesh key={i} position={[-dims[0] / 2 + 0.18 + i * 0.27, 0.3, -dims[2] / 2 - 0.35]}>
            <cylinderGeometry args={[0.09, 0.09, 0.6, 12]} />
            <meshStandardMaterial color={i < backlog.ready ? STATE_COLORS.go : STATE_COLORS.short} />
          </mesh>
        ))}
    </group>
  );
}

function ShipmentMarker({ s, t, from, to }: { s: SceneShipment; t: number; from: Location; to: Location }) {
  const curve = useMemo(() => routeCurve(from, to), [from, to]);
  const f = tripFraction(t, s.dispatch, s.eta);
  const pos = curve.getPoint(f);
  const color = s.delayed ? STATE_COLORS.delay : s.mode === "expedite" ? STATE_COLORS.short : s.mode === "transfer" ? STATE_COLORS.go : STATE_COLORS.stock;
  return (
    <group position={pos}>
      <mesh castShadow>
        <boxGeometry args={[0.5, 0.36, 0.36]} />
        <meshStandardMaterial color={color} />
      </mesh>
    </group>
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
}

export default function NetworkScene({ model, t, selected, onSelect, preset, presetNonce, reducedMotion }: NetworkSceneProps) {
  const byId = useMemo(() => Object.fromEntries(model.locations.map((l) => [l.id, l])), [model.locations]);
  const lanes = useMemo(() => {
    // one drawn lane per location pair, colored by the strongest state on it
    const seen = new Map<string, { a: Location; b: Location; state: "idle" | "active" | "disrupted" }>();
    for (const r of model.routes) {
      const key = [r.source, r.destination].sort().join("|");
      const state = model.disruptedRoutes.includes(r.id) ? "disrupted" : model.activeRoutes.includes(r.id) ? "active" : "idle";
      const prev = seen.get(key);
      const rank = { idle: 0, active: 1, disrupted: 2 } as const;
      if (!prev || rank[state] > rank[prev.state]) seen.set(key, { a: byId[r.source], b: byId[r.destination], state });
    }
    return [...seen.entries()];
  }, [model.routes, model.disruptedRoutes, model.activeRoutes, byId]);

  const labelRefs = useRef(new Map<string, HTMLDivElement>());
  const labels: SceneLabel[] = useMemo(() => {
    const out: SceneLabel[] = model.locations.map((loc) => {
      const h = loc.kind === "service_center" ? 0.9 : loc.kind === "regional_dc" ? 1.6 : 2.2;
      const extra = model.labels[loc.id];
      return {
        id: `loc-${loc.id}`,
        pos: [loc.x, h + 0.7, loc.z] as [number, number, number],
        className: loc.id === model.focus ? "focus" : "",
        testId: `label-${loc.id}`,
        content: <><b>{loc.name.replace(" Service Center", "")}</b>{extra ? <> {extra}</> : null}</>,
      };
    });
    for (const s of model.shipments) {
      if (!(t >= s.dispatch && t < s.eta) || !byId[s.source] || !byId[s.destination]) continue;
      const p = routeCurve(byId[s.source], byId[s.destination]).getPoint(tripFraction(t, s.dispatch, s.eta));
      out.push({
        id: `ship-${s.id}`,
        pos: [p.x, p.y + 0.55, p.z],
        testId: `ship-${s.id}`,
        content: <>{s.qty} x {s.part}{s.delayed ? <span className="w"> delayed</span> : null} ETA d{s.eta}</>,
      });
    }
    return out;
  }, [model, t, byId]);

  return (
    <>
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: PRESETS.network.pos, fov: 42 }}
      onPointerMissed={() => onSelect(null)}
      gl={{ preserveDrawingBuffer: true, antialias: true }}
      aria-label="3D network view"
    >
      <color attach="background" args={["#dfe5e9"]} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[10, 18, 8]} intensity={1.4} castShadow shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-25} shadow-camera-right={25} shadow-camera-top={25} shadow-camera-bottom={-25} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow position={[2, 0, -6]}>
        <planeGeometry args={[60, 50]} />
        <meshStandardMaterial color="#eef1f3" />
      </mesh>
      <gridHelper args={[60, 30, "#d3dade", "#e1e6e9"]} position={[2, 0.005, -6]} />
      {lanes.map(([key, { a, b, state }]) => {
        const c = routeCurve(a, b);
        return (
          <QuadraticBezierLine
            key={key}
            start={c.v0}
            mid={c.v1}
            end={c.v2}
            color={state === "disrupted" ? STATE_COLORS.delay : state === "active" ? STATE_COLORS.go : STATE_COLORS.route}
            lineWidth={state === "idle" ? 1.5 : 4}
            dashed={state === "disrupted"}
            dashSize={0.5}
            gapSize={0.3}
          />
        );
      })}
      {model.locations.map((loc) => (
        <Facility
          key={loc.id}
          loc={loc}
          stock={model.stock[loc.id] ?? []}
          backlog={model.backlog[loc.id]}
          selected={selected === loc.id}
          isFocus={loc.id === model.focus}
          isDonor={loc.id === model.donor}
          onSelect={onSelect}
        />
      ))}
      {model.shipments.map((s) =>
        t >= s.dispatch && t < s.eta && byId[s.source] && byId[s.destination] ? (
          <ShipmentMarker key={s.id} s={s} t={t} from={byId[s.source]} to={byId[s.destination]} />
        ) : null,
      )}
      <OrbitControls makeDefault maxPolarAngle={Math.PI / 2.15} minDistance={4} maxDistance={60} />
      <CameraRig preset={preset} nonce={presetNonce} reducedMotion={reducedMotion} />
      <LabelProjector labels={labels} refs={labelRefs} />
    </Canvas>
    <LabelOverlay labels={labels} refs={labelRefs} />
    </>
  );
}
