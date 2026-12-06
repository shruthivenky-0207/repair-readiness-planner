---
name: planner-dashboard
description: Frontend rules for the Repair Readiness Planner dashboard. Use when editing frontend/src (React views, React Three Fiber scene, replay timeline, comparison panels) or reviewing dashboard screenshots.
---

# Planner dashboard

## Structure
- `frontend/src/App.tsx` tabs: Disruption Lab (first), Opening Stock, Replenishment, Policy Benchmark. `?view=` selects a tab.
- Disruption Lab is a decision document, top to bottom: situation strip, recommendation card and donor breakdown (with the only Add donor repair button), comparison table with trade-off sentence and waiting-cost control, jobs table, then the replay (`scene/LabScene.tsx`) with a selected-day panel, bay board, labeled milestones, event log, and Data and methods. Decision components: `components/LabDecision.tsx`; bay board, kit trace, waiting cost: `components/LabPanels.tsx`. Every sentence is generated from the run.
- The comparison is fixed at the decision deadline and the full run; scrubbing changes only the selected-day panel.
- Lab state lives in the URL (`delay, donor, cost, walkins, option, day, bay`) and in `sessionStorage` key `rrp.lab.v3`. A shared link wins over saved state. View-owned parameters are in `lib/links.ts`; `viewFromUrl` sends a link with benchmark parameters and no Lab parameters to Policy Benchmark.
- Policy Benchmark has three labeled scopes: across held-out scenarios (scorecard against a selectable baseline, default Adaptive + rule), the selected 60-day scenario (cost reconciliation and first decision difference), and the selected replay day (one map with a policy toggle, optional side by side). IDs, hashes, seeds, and provenance sit in Data and methods.
- KPI labels and definitions come from `lib/kpi.tsx` (`KPI`, `Def`). Paired stats are stored "a - b" in ranking order; use `pairVs` in `views/PolicyBenchmark.tsx` to orient them against the chosen baseline.
- Other tabs: `scene/NetworkScene.tsx` (one Canvas per viewport), labels via `scene/Labels.tsx` (DOM overlay with collision nudging), 2D fallback `scene/Fallback2D.tsx`, forced by `?webgl=off`.
- Shared replay state: `useTimeline` in `scene/Stage.tsx` is the only playhead. `scrub` pauses, `reset` stops and returns to day 0, `jump` pauses on a whole day. Timeline markers are grouped one button per day (`byDay` in `components/Timeline.tsx`).
- Playback keys go through `ignoreHotkey` in `lib/keys.ts`: Space and Enter on a focused button, link, tab, or checkbox belong to that control.
- Benchmark links: `?view=benchmark&dataset=&seed=&a=&b=&day=`, `a` the baseline and `b` the compared policy.
- Data: `api/client.ts` `useLatest` aborts superseded requests. Every number on screen comes from an API response tied to a run id; never hardcode results in components.

## Visual system
- Palette in `styles.css` `:root`. Status colors: crimson waiting, green parts-ready, amber delay. Text contrast at least 4.5:1.
- Exact values sit next to every visual. Show arithmetic (for example `45 + 15 x 12 = 225`) instead of adjectives.
- No em or en dashes in UI copy. Sentence case. Labels say what the number is.

## Replay rules
- A shipment marker moves only between its recorded dispatch and arrival days.
- A bay changes status only on the frame where the simulator records the job's complete reservation (`frame.jobs[id].status`). Never animate a bay ahead of that day.
- Follow shipment replays from dispatch and pauses on the arrival day.
- Selected-day values, by-deadline values, and full-run totals are shown in separate, labeled groups. A difference is named ("$85 lower", "Same"), never "right minus left".
- `Jump to first decision difference` pauses the shared timeline on the first day the two chosen actions differ.

## Accessibility and review
- One visible control per action, no key hints in the decision area. Keys: Space play, arrows step, Esc clear the selected bay. Bays are buttons in the bay board, so the 2D fallback is fully usable.
- Disabled controls carry a `title` that says why (no WebGL, no shipment, no job sooner).
- Reduced motion: timeline steps whole days and the camera jumps.
- Screenshot review: with `make dev` running, `cd frontend && node scripts/screenshots.mjs <dir> 1440 900`, then `1280 720` and `390 844 lab lab-trace lab-donor`. Steps include lab-trace, lab-replay, lab-tie, loss-case, compare-detail, lifecycle, fallback, reduced. Look at label overlap, horizontal overflow at 390 wide, truncation, and empty states before committing.
- Regression tests: `frontend/e2e/lab.spec.ts` (first-screen fixture numbers, donor toggle, exact tie, no-delay tie, scrub versus fixed comparison, milestones, share link, Space on buttons, scrub pause, tab persistence, rapid donor clicks), `frontend/e2e/benchmark.spec.ts` (legacy link routing, seed 50008 reconciliation, scorecard and baseline switch, breakdown sums, example replays, markers), `frontend/e2e/tabs.spec.ts`, `frontend/e2e/views.spec.ts`.
