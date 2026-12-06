---
name: planner-dashboard
description: Frontend rules for the Repair Readiness Planner dashboard. Use when editing frontend/src (React views, React Three Fiber scene, replay timeline, comparison panels) or reviewing dashboard screenshots.
---

# Planner dashboard

## Structure
- `frontend/src/App.tsx` tabs: Disruption Lab (first), Opening Stock, Replenishment, Policy Benchmark. `?view=` selects a tab.
- Disruption Lab: `frontend/src/views/DisruptionLab.tsx` renders `scene/LabScene.tsx` (orthographic isometric diorama: Trinity DC, Cedar Hollow donor rack, Prairie Ridge cut-away with one bay per job). Bay board, kit trace, and waiting-cost control live in `components/LabPanels.tsx`. Camera views: Network, Service center, Donor; Follow shipment; Inspect affected jobs. Compare mode uses one viewport with an A/B side switch and both bay rows.
- Lab state (inputs, option, compare pair, side, view, selected bay, day) persists in `sessionStorage` key `rrp.lab.v2`, so leaving the tab does not reset it.
- Other tabs: `scene/NetworkScene.tsx` (one Canvas per viewport), labels via `scene/Labels.tsx` (DOM overlay with collision nudging), 2D fallback `scene/Fallback2D.tsx`, forced by `?webgl=off`.
- Shared replay state: `useTimeline` in `scene/Stage.tsx` is the only playhead. `scrub` pauses, `reset` stops and returns to day 0, `jump` pauses on a whole day. Timeline markers are grouped one button per day (`byDay` in `components/Timeline.tsx`).
- Global hotkeys go through `ignoreHotkey` in `lib/keys.ts`: Space and Enter on a focused button, link, tab, or checkbox belong to that control.
- Benchmark replays can be linked: `?view=benchmark&dataset=&seed=&a=&b=&day=` (`replayLink` in `views/PolicyBenchmark.tsx`).
- Data: `api/client.ts` `useLatest` aborts superseded requests. Every number on screen comes from an API response tied to a run id; never hardcode results in components.

## Visual system
- Palette in `styles.css` `:root`. Status colors: crimson waiting, green parts-ready, amber delay. Text contrast at least 4.5:1.
- Exact values sit next to every visual. Show arithmetic (for example `45 + 15 x 12 = 225`) instead of adjectives.
- No em or en dashes in UI copy. Sentence case. Labels say what the number is.

## Replay rules
- A shipment marker moves only between its recorded dispatch and arrival days.
- A bay changes status only on the frame where the simulator records the job's complete reservation (`frame.jobs[id].status`). Never animate a bay ahead of that day.
- Follow shipment replays from dispatch and pauses on the arrival day.
- Current-day differences and full-run totals are shown in separate rows and labeled.
- `Jump to first decision difference` pauses the shared timeline on the first day the two chosen actions differ.

## Accessibility and review
- Keyboard: L reset to fixture, D donor repair, 1/2/3 options, C compare, J jump to first difference, F follow shipment, I inspect affected jobs, Esc clear selection, Space play, arrows step, R network view. Bays are buttons in the bay board, so the 2D fallback is fully usable.
- Disabled controls carry a `title` that says why (no WebGL, no shipment, no job sooner).
- Reduced motion: timeline steps whole days and the camera jumps.
- Screenshot review: with `make dev` running, `cd frontend && node scripts/screenshots.mjs <dir> 1440 900`, then `1280 720` and `390 844 lab lab-trace lab-donor`. Steps include lab-trace, lab-compare, lab-tie, loss-case, fallback, reduced. Look at label overlap, horizontal overflow at 390 wide, truncation, and empty states before committing.
- Regression tests for fixed glitches: `frontend/e2e/lab.spec.ts` (markers, donor button width, Space on buttons, scrub pause, tab persistence, rapid donor clicks, tie, disabled reasons) and `frontend/e2e/tabs.spec.ts` (benchmark headline, loss case link, replenishment chart scrub, opening placement).
