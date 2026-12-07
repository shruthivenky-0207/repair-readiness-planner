import { useScenario } from "../state/scenario";

/** Compact selector for the shared day. Moves the same playhead the Digital Twin and the forecast use. */
export function DayPicker({ label = "As of the close of day" }: { label?: string }) {
  const s = useScenario();
  const days = Array.from({ length: s.tl.maxDay + 1 }, (_, d) => d);
  return (
    <div className="daypick" role="group" aria-label={label} data-testid="day-picker">
      <span className="daypick-l">{label}</span>
      {days.map((d) => (
        <button key={d} aria-pressed={s.tl.day === d} onClick={() => s.tl.jump(d)} data-testid={`daypick-${d}`}
          className={d === s.shown?.result.deadline.day ? "deadline" : undefined}
          title={d === s.shown?.result.deadline.day ? `Day ${d}: earliest a recovery shipment can land` : `Day ${d}`}>
          {d}
        </button>
      ))}
    </div>
  );
}
