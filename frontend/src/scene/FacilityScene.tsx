import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useMemo, useRef } from "react";
import { LabelOverlay, LabelProjector, type SceneLabel } from "./Labels";
import type { Part } from "../api/types";

export interface Bin {
  part: Part;
  units: number;
  compareUnits: number;
  state: "normal" | "highlight" | "missing" | "dim";
}

const COLS = 5;

/** Interior of the new center: one bin per part on three shelving bays. Bin height follows stocked units. */
export default function FacilityScene({ bins, onPick, selected }: { bins: Bin[]; onPick: (id: string) => void; selected: string | null }) {
  const maxUnits = Math.max(1, ...bins.map((b) => Math.max(b.units, b.compareUnits)));
  const refs = useRef(new Map<string, HTMLDivElement>());
  const labels: SceneLabel[] = useMemo(() => bins.map((b, i) => {
    const col = i % COLS, row = Math.floor(i / COLS);
    const h = 0.08 + (Math.max(b.units, b.compareUnits) / maxUnits) * 2.6;
    return {
      id: b.part.id,
      pos: [(col - (COLS - 1) / 2) * 2.1, h + 0.45, -2.6 + row * 2.6] as [number, number, number],
      testId: `bin-${b.part.id}`,
      className: b.state === "missing" ? "missing" : "",
      content: <><b>{b.part.id}</b> {b.units}</>,
    };
  }), [bins, maxUnits]);
  return (
    <>
    <Canvas camera={{ position: [0, 7.5, 11], fov: 40 }} shadows dpr={[1, 2]} gl={{ preserveDrawingBuffer: true }}
      onPointerMissed={() => onPick("")} aria-label="3D facility view">
      <color attach="background" args={["#dfe5e9"]} />
      <ambientLight intensity={0.8} />
      <directionalLight position={[6, 12, 8]} intensity={1.3} castShadow />
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[30, 20]} />
        <meshStandardMaterial color="#eef1f3" />
      </mesh>
      {[0, 1, 2].map((row) => (
        <mesh key={row} position={[0, 0.05, -2.6 + row * 2.6]} receiveShadow>
          <boxGeometry args={[COLS * 2.1, 0.1, 1.5]} />
          <meshStandardMaterial color="#9aa8b2" />
        </mesh>
      ))}
      {bins.map((b, i) => {
        const col = i % COLS, row = Math.floor(i / COLS);
        const x = (col - (COLS - 1) / 2) * 2.1, z = -2.6 + row * 2.6;
        const h = 0.08 + (b.units / maxUnits) * 2.6;
        const ghost = 0.08 + (b.compareUnits / maxUnits) * 2.6;
        const color = b.state === "missing" ? "#b23a48" : b.state === "dim" ? "#c4ccd2" : b.part.color;
        return (
          <group key={b.part.id} position={[x, 0.1, z]}>
            <mesh position={[0, h / 2, 0]} castShadow onClick={(e) => { e.stopPropagation(); onPick(b.part.id); }}
              onPointerOver={() => (document.body.style.cursor = "pointer")} onPointerOut={() => (document.body.style.cursor = "")}>
              <boxGeometry args={[1.2, h, 1.0]} />
              <meshStandardMaterial color={color} roughness={0.7} transparent opacity={b.state === "dim" ? 0.45 : 1} />
            </mesh>
            <mesh position={[0, ghost / 2, 0]}>
              <boxGeometry args={[1.45, ghost, 1.2]} />
              <meshBasicMaterial color="#1c2730" wireframe transparent opacity={0.35} />
            </mesh>
            {(selected === b.part.id || b.state === "highlight" || b.state === "missing") && (
              <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
                <ringGeometry args={[0.95, 1.05, 32]} />
                <meshBasicMaterial color={b.state === "missing" ? "#b23a48" : selected === b.part.id ? "#1f6feb" : "#2e7d4f"} />
              </mesh>
            )}
          </group>
        );
      })}
      <OrbitControls makeDefault maxPolarAngle={Math.PI / 2.2} minDistance={5} maxDistance={30} />
      <LabelProjector labels={labels} refs={refs} />
    </Canvas>
    <LabelOverlay labels={labels} refs={refs} />
    </>
  );
}
