---
name: planner-dashboard
description: Frontend rules for the Repair Readiness Planner dashboard. Use when editing frontend/src (React views, React Three Fiber scene, replay timeline, comparison panels) or reviewing dashboard screenshots.
---

# Planner dashboard

## Structure
- `frontend/src/App.tsx` tabs: Disruption Lab (first), Opening Stock, Replenishment, Policy Benchmark. `?view=` selects a tab.
- 3D: `frontend/src/scene/NetworkScene.tsx` (one Canvas per viewport), labels via `scene/Labels.tsx` (DOM overlay with collision nudging), 2D fallback `scene/Fallback2D.tsx`, forced by `?webgl=off`.
- Shared replay state: `useTimeline` in `scene/Stage.tsx`. Side-by-side comparisons use one timeline, one camera preset, and one day for both sides (`components/CompareStage.tsx`).
- Data: `api/client.ts` `useLatest` aborts superseded requests. Every number on screen comes from an API response tied to a run id; never hardcode results in components.

## Visual system
- Palette in `styles.css` `:root`. Status colors: crimson waiting, green parts-ready, amber delay. Text contrast at least 4.5:1.
- Exact values sit next to every visual. Show arithmetic (for example `45 + 15 x 12 = 225`) instead of adjectives.
- No em or en dashes in UI copy. Sentence case. Labels say what the number is.

## Replay rules
- A shipment marker moves only between its recorded dispatch and arrival days.
- Current-day differences and full-run totals are shown in separate rows and labeled.
- `Jump to first decision difference` pauses the shared timeline on the first day the two chosen actions differ.

## Accessibility and review
- Keyboard: L load, D donor repair, 1/2/3 options, C compare, Space play, arrows step, R reset camera. Inputs keep focus rings.
- Reduced motion: timeline steps whole days and the camera jumps.
- Screenshot review: with `make dev` running, `cd frontend && node scripts/screenshots.mjs <dir> 1440 900` (also 1280 720). Look at label overlap, truncation, and empty states before committing.
