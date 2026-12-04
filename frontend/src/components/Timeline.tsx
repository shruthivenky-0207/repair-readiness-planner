import type { SimEvent } from "../api/types";

interface TL {
  t: number;
  day: number;
  playing: boolean;
  toggle: () => void;
  setT: (v: number) => void;
}

export function Timeline({ tl, horizon, label = "Day" }: { tl: TL; horizon: number; label?: string }) {
  return (
    <div className="timeline" role="group" aria-label="Replay timeline">
      <button className="btn" onClick={tl.toggle} data-testid="play-toggle" aria-label={tl.playing ? "Pause replay" : "Play replay"}>
        {tl.playing ? "Pause" : "Play"}<kbd>Space</kbd>
      </button>
      <span className="day-label" data-testid="day-label">{label} {tl.day}</span>
      <input type="range" min={0} max={horizon} step={reducedStep()} value={tl.t} aria-label="Scrub timeline"
        data-testid="scrubber" onChange={(e) => tl.setT(Number(e.target.value))} />
      <span className="small muted">of {horizon}</span>
    </div>
  );
}

function reducedStep() {
  return 0.05;
}

export function EventLog({ events, t, locName }: { events: SimEvent[]; t: number; locName: (id: string) => string }) {
  const shown = events.filter((e) => e.kind !== "request" || e.day <= 0 || e.location !== "");
  return (
    <div className="events" aria-label="Event timeline">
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
