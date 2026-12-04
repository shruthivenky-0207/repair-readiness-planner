import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Fallback2D from "./Fallback2D";
import type { CameraPreset, SceneModel } from "./NetworkScene";
import { hasWebGL } from "./geometry";

const NetworkScene = lazy(() => import("./NetworkScene"));

export function useTimeline(maxDay: number, reducedMotion: boolean) {
  const [t, setTRaw] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = useRef<number | null>(null);
  const setT = useCallback((v: number) => setTRaw(Math.max(0, Math.min(maxDay, v))), [maxDay]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let acc = 0;
    const tick = (now: number) => {
      const dt = last.current == null ? 0 : (now - last.current) / 1000;
      last.current = now;
      if (reducedMotion) {
        acc += dt;
        if (acc >= 1) {
          acc = 0;
          setTRaw((prev) => Math.min(maxDay, Math.floor(prev) + 1));
        }
      } else {
        setTRaw((prev) => Math.min(maxDay, prev + dt * 0.9));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      last.current = null;
    };
  }, [playing, reducedMotion, maxDay]);

  useEffect(() => {
    if (playing && t >= maxDay) setPlaying(false);
  }, [t, maxDay, playing]);

  const toggle = useCallback(() => {
    setPlaying((p) => {
      if (!p && t >= maxDay) setTRaw(0);
      return !p;
    });
  }, [t, maxDay]);

  return { t, day: Math.floor(t + 1e-6), setT, playing, setPlaying, toggle };
}

export const webglAvailable = hasWebGL();

export function Stage({
  model,
  t,
  selected,
  onSelect,
  reducedMotion,
  preset,
  setPreset,
  presetNonce,
  bumpNonce,
  facilityCard,
  legend,
  presets = ["network", "focus", "donor", "dc"],
  runId,
  children,
}: {
  model: SceneModel | null;
  t: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  reducedMotion: boolean;
  preset: CameraPreset;
  setPreset: (p: CameraPreset) => void;
  presetNonce: number;
  bumpNonce: () => void;
  facilityCard?: ReactNode;
  legend?: ReactNode;
  presets?: CameraPreset[];
  runId?: string;
  children?: ReactNode;
}) {
  const names: Record<CameraPreset, string> = { network: "Whole network", focus: "Prairie Ridge", donor: "Donor lane", dc: "Regional DC" };
  return (
    <div className="scene-wrap" data-testid="scene" data-run={runId ?? ""}>
      {model ? (
        webglAvailable ? (
          <Suspense fallback={<div className="empty">Loading 3D view</div>}>
            <NetworkScene model={model} t={t} selected={selected} onSelect={onSelect} preset={preset}
              presetNonce={presetNonce} reducedMotion={reducedMotion} />
          </Suspense>
        ) : (
          <Fallback2D model={model} t={t} selected={selected} onSelect={onSelect} />
        )
      ) : (
        children
      )}
      {model && (
        <div className="scene-tools" role="toolbar" aria-label="Camera">
          {presets.map((p) => (
            <button key={p} className="btn" aria-pressed={preset === p} onClick={() => { setPreset(p); bumpNonce(); }}
              disabled={!webglAvailable}>
              {names[p]}
            </button>
          ))}
          <button className="btn" onClick={() => { setPreset("network"); bumpNonce(); onSelect(null); }} disabled={!webglAvailable}
            title="Reset camera (R)">
            Reset camera
          </button>
          {!webglAvailable && <span className="badge delay" data-testid="fallback-badge">WebGL unavailable: 2D map</span>}
        </div>
      )}
      {model && legend}
      {model && facilityCard}
    </div>
  );
}
