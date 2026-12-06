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
              {dedupe(lane.markers).map((m) => (
                <button key={`${m.kind}-${m.day}`} className={`tl-mark m-${m.kind}`} style={{ left: left(m.day) }}
                  title={`Day ${m.day}: ${m.items.map((x) => x.text).join("; ")}`} aria-label={`${GLYPH[m.kind]} on day ${m.day}`}
                  onClick={() => tl.jump(m.day)} />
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
              data-testid="scrubber" onChange={(e) => tl.setT(Number(e.target.value))} />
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

function dedupe(ms: Marker[]): (Marker & { items: Marker[] })[] {
  const by = new Map<string, Marker & { items: Marker[] }>();
  for (const m of ms) {
    const k = `${m.kind}-${m.day}`;
    const prev = by.get(k);
    if (prev) prev.items.push(m);
    else by.set(k, { ...m, items: [m] });
  }
  return [...by.values()];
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
