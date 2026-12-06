import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Fallback2D from "./Fallback2D";
import type { CameraPreset, SceneModel } from "./NetworkScene";
import type { CameraSync } from "./cameraSync";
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

  /** Pause and land on a whole day. */
  const jump = useCallback((d: number) => { setPlaying(false); setTRaw(Math.max(0, Math.min(maxDay, Math.round(d)))); }, [maxDay]);
  const step = useCallback((n: number) => {
    setPlaying(false);
    setTRaw((prev) => Math.max(0, Math.min(maxDay, (n > 0 ? Math.floor(prev + 1e-6) : Math.ceil(prev - 1e-6)) + n)));
  }, [maxDay]);

  /** Dragging the scrubber takes over the playhead, so playback stops. */
  const scrub = useCallback((v: number) => { setPlaying(false); setT(v); }, [setT]);
  /** Stop and return to day 0, used on reset and when a new run replaces the old one. */
  const reset = useCallback(() => { setPlaying(false); setTRaw(0); }, []);

  return { t, day: Math.floor(t + 1e-6), setT, scrub, reset, playing, setPlaying, toggle, jump, step, maxDay };
}

export type TimelineState = ReturnType<typeof useTimeline>;

export const webglAvailable = hasWebGL();

/** One render surface: the 3D scene when WebGL works, otherwise the 2D map of the same model. */
export function Viewport({ model, t, selected, onSelect, reducedMotion, preset, presetNonce, sync, syncId, ariaLabel }: {
  model: SceneModel;
  t: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  reducedMotion: boolean;
  preset: CameraPreset;
  presetNonce: number;
  sync?: CameraSync;
  syncId?: string;
  ariaLabel?: string;
}) {
  return webglAvailable ? (
    <Suspense fallback={<div className="empty">Loading 3D view</div>}>
      <NetworkScene model={model} t={t} selected={selected} onSelect={onSelect} preset={preset} presetNonce={presetNonce}
        reducedMotion={reducedMotion} sync={sync} syncId={syncId} ariaLabel={ariaLabel} />
    </Suspense>
  ) : (
    <Fallback2D model={model} t={t} selected={selected} onSelect={onSelect} />
  );
}

export const PRESET_NAMES: Record<CameraPreset, string> = { network: "Whole network", focus: "Prairie Ridge", donor: "Donor lane", dc: "Regional DC" };

export function CameraTools({ presets, preset, setPreset, bumpNonce, onReset }: {
  presets: CameraPreset[];
  preset: CameraPreset;
  setPreset: (p: CameraPreset) => void;
  bumpNonce: () => void;
  onReset?: () => void;
}) {
  return (
    <div className="scene-tools" role="toolbar" aria-label="Camera">
      {presets.map((p) => (
        <button key={p} className="btn" aria-pressed={preset === p} onClick={() => { setPreset(p); bumpNonce(); }} disabled={!webglAvailable}>
          {PRESET_NAMES[p]}
        </button>
      ))}
      <button className="btn" onClick={() => { setPreset("network"); bumpNonce(); onReset?.(); }} disabled={!webglAvailable} title="Reset camera (R)">
        Reset camera
      </button>
      {!webglAvailable && <span className="badge delay" data-testid="fallback-badge">WebGL unavailable: 2D map</span>}
    </div>
  );
}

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
  return (
    <div className="scene-wrap" data-testid="scene" data-run={runId ?? ""}>
      {model ? (
        <Viewport model={model} t={t} selected={selected} onSelect={onSelect} reducedMotion={reducedMotion} preset={preset} presetNonce={presetNonce} />
      ) : (
        children
      )}
      {model && <CameraTools presets={presets} preset={preset} setPreset={setPreset} bumpNonce={bumpNonce} onReset={() => onSelect(null)} />}
      {model && legend}
      {model && facilityCard}
    </div>
  );
}
