import { useState } from "react";
import { copyLink } from "../lib/links";
import { inputChanges, OPENING, OPTION_IDS, OPTION_NAME, sameInputs, useScenario, type Inputs } from "../state/scenario";

/** Short description of a set of inputs relative to the opening scenario. */
export function scenarioLabel(i: Inputs): string {
  const ch = inputChanges(OPENING, i);
  return ch.length ? `Opening scenario with ${ch.join(", ")}` : "Opening scenario";
}

/**
 * The compact header every view shares: which completed run is on screen, what is still calculating,
 * the selected day and plan, and the pinned comparison baseline.
 */
export function ScenarioBar() {
  const s = useScenario();
  const [copied, setCopied] = useState<boolean | null>(null);
  const shownLabel = s.shown ? scenarioLabel(s.shown.inputs) : "Opening scenario";
  const pendingChanges = s.pending && s.shown ? inputChanges(s.shown.inputs, s.pending) : [];
  const recommended = s.shown?.result.ranking.recommended;
  const baseIsShown = s.shown && sameInputs(s.shown.inputs, s.baseline.inputs) && s.baseline.option === s.option;
  return (
    <section className="scenario-bar" aria-label="Scenario" data-testid="scenario-bar">
      <div className="sb-cell sb-run">
        <span className="sb-k">Showing</span>
        <span className="sb-v" data-testid="sb-scenario">{shownLabel}</span>
        <span className="sb-run-id" data-testid="sb-run">{s.shown ? s.shown.runId : "running"}</span>
      </div>
      <div className="sb-cell">
        <span className="sb-k">Plan</span>
        <span className="sb-v" data-testid="sb-plan">
          {OPTION_NAME[s.option]}
          {s.optionChoice === null ? " (recommended)" : recommended && recommended !== s.option ? `; ${OPTION_NAME[recommended as keyof typeof OPTION_NAME]} now ranks first` : ""}
        </span>
      </div>
      <div className="sb-cell">
        <span className="sb-k">Day</span>
        <span className="sb-v tnum" data-testid="sb-day">{s.tl.day} of {s.tl.maxDay}</span>
      </div>
      <div className="sb-cell sb-base">
        <span className="sb-k">Baseline</span>
        <span className="sb-v" data-testid="sb-baseline">
          {s.baseline.pinnedRun ? `Pinned ${s.baseline.pinnedRun}` : scenarioLabel(s.baseline.inputs)},{" "}
          <select aria-label="Baseline plan" value={s.baseline.option} onChange={(e) => s.setBaselineOption(e.target.value as typeof s.option)} data-testid="sb-baseline-option">
            {OPTION_IDS.map((o) => <option key={o} value={o}>{OPTION_NAME[o]}</option>)}
          </select>
        </span>
      </div>
      <div className="sb-actions">
        <span className={`sb-status${s.pending ? " busy" : ""}`} role="status" aria-live="polite" data-testid="sb-status">
          {s.error ? <>Run failed: {s.error} <button className="btn ghost" onClick={s.retry}>Retry</button></>
            : s.pending ? <>Calculating {pendingChanges.length ? pendingChanges.join(", ") : "the new run"}. Results above are from {s.shown?.runId ?? "the last run"}.</>
              : s.baseLoading ? "Loading baseline" : "Up to date"}
        </span>
        <button className="btn ghost" onClick={s.pinBaseline} disabled={!s.shown || !!s.pending || !!baseIsShown} data-testid="pin-baseline"
          title={baseIsShown ? "The current run and plan are already the baseline" : "Compare later changes against this run and plan"}>
          Pin as baseline
        </button>
        {(s.baseline.pinnedRun || s.baseline.option !== "wait" || !sameInputs(s.baseline.inputs, OPENING)) && (
          <button className="btn ghost" onClick={s.resetBaseline} data-testid="reset-baseline">Opening baseline</button>
        )}
        <button className="btn ghost" onClick={async () => { setCopied(await copyLink()); setTimeout(() => setCopied(null), 1800); }} data-testid="copy-link">
          {copied === true ? "Link copied" : copied === false ? "Copy failed" : "Copy link"}
        </button>
        <button className="btn ghost" onClick={s.resetScenario} data-testid="reset-scenario">Reset</button>
      </div>
    </section>
  );
}
