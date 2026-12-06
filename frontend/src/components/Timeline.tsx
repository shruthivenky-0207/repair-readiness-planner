import { useState } from "react";
import type { Marker, SimEvent } from "../api/types";
import type { TimelineState } from "../scene/Stage";

export interface MarkerLane {
  label: string;
  markers: Marker[];
  color?: string;
}

const GLYPH: Record<Marker["kind"], string> = { delay: "Delay", dispatch: "Dispatch", receipt: "Arrival", ready: "Parts-ready" };

/**
 * Shared playhead: play, pause, single-step, scrub, and marker lanes. Clicking a marker
 * pauses and jumps to its day. `differences` draws a lane of decision-difference ticks.
 */
export function Timeline({ tl, horizon, label = "Day", lanes = [], differences, onDifference }: {
  tl: TimelineState;
  horizon: number;
  label?: string;
  lanes?: MarkerLane[];
  differences?: number[];
  onDifference?: (day: number) => void;
}) {
  const left = (d: number) => `${(d / Math.max(horizon, 1)) * 100}%`;
  return (
    <div className="timeline" role="group" aria-label="Replay timeline">
      <div className="tl-controls">
        <button className="btn" onClick={() => tl.step(-1)} aria-label="Step back one day" data-testid="step-back" disabled={tl.day <= 0}>
          Back
        </button>
        <button className="btn primary" onClick={tl.toggle} data-testid="play-toggle" aria-label={tl.playing ? "Pause replay" : "Play replay"}>
          {tl.playing ? "Pause" : "Play"}<kbd>Space</kbd>
        </button>
        <button className="btn" onClick={() => tl.step(1)} aria-label="Step forward one day" data-testid="step-forward" disabled={tl.day >= horizon}>
          Next day
        </button>
        <span className="day-label" data-testid="day-label" aria-live="polite">{label} {tl.day}<span className="muted"> of {horizon}</span></span>
      </div>
      <div className="tl-track">
        {lanes.map((lane) => (
          <div className="tl-lane" key={lane.label}>
            <span className="tl-lane-name">{lane.label}</span>
            <div className="tl-lane-body">
              {byDay(lane.markers).map((g) => (
                <button key={g.day} className={`tl-mark m-${g.kind}${g.kinds.length > 1 ? " multi" : ""}`} style={{ left: left(g.day) }}
                  title={`Day ${g.day}: ${g.items.map((x) => x.text).join("; ")}`}
                  aria-label={`Day ${g.day}: ${g.kinds.map((k) => GLYPH[k]).join(", ")}`} data-testid="tl-marker" data-day={g.day}
                  onClick={() => tl.jump(g.day)}>
                  {g.kinds.length > 1 && <span className="tl-count">{g.kinds.length}</span>}
                </button>
              ))}
            </div>
          </div>
        ))}
        {differences && (
          <div className="tl-lane">
            <span className="tl-lane-name">Decisions differ</span>
            <div className="tl-lane-body">
              {differences.map((d) => (
                <button key={d} className="tl-mark m-diff" style={{ left: left(d) }} aria-label={`Decisions differ on day ${d}`}
                  title={`Decisions differ on day ${d}`} onClick={() => (onDifference ? onDifference(d) : tl.jump(d))} />
              ))}
            </div>
          </div>
        )}
        <div className="tl-lane">
          <span className="tl-lane-name" />
          <div className="tl-lane-body tl-scrub">
            <input type="range" min={0} max={horizon} step={0.05} value={tl.t} aria-label="Scrub timeline"
              data-testid="scrubber" onChange={(e) => tl.scrub(Number(e.target.value))} />
            <div className="tl-ticks" aria-hidden>
              {Array.from({ length: horizon + 1 }, (_, d) => d).filter((d) => horizon <= 12 || d % 5 === 0).map((d) => (
                <span key={d} style={{ left: left(d) }}>{d}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// one button per day: markers on the same day used to stack and hide each other
const PRIORITY: Marker["kind"][] = ["delay", "receipt", "dispatch", "ready"];
export function byDay(ms: Marker[]): { day: number; kind: Marker["kind"]; kinds: Marker["kind"][]; items: Marker[] }[] {
  const by = new Map<number, Marker[]>();
  for (const m of ms) by.set(m.day, [...(by.get(m.day) ?? []), m]);
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([day, items]) => {
    const kinds = PRIORITY.filter((k) => items.some((m) => m.kind === k));
    return { day, kind: kinds[0], kinds, items };
  });
}

export const MARKER_LEGEND = (
  <div className="tl-legend small" aria-hidden>
    <span><i className="tl-mark m-delay" />Delay</span>
    <span><i className="tl-mark m-dispatch" />Dispatch</span>
    <span><i className="tl-mark m-receipt" />Arrival</span>
    <span><i className="tl-mark m-ready" />Job parts-ready</span>
  </div>
);

const KEY_KINDS = new Set(["dispatch", "delay", "receipt", "ready", "rejected"]);

export function EventLog({ events, t, locName }: { events: SimEvent[]; t: number; locName: (id: string) => string }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.filter((e) => KEY_KINDS.has(e.kind));
  return (
    <div className="events" aria-label="Event log">
      <label className="small muted" style={{ float: "right" }}>
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show requests and completions
      </label>
      <ol>
        {shown.map((e, i) => (
          <li key={i} className={e.day <= t ? "past" : "future"}>
            <span>Day {e.day}</span>
            <span className={`kind k-${e.kind}`}>{e.kind}</span>
            <span>{locName(e.location)}: {e.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
