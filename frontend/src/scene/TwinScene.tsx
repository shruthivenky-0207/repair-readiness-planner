import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { STATUS_COLOR } from "../lib/status";
import { tripFraction } from "./geometry";

/*
 * Digital Twin scene. Two connected scales in one canvas:
 *  - Network: Trinity DC, Cedar Hollow, and Prairie Ridge with their roads. A delayed route is amber with
 *    warning cones, a proposed transfer or expedite route is lit in its color, and trucks move only between a
 *    shipment's recorded dispatch and arrival.
 *  - Facility: the inside of one building, with a receiving dock, pallet racking, a dispatch staging area, and
 *    service bays. Kit boxes, reservations, and bay status lamps come from the simulator frame for the current
 *    day; a bay turns parts-ready only on the day the simulator reserves its last part.
 * Numbers stay out of the scene: exact quantities live in the inspection panel beside it.
 */

export type BayStatus = "booked" | "waiting" | "ready" | "done";
export type KitState = "free" | "reserved" | "earmarked" | "protected";
export interface TwinBay { id: string; label: string; status: BayStatus; highlight: boolean }
export interface TwinKit { state: KitState; job?: string }
export interface TwinTruck { id: string; source: string; destination: string; dispatch: number; eta: number; mode: string; delayed: boolean; qty: number }
export interface TwinSite { id: string; name: string; kind: string; x: number; z: number }
export type RouteState = "delayed" | "transfer" | "expedite" | "idle";
export interface TwinRoute { a: string; b: string; state: RouteState }
export type Selection = { kind: "bay" | "shelf" | "actuators" | "shipment" | "site" | "dock" | "staging"; id: string };

export interface TwinModel {
  t: number;
  scale: "network" | "facility";
  site: string;
  siteName: string;
  siteKind: string;
  sites: TwinSite[];
  routes: TwinRoute[];
  trucks: TwinTruck[];
  bays: TwinBay[];
  kits: TwinKit[];
  actuators: number;
  /** Kits leaving this building today, shown on the staging pallet. */
  staged: number;
  /** A shipment unloading at this building's dock today. */
  docked: TwinTruck | null;
  selected: Selection | null;
  follow: string | null;
}

/** Camera goal: a named shot. The nonce re-frames even when the shot is unchanged. */
export interface Shot { key: string; nonce: number }

const NET_SCALE = 3;
const C = {
  ground: "#d9e0e3",
  concrete: "#c9cfd2",
  concreteDark: "#b5bcc0",
  wall: "#eef1f2",
  wallTrim: "#8c979e",
  upright: "#2f5f8f",
  beam: "#e0782f",
  box: "#c8a06a",
  boxDark: "#a98552",
  lane: "#e8b923",
  car: "#d7dde1",
  carDark: "#58646d",
  lift: "#4a5660",
  road: "#7d878e",
  roof: "#56636c",
};
const KIT_COLOR: Record<KitState, string> = {
  free: STATUS_COLOR.transfer,
  reserved: STATUS_COLOR.ready,
  earmarked: STATUS_COLOR.delayed,
  protected: "#7d8a93",
};
const BAY_COLOR: Record<BayStatus, string> = { waiting: STATUS_COLOR.waiting, ready: STATUS_COLOR.ready, booked: "#8c9aa5", done: "#5c6b75" };
const ROUTE_COLOR: Record<RouteState, string> = { delayed: STATUS_COLOR.delayed, transfer: STATUS_COLOR.transfer, expedite: STATUS_COLOR.expedite, idle: C.road };

/* ---------------------------------------------------------------- facility layout (meters) */

export const FAC = { w: 34, d: 24, wallH: 6.5 };
const RACK = { x0: -9, bays: 6, bayW: 2.3, depth: 1.1, levels: [0.15, 1.55, 2.95], rows: [-8.6, -4.8] };
/** The mounting kit bin: aisle-facing rack row, third bay, middle level. Actuators sit one bay to the left. */
const KIT_BIN = { row: 1, bay: 2, level: 1 };
const ACT_BIN = { row: 1, bay: 1, level: 1 };
const binCenter = (row: number, bay: number, level: number) =>
  new THREE.Vector3(RACK.x0 + bay * RACK.bayW + RACK.bayW / 2, RACK.levels[level] + 0.12, RACK.rows[row]);
const DOCK = { x: -FAC.w / 2, doors: [-6.5, -1.5] };
const STAGING = { x: 9, z: -6.5, w: 6, d: 5 };
const BAYS = { z0: 3.2, w: 3.9, d: 7, x0: -12.5 };
export const bayCenter = (i: number) => new THREE.Vector3(BAYS.x0 + i * (BAYS.w + 0.35) + BAYS.w / 2, 0, BAYS.z0 + BAYS.d / 2);

/** Camera position and look-at target for a named shot. */
export function shotPose(key: string, model: TwinModel): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  if (model.scale === "network") {
    const p = (id: string) => {
      const s = model.sites.find((x) => x.id === id);
      return s ? v(s.x * NET_SCALE, 0, s.z * NET_SCALE) : v(0, 0, 0);
    };
    if (key.startsWith("site:")) { const c = p(key.slice(5)); return { pos: c.clone().add(v(10, 13, 15)), target: c }; }
    return { pos: v(8, 34, 24), target: v(-6, 0, -8) };
  }
  if (key.startsWith("bay:")) {
    const i = model.bays.findIndex((b) => b.id === key.slice(4));
    const c = bayCenter(Math.max(0, i));
    return { pos: c.clone().add(v(3.5, 6.5, 12)), target: c.clone().add(v(0, 0.8, -0.5)) };
  }
  if (key === "shelf" || key === "actuators") {
    const c = binCenter(KIT_BIN.row, KIT_BIN.bay, KIT_BIN.level);
    return { pos: c.clone().add(v(1.6, 1.9, 6.2)), target: c.clone().add(v(-0.8, 0.2, 0)) };
  }
  if (key === "dock") return { pos: v(-7, 6.5, 6), target: v(-14, 1, -4) };
  if (key === "staging") return { pos: v(13, 6, 2), target: v(STAGING.x, 0.5, STAGING.z) };
  return { pos: v(10, 20, 26), target: v(0, 0, -1) };
}

/* ---------------------------------------------------------------- shared bits */

const textCache = new Map<string, THREE.CanvasTexture>();
/** A sign texture drawn on a canvas, so the scene needs no font download. */
function signTexture(text: string, bg = "#17232d", fg = "#ffffff", w = 512, h = 128): THREE.CanvasTexture {
  const k = `${text}|${bg}|${fg}|${w}|${h}`;
  const hit = textCache.get(k);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.fillStyle = fg;
  g.font = `700 ${Math.round(h * 0.46)}px "Public Sans", system-ui, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, w / 2, h / 2 + 2);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  textCache.set(k, t);
  return t;
}

function Sign({ text, position, rotation = [0, 0, 0], width = 4, bg, fg }: {
  text: string; position: [number, number, number]; rotation?: [number, number, number]; width?: number; bg?: string; fg?: string;
}) {
  const tex = useMemo(() => signTexture(text, bg, fg), [text, bg, fg]);
  return (
    <mesh position={position} rotation={rotation}>
      <planeGeometry args={[width, width / 4]} />
      <meshBasicMaterial map={tex} toneMapped={false} side={THREE.DoubleSide} />
    </mesh>
  );
}

function usePointer() {
  const { gl } = useThree();
  return {
    onPointerOver: (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); gl.domElement.style.cursor = "pointer"; },
    onPointerOut: () => { gl.domElement.style.cursor = ""; },
  };
}

/* ---------------------------------------------------------------- facility */

function Floor() {
  const lanes: [number, number, number, number][] = [
    // x, z, width (x), depth (z): yellow walkway edges and zone borders
    [0, 1.4, FAC.w - 2, 0.14], [0, -2.6, FAC.w - 8, 0.14], [-13, -3, 0.14, 10],
    [STAGING.x, STAGING.z - STAGING.d / 2, STAGING.w, 0.12], [STAGING.x, STAGING.z + STAGING.d / 2, STAGING.w, 0.12],
    [STAGING.x - STAGING.w / 2, STAGING.z, 0.12, STAGING.d], [STAGING.x + STAGING.w / 2, STAGING.z, 0.12, STAGING.d],
  ];
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[FAC.w, FAC.d]} />
        <meshStandardMaterial color={C.concrete} roughness={0.92} />
      </mesh>
      {/* expansion joints */}
      {Array.from({ length: 7 }, (_, i) => (
        <mesh key={`j${i}`} rotation={[-Math.PI / 2, 0, 0]} position={[-FAC.w / 2 + (i + 1) * (FAC.w / 8), 0.004, 0]}>
          <planeGeometry args={[0.03, FAC.d]} />
          <meshBasicMaterial color={C.concreteDark} />
        </mesh>
      ))}
      {lanes.map(([x, z, w, d], i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.008, z]}>
          <planeGeometry args={[w, d]} />
          <meshBasicMaterial color={C.lane} />
        </mesh>
      ))}
      {/* pedestrian crossing between storage and bays */}
      {Array.from({ length: 6 }, (_, i) => (
        <mesh key={`z${i}`} rotation={[-Math.PI / 2, 0, 0]} position={[6 + i * 0.5, 0.009, -0.6]}>
          <planeGeometry args={[0.26, 3.6]} />
          <meshBasicMaterial color="#f4f4f0" />
        </mesh>
      ))}
    </group>
  );
}

function Walls({ siteName }: { siteName: string }) {
  const h = FAC.wallH;
  return (
    <group>
      {/* back wall with the site name */}
      <mesh position={[0, h / 2, -FAC.d / 2]} receiveShadow>
        <boxGeometry args={[FAC.w, h, 0.3]} />
        <meshStandardMaterial color={C.wall} roughness={0.85} />
      </mesh>
      <mesh position={[0, 0.6, -FAC.d / 2 + 0.17]}>
        <boxGeometry args={[FAC.w, 1.2, 0.04]} />
        <meshStandardMaterial color={C.wallTrim} />
      </mesh>
      <Sign text={siteName} position={[-11.5, h - 1.1, -FAC.d / 2 + 0.2]} width={7.5} bg="#17232d" />
      {/* left wall with two dock door openings */}
      {[[-FAC.d / 2 + 2.25, 4.5], [-4, 1.8], [5.4, 13.2]].map(([z, len], i) => (
        <mesh key={i} position={[DOCK.x, h / 2, z]} receiveShadow>
          <boxGeometry args={[0.3, h, len]} />
          <meshStandardMaterial color={C.wall} roughness={0.85} />
        </mesh>
      ))}
      {DOCK.doors.map((z) => (
        <group key={z}>
          <mesh position={[DOCK.x, 4.4, z]}>
            <boxGeometry args={[0.32, 4.2, 3.4]} />
            <meshStandardMaterial color={C.wall} />
          </mesh>
          {/* half-raised roll-up door */}
          <mesh position={[DOCK.x + 0.05, 3.05, z]}>
            <boxGeometry args={[0.08, 1.5, 3.2]} />
            <meshStandardMaterial color="#9aa8b1" metalness={0.3} roughness={0.5} />
          </mesh>
          {/* dock leveler and bumpers */}
          <mesh position={[DOCK.x + 1.1, 0.03, z]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[2, 3]} />
            <meshStandardMaterial color="#6f7b83" metalness={0.4} roughness={0.6} />
          </mesh>
          {[-1.4, 1.4].map((dz) => (
            <mesh key={dz} position={[DOCK.x + 0.25, 0.6, z + dz]}>
              <boxGeometry args={[0.2, 0.5, 0.25]} />
              <meshStandardMaterial color="#1f2329" />
            </mesh>
          ))}
        </group>
      ))}
      {/* low cut-away walls on the open sides */}
      <mesh position={[FAC.w / 2, 0.6, 0]}>
        <boxGeometry args={[0.3, 1.2, FAC.d]} />
        <meshStandardMaterial color={C.wall} />
      </mesh>
      {/* columns and roof trusses */}
      {[-11, 0, 11].map((x) => [-FAC.d / 2 + 0.3, 1.6].map((z) => (
        <mesh key={`${x}${z}`} position={[x, h / 2, z]} castShadow>
          <boxGeometry args={[0.35, h, 0.35]} />
          <meshStandardMaterial color="#c4cbd0" />
        </mesh>
      )))}
      {[-11, 0, 11].map((x) => (
        <mesh key={`t${x}`} position={[x, h + 0.2, -5]}>
          <boxGeometry args={[0.22, 0.4, FAC.d - 2]} />
          <meshStandardMaterial color="#aab4ba" />
        </mesh>
      ))}
      {/* light fixtures */}
      {[-11, 0, 11].flatMap((x) => [-8, -2, 4].map((z) => (
        <mesh key={`l${x}${z}`} position={[x + 2.5, h - 0.2, z]}>
          <boxGeometry args={[1.8, 0.08, 0.5]} />
          <meshStandardMaterial color="#ffffff" emissive="#fff8e6" emissiveIntensity={1.2} />
        </mesh>
      )))}
    </group>
  );
}

function Racks({ kits, actuators, selected, onSelect }: { kits: TwinKit[]; actuators: number; selected: Selection | null; onSelect: (s: Selection) => void }) {
  const ptr = usePointer();
  // generic stock in every other bin, deterministic so the scene does not flicker
  const filler = useMemo(() => {
    const out: THREE.Matrix4[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    RACK.rows.forEach((z, ri) => {
      for (let b = 0; b < RACK.bays; b++) {
        RACK.levels.forEach((y, li) => {
          if ((ri === KIT_BIN.row && b === KIT_BIN.bay && li === KIT_BIN.level) || (ri === ACT_BIN.row && b === ACT_BIN.bay && li === ACT_BIN.level)) return;
          const n = 1 + Math.floor(rnd() * 3);
          for (let k = 0; k < n; k++) {
            const sx = 0.5 + rnd() * 0.3, sy = 0.35 + rnd() * 0.35, sz = 0.6 + rnd() * 0.3;
            const m = new THREE.Matrix4().compose(
              new THREE.Vector3(RACK.x0 + b * RACK.bayW + 0.45 + k * 0.7, y + 0.1 + sy / 2, z + (rnd() - 0.5) * 0.15),
              new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz));
            out.push(m);
          }
        });
      }
    });
    return out;
  }, []);
  const inst = useRef<THREE.InstancedMesh>(null);
  useEffect(() => {
    filler.forEach((m, i) => inst.current?.setMatrixAt(i, m));
    if (inst.current) inst.current.instanceMatrix.needsUpdate = true;
  }, [filler]);

  const kitAt = (i: number) => {
    const c = binCenter(KIT_BIN.row, KIT_BIN.bay, KIT_BIN.level);
    const col = i % 4, row = Math.floor(i / 4);
    return new THREE.Vector3(c.x - 0.8 + col * 0.52, c.y + 0.16 + row * 0.36, c.z + 0.05);
  };
  const actAt = (i: number) => {
    const c = binCenter(ACT_BIN.row, ACT_BIN.bay, ACT_BIN.level);
    const col = i % 4, row = Math.floor(i / 4);
    return new THREE.Vector3(c.x - 0.8 + col * 0.52, c.y + 0.16 + row * 0.36, c.z + 0.05);
  };
  const kitSel = selected?.kind === "shelf";
  return (
    <group>
      {RACK.rows.map((z, ri) => (
        <group key={ri}>
          {Array.from({ length: RACK.bays + 1 }, (_, b) => [-RACK.depth / 2, RACK.depth / 2].map((dz) => (
            <mesh key={`${b}${dz}`} position={[RACK.x0 + b * RACK.bayW, 2, z + dz]} castShadow>
              <boxGeometry args={[0.09, 4, 0.09]} />
              <meshStandardMaterial color={C.upright} metalness={0.3} roughness={0.5} />
            </mesh>
          )))}
          {RACK.levels.map((y) => [-RACK.depth / 2, RACK.depth / 2].map((dz) => (
            <mesh key={`${y}${dz}`} position={[RACK.x0 + (RACK.bays * RACK.bayW) / 2, y, z + dz]}>
              <boxGeometry args={[RACK.bays * RACK.bayW, 0.12, 0.07]} />
              <meshStandardMaterial color={C.beam} metalness={0.2} roughness={0.6} />
            </mesh>
          )))}
          {RACK.levels.map((y) => (
            <mesh key={`deck${y}`} position={[RACK.x0 + (RACK.bays * RACK.bayW) / 2, y + 0.07, z]} receiveShadow>
              <boxGeometry args={[RACK.bays * RACK.bayW, 0.02, RACK.depth]} />
              <meshStandardMaterial color="#9aa5ac" metalness={0.4} roughness={0.7} />
            </mesh>
          ))}
          <Sign text={ri === 0 ? "AISLE A" : "AISLE B"} position={[RACK.x0 - 0.2, 4.3, z]} rotation={[0, Math.PI / 2, 0]} width={1.8} />
        </group>
      ))}
      <instancedMesh ref={inst} args={[undefined, undefined, filler.length]} castShadow receiveShadow>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial color={C.box} roughness={0.9} />
      </instancedMesh>

      {/* the mounting kit bin: one box per kit on the shelf, colored by its state in today's frame */}
      <group onClick={(e) => { e.stopPropagation(); onSelect({ kind: "shelf", id: "kits" }); }} {...ptr}>
        <mesh position={binCenter(KIT_BIN.row, KIT_BIN.bay, KIT_BIN.level).add(new THREE.Vector3(0, 0.55, 0))} visible={false}>
          <boxGeometry args={[RACK.bayW, 1.2, RACK.depth]} />
          <meshBasicMaterial />
        </mesh>
        {kitSel && (
          <mesh position={binCenter(KIT_BIN.row, KIT_BIN.bay, KIT_BIN.level).add(new THREE.Vector3(0, 0.6, 0.62))}>
            <planeGeometry args={[RACK.bayW, 1.25]} />
            <meshBasicMaterial color="#1f6feb" transparent opacity={0.12} />
          </mesh>
        )}
        {kits.map((k, i) => (
          <group key={i} position={kitAt(i)}>
            <mesh castShadow>
              <boxGeometry args={[0.44, 0.3, 0.5]} />
              <meshStandardMaterial color={C.box} roughness={0.85} />
            </mesh>
            {/* state band wrapped around the box: the shape stays a box, the band and its pattern carry state */}
            <mesh position={[0, 0.02, 0.26]}>
              <planeGeometry args={[0.44, k.state === "protected" ? 0.3 : 0.12]} />
              <meshBasicMaterial color={KIT_COLOR[k.state]} toneMapped={false} />
            </mesh>
          </group>
        ))}
        <Sign text="MOUNTING KITS" position={binCenter(KIT_BIN.row, KIT_BIN.bay, KIT_BIN.level).add(new THREE.Vector3(0, -0.22, 0.6)).toArray() as [number, number, number]} width={1.6} bg="#0e6f7e" />
      </group>
      <group onClick={(e) => { e.stopPropagation(); onSelect({ kind: "actuators", id: "actuators" }); }} {...ptr}>
        {Array.from({ length: actuators }, (_, i) => (
          <mesh key={i} position={actAt(i)} castShadow>
            <boxGeometry args={[0.44, 0.3, 0.5]} />
            <meshStandardMaterial color={C.boxDark} roughness={0.85} />
          </mesh>
        ))}
        <Sign text="ACTUATORS" position={binCenter(ACT_BIN.row, ACT_BIN.bay, ACT_BIN.level).add(new THREE.Vector3(0, -0.22, 0.6)).toArray() as [number, number, number]} width={1.6} bg="#3f5a70" />
      </group>
    </group>
  );
}

function Car({ color = C.car }: { color?: string }) {
  return (
    <group>
      <mesh position={[0, 0.75, 0]} castShadow>
        <boxGeometry args={[1.9, 0.6, 4.4]} />
        <meshStandardMaterial color={color} metalness={0.5} roughness={0.35} />
      </mesh>
      <mesh position={[0, 1.25, -0.2]} castShadow>
        <boxGeometry args={[1.7, 0.5, 2.3]} />
        <meshStandardMaterial color={C.carDark} metalness={0.6} roughness={0.2} />
      </mesh>
      {[[-0.95, 1.4], [0.95, 1.4], [-0.95, -1.4], [0.95, -1.4]].map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 0.42, z]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.36, 0.36, 0.24, 16]} />
          <meshStandardMaterial color="#1f2329" />
        </mesh>
      ))}
    </group>
  );
}

function ServiceBays({ bays, selected, onSelect }: { bays: TwinBay[]; selected: Selection | null; onSelect: (s: Selection) => void }) {
  const ptr = usePointer();
  return (
    <group>
      <Sign text="SERVICE BAYS" position={[0, 5.2, BAYS.z0 - 0.3]} width={4.5} />
      {bays.map((b, i) => {
        const c = bayCenter(i);
        const sel = selected?.kind === "bay" && selected.id === b.id;
        const col = BAY_COLOR[b.status];
        return (
          <group key={b.id} position={c} onClick={(e) => { e.stopPropagation(); onSelect({ kind: "bay", id: b.id }); }} {...ptr}>
            {/* painted bay outline; thicker when selected */}
            {[[0, -BAYS.d / 2, BAYS.w, 0.12], [0, BAYS.d / 2, BAYS.w, 0.12], [-BAYS.w / 2, 0, 0.12, BAYS.d], [BAYS.w / 2, 0, 0.12, BAYS.d]].map(([x, z, w, d], k) => (
              <mesh key={k} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.012, z]}>
                <planeGeometry args={[sel ? w + (w > 1 ? 0 : 0.12) : w, sel ? d + (d > 1 ? 0 : 0.12) : d]} />
                <meshBasicMaterial color={sel ? "#1f6feb" : "#f4f4f0"} />
              </mesh>
            ))}
            {/* status floor wash */}
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.006, 0]}>
              <planeGeometry args={[BAYS.w - 0.3, BAYS.d - 0.3]} />
              <meshBasicMaterial color={col} transparent opacity={b.highlight ? 0.22 : 0.1} />
            </mesh>
            {/* two-post lift */}
            {[-1.45, 1.45].map((x) => (
              <mesh key={x} position={[x, 1.4, -0.4]} castShadow>
                <boxGeometry args={[0.22, 2.8, 0.22]} />
                <meshStandardMaterial color={C.lift} />
              </mesh>
            ))}
            {b.status !== "booked" && <group position={[0, b.status === "done" ? 0 : 0.25, 0]}><Car color={b.status === "done" ? "#c4cbd0" : C.car} /></group>}
            {/* status lamp above the bay: color plus shape (ring waiting, solid ready, dim done) */}
            <group position={[0, 3.6, -BAYS.d / 2 + 0.4]}>
              {b.status === "waiting" ? (
                <mesh rotation={[Math.PI / 2, 0, 0]}>
                  <torusGeometry args={[0.32, 0.1, 10, 24]} />
                  <meshStandardMaterial color={col} emissive={col} emissiveIntensity={0.9} />
                </mesh>
              ) : (
                <mesh>
                  <sphereGeometry args={[0.3, 20, 16]} />
                  <meshStandardMaterial color={col} emissive={col} emissiveIntensity={b.status === "ready" ? 1.1 : 0.15} />
                </mesh>
              )}
            </group>
            <Sign text={b.id} position={[0, 4.4, -BAYS.d / 2 + 0.4]} width={1.9} bg={sel ? "#1f6feb" : "#17232d"} />
            {/* parts cart beside a ready bay */}
            {b.status === "ready" && (
              <mesh position={[BAYS.w / 2 - 0.45, 0.45, 2.4]} castShadow>
                <boxGeometry args={[0.6, 0.9, 0.9]} />
                <meshStandardMaterial color={STATUS_COLOR.ready} />
              </mesh>
            )}
          </group>
        );
      })}
    </group>
  );
}

function Staging({ staged, onSelect }: { staged: number; onSelect: (s: Selection) => void }) {
  const ptr = usePointer();
  return (
    <group onClick={(e) => { e.stopPropagation(); onSelect({ kind: "staging", id: "staging" }); }} {...ptr}>
      <Sign text="DISPATCH STAGING" position={[STAGING.x, 4.6, STAGING.z - STAGING.d / 2 - 0.2]} width={4.4} />
      {[[-1.4, 0], [1.4, 0]].map(([dx, dz]) => (
        <mesh key={dx} position={[STAGING.x + dx, 0.08, STAGING.z + dz]} receiveShadow>
          <boxGeometry args={[1.2, 0.16, 1.2]} />
          <meshStandardMaterial color="#b08a5a" />
        </mesh>
      ))}
      {Array.from({ length: staged }, (_, i) => (
        <group key={i} position={[STAGING.x - 1.6 + (i % 2) * 0.48, 0.32 + Math.floor(i / 2) * 0.32, STAGING.z - 0.2 + 0]}>
          <mesh castShadow>
            <boxGeometry args={[0.44, 0.3, 0.5]} />
            <meshStandardMaterial color={C.box} />
          </mesh>
          <mesh position={[0, 0.02, 0.26]}>
            <planeGeometry args={[0.44, 0.12]} />
            <meshBasicMaterial color={STATUS_COLOR.transfer} toneMapped={false} />
          </mesh>
        </group>
      ))}
    </group>
  );
}

function Trailer({ color }: { color: string }) {
  return (
    <group>
      <mesh position={[0, 1.9, 0]} castShadow>
        <boxGeometry args={[7, 2.8, 2.5]} />
        <meshStandardMaterial color="#e9edf0" />
      </mesh>
      <mesh position={[0, 3.31, 0]}>
        <boxGeometry args={[7, 0.06, 2.5]} />
        <meshStandardMaterial color={color} />
      </mesh>
      {[-2.5, 2.2].map((x) => (
        <mesh key={x} position={[x, 0.45, 0]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.45, 0.45, 2.3, 16]} />
          <meshStandardMaterial color="#1f2329" />
        </mesh>
      ))}
    </group>
  );
}

function Facility({ model, onSelect }: { model: TwinModel; onSelect: (s: Selection) => void }) {
  const ptr = usePointer();
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} receiveShadow>
        <planeGeometry args={[160, 160]} />
        <meshStandardMaterial color={C.ground} />
      </mesh>
      <Floor />
      <Walls siteName={model.siteName.toUpperCase()} />
      <Sign text="RECEIVING DOCK" position={[DOCK.x + 0.25, 4.2, -4]} rotation={[0, Math.PI / 2, 0]} width={4.4} />
      <Sign text="PARTS STORAGE" position={[RACK.x0 + (RACK.bays * RACK.bayW) / 2, 5.4, -10.5]} width={4.4} />
      <Racks kits={model.kits} actuators={model.actuators} selected={model.selected} onSelect={onSelect} />
      <Staging staged={model.staged} onSelect={onSelect} />
      {model.siteKind === "service_center" && <ServiceBays bays={model.bays} selected={model.selected} onSelect={onSelect} />}
      {model.docked && (
        <group position={[DOCK.x - 3.9, 0, DOCK.doors[0]]} onClick={(e) => { e.stopPropagation(); onSelect({ kind: "dock", id: model.docked!.id }); }} {...ptr}>
          <Trailer color={model.docked.delayed ? STATUS_COLOR.delayed : model.docked.mode === "transfer" ? STATUS_COLOR.transfer : model.docked.mode === "expedite" ? STATUS_COLOR.expedite : "#3f5a70"} />
        </group>
      )}
    </group>
  );
}

/* ---------------------------------------------------------------- network */

function roadCurve(a: TwinSite, b: TwinSite) {
  const pa = new THREE.Vector3(a.x * NET_SCALE, 0.05, a.z * NET_SCALE);
  const pb = new THREE.Vector3(b.x * NET_SCALE, 0.05, b.z * NET_SCALE);
  const mid = pa.clone().add(pb).multiplyScalar(0.5);
  const d = pb.clone().sub(pa);
  mid.add(new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(0.1));
  return new THREE.QuadraticBezierCurve3(pa, mid, pb);
}

function ribbon(curve: THREE.Curve<THREE.Vector3>, width: number, y: number, n = 64) {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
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

function Road({ a, b, state }: { a: TwinSite; b: TwinSite; state: RouteState }) {
  const curve = useMemo(() => roadCurve(a, b), [a, b]);
  const base = useMemo(() => ribbon(curve, 2.4, 0.03), [curve]);
  const lit = useMemo(() => ribbon(curve, 0.9, 0.06), [curve]);
  const cones = useMemo(() => [0.3, 0.45, 0.6].map((u) => curve.getPoint(u)), [curve]);
  return (
    <group>
      <mesh geometry={base} receiveShadow>
        <meshStandardMaterial color={C.road} roughness={0.95} side={THREE.DoubleSide} />
      </mesh>
      {state !== "idle" && (
        <mesh geometry={lit}>
          <meshBasicMaterial color={ROUTE_COLOR[state]} toneMapped={false} side={THREE.DoubleSide} />
        </mesh>
      )}
      {state === "delayed" && cones.map((p, i) => (
        <mesh key={i} position={[p.x + 1.4, 0.45, p.z]} castShadow>
          <coneGeometry args={[0.35, 0.9, 12]} />
          <meshStandardMaterial color={STATUS_COLOR.delayed} />
        </mesh>
      ))}
    </group>
  );
}

function SiteBuilding({ s, selected, onSelect }: { s: TwinSite; selected: boolean; onSelect: (x: Selection) => void }) {
  const ptr = usePointer();
  const dc = s.kind !== "service_center";
  const w = dc ? 9 : 6.5, d = dc ? 6 : 5, h = dc ? 3.6 : 3;
  return (
    <group position={[s.x * NET_SCALE, 0, s.z * NET_SCALE]} onClick={(e) => { e.stopPropagation(); onSelect({ kind: "site", id: s.id }); }} {...ptr}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} receiveShadow>
        <planeGeometry args={[w + 5, d + 5]} />
        <meshStandardMaterial color="#c7ced2" />
      </mesh>
      <mesh position={[0, h / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[w, h, d]} />
        <meshStandardMaterial color={C.wall} roughness={0.8} />
      </mesh>
      {/* sawtooth roof for service centers, flat with vents for the DC */}
      {dc ? (
        <mesh position={[0, h + 0.1, 0]}>
          <boxGeometry args={[w + 0.2, 0.2, d + 0.2]} />
          <meshStandardMaterial color={C.roof} />
        </mesh>
      ) : [-1.8, 0, 1.8].map((x) => (
        <mesh key={x} position={[x, h + 0.35, 0]} rotation={[0, 0, 0.5]}>
          <boxGeometry args={[2.1, 0.12, d + 0.1]} />
          <meshStandardMaterial color={C.roof} />
        </mesh>
      ))}
      {[-1.5, 1.5].map((x) => (
        <mesh key={x} position={[x, 1.2, d / 2 + 0.01]}>
          <planeGeometry args={[2, 2.4]} />
          <meshStandardMaterial color="#8a979f" />
        </mesh>
      ))}
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]}>
          <ringGeometry args={[Math.max(w, d) * 0.78, Math.max(w, d) * 0.85, 48]} />
          <meshBasicMaterial color="#1f6feb" />
        </mesh>
      )}
      <Sign text={s.name.toUpperCase()} position={[0, h + 2.2, 0]} width={7} />
    </group>
  );
}

function Truck({ tr, t, sites, selected, onSelect }: { tr: TwinTruck; t: number; sites: TwinSite[]; selected: boolean; onSelect: (x: Selection) => void }) {
  const ptr = usePointer();
  const a = sites.find((s) => s.id === tr.source), b = sites.find((s) => s.id === tr.destination);
  const curve = useMemo(() => (a && b ? roadCurve(a, b) : null), [a, b]);
  if (!curve || t < tr.dispatch || t >= tr.eta) return null;
  const u = tripFraction(t, tr.dispatch, tr.eta);
  const p = curve.getPoint(u);
  const tg = curve.getTangent(u);
  const color = tr.delayed ? STATUS_COLOR.delayed : tr.mode === "transfer" ? STATUS_COLOR.transfer : tr.mode === "expedite" ? STATUS_COLOR.expedite : "#3f5a70";
  return (
    <group position={[p.x, 0, p.z]} rotation={[0, Math.atan2(tg.x, tg.z), 0]} onClick={(e) => { e.stopPropagation(); onSelect({ kind: "shipment", id: tr.id }); }} {...ptr}>
      <mesh position={[0, 0.9, -0.4]} castShadow>
        <boxGeometry args={[1.3, 1.3, 2.6]} />
        <meshStandardMaterial color="#eef1f3" />
      </mesh>
      <mesh position={[0, 1.58, -0.4]}>
        <boxGeometry args={[1.32, 0.08, 2.62]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 0.75, 1.35]} castShadow>
        <boxGeometry args={[1.25, 1.1, 0.9]} />
        <meshStandardMaterial color={color} />
      </mesh>
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.06, 0]}>
          <ringGeometry args={[2, 2.25, 40]} />
          <meshBasicMaterial color="#1f6feb" />
        </mesh>
      )}
    </group>
  );
}

function NetworkMap({ model, onSelect }: { model: TwinModel; onSelect: (s: Selection) => void }) {
  const byId = Object.fromEntries(model.sites.map((s) => [s.id, s]));
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow onClick={() => undefined}>
        <planeGeometry args={[260, 260]} />
        <meshStandardMaterial color="#d6dcd2" />
      </mesh>
      {/* fields and tree lines for scale */}
      {[[-30, -20, 18, 12], [24, 14, 20, 14], [-36, 28, 16, 10], [30, -34, 22, 12]].map(([x, z, w, d], i) => (
        <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.01, z]}>
          <planeGeometry args={[w, d]} />
          <meshStandardMaterial color={i % 2 ? "#c9d3bf" : "#cfd8c6"} />
        </mesh>
      ))}
      {model.routes.map((r) => byId[r.a] && byId[r.b] && <Road key={`${r.a}|${r.b}`} a={byId[r.a]} b={byId[r.b]} state={r.state} />)}
      {model.sites.map((s) => <SiteBuilding key={s.id} s={s} selected={model.selected?.kind === "site" && model.selected.id === s.id} onSelect={onSelect} />)}
      {model.trucks.map((tr) => <Truck key={tr.id} tr={tr} t={model.t} sites={model.sites} selected={model.selected?.kind === "shipment" && model.selected.id === tr.id} onSelect={onSelect} />)}
    </group>
  );
}

/** World position of a moving truck, for the follow camera. */
function truckPos(model: TwinModel, id: string): THREE.Vector3 | null {
  const tr = model.trucks.find((x) => x.id === id);
  const a = tr && model.sites.find((s) => s.id === tr.source), b = tr && model.sites.find((s) => s.id === tr.destination);
  if (!tr || !a || !b) return null;
  return roadCurve(a, b).getPoint(tripFraction(model.t, tr.dispatch, tr.eta));
}

/* ---------------------------------------------------------------- camera */

type OrbitRef = { target: THREE.Vector3; update: () => void; object: THREE.Camera };

function CameraRig({ model, shot, reducedMotion }: { model: TwinModel; shot: Shot; reducedMotion: boolean }) {
  const { camera } = useThree();
  const controls = useThree((s) => s.controls) as unknown as OrbitRef | null;
  const anim = useRef<{ from: THREE.Vector3; to: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3; k: number } | null>(null);
  const scaleKey = `${model.scale}:${model.site}`;
  useEffect(() => {
    if (!controls) return;
    const pose = shotPose(shot.key, model);
    if (reducedMotion) {
      camera.position.copy(pose.pos);
      controls.target.copy(pose.target);
      controls.update();
      anim.current = null;
    } else {
      anim.current = { from: camera.position.clone(), to: pose.pos, fromT: controls.target.clone(), toT: pose.target, k: 0 };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shot.key, shot.nonce, scaleKey, controls, reducedMotion]);
  useFrame((_, dt) => {
    if (!controls) return;
    if (model.follow) {
      const p = truckPos(model, model.follow);
      if (p) {
        const off = camera.position.clone().sub(controls.target);
        controls.target.lerp(p, reducedMotion ? 1 : Math.min(1, dt * 4));
        camera.position.copy(controls.target.clone().add(off.lengthSq() > 900 ? off.setLength(26) : off));
        controls.update();
        return;
      }
    }
    const a = anim.current;
    if (!a) return;
    a.k = Math.min(1, a.k + dt / 0.9);
    const e = a.k < 0.5 ? 2 * a.k * a.k : 1 - Math.pow(-2 * a.k + 2, 2) / 2;
    camera.position.lerpVectors(a.from, a.to, e);
    controls.target.lerpVectors(a.fromT, a.toT, e);
    controls.update();
    if (a.k >= 1) anim.current = null;
  });
  return null;
}

/* ---------------------------------------------------------------- root */

export default function TwinScene({ model, shot, onSelect, reducedMotion, ariaLabel }: {
  model: TwinModel; shot: Shot; onSelect: (s: Selection | null) => void; reducedMotion: boolean; ariaLabel: string;
}) {
  const [ready, setReady] = useState(false);
  const facility = model.scale === "facility";
  return (
    <Canvas shadows dpr={[1, 2]} camera={{ position: [16, 46, 38], fov: 42, near: 0.1, far: 600 }}
      onCreated={() => setReady(true)} onPointerMissed={() => onSelect(null)} aria-label={ariaLabel} data-ready={ready}
      gl={{ antialias: true, preserveDrawingBuffer: true }}>
      <color attach="background" args={[facility ? "#e4e9ec" : "#dfe6ea"]} />
      <fog attach="fog" args={[facility ? "#e4e9ec" : "#dfe6ea", facility ? 45 : 90, facility ? 110 : 220]} />
      <hemisphereLight args={["#ffffff", "#9aa5ac", facility ? 0.75 : 0.9]} />
      <directionalLight position={facility ? [12, 22, 14] : [30, 50, 20]} intensity={facility ? 1.15 : 1.4} castShadow
        shadow-mapSize-width={2048} shadow-mapSize-height={2048}
        shadow-camera-left={-30} shadow-camera-right={30} shadow-camera-top={30} shadow-camera-bottom={-30} />
      {facility && [-11, 0, 11].map((x) => <pointLight key={x} position={[x + 2.5, 5.6, -2]} intensity={14} distance={16} color="#fff6e0" />)}
      {facility ? <Facility model={model} onSelect={onSelect} /> : <NetworkMap model={model} onSelect={onSelect} />}
      <OrbitControls makeDefault enableDamping={!reducedMotion} dampingFactor={0.12} maxPolarAngle={Math.PI / 2.15}
        minDistance={facility ? 3 : 10} maxDistance={facility ? 60 : 140} />
      <CameraRig model={model} shot={shot} reducedMotion={reducedMotion} />
    </Canvas>
  );
}
