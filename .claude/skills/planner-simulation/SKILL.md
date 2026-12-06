---
name: planner-simulation
description: Simulator contracts for Repair Readiness Planner. Use when changing backend/rrp/simulation, planning/feasibility.py, the interview fixture, or anything that produces parts-ready, waiting job-day, freight, or donor capacity numbers.
---

# Planner simulation

## Contracts that tests enforce
- Parts-ready means every part in a job's kit is reserved for that job at once (`SimState.try_reserve`, all or nothing). It says nothing about technician capacity or repair completion.
- Units are conserved: on hand + reserved + in transit + consumed is constant per part except for receipts from outside the network. See `backend/tests/test_simulator.py`.
- Daily order (`backend/rrp/simulation/engine.py` docstring): receipts, completions, bookings, reservations, backlog measurement, planning, dispatch. Do not reorder without updating the README.
- Every policy gets candidate actions from `rrp.planning.feasibility.feasible_actions`. Dispatch re-checks feasibility and logs a `rejected` event instead of overdrawing a source.
- Donor protection: `transfer_capacity` = unreserved on hand - kits committed to donor jobs inside the 14-day window - protected reserve. Inbound donor receipts are not counted.
- Reported KPIs come from `engine.job_metrics`: need date = request day + 1; waiting job-days per job = max(0, min(ready, cutoff) - need) with cutoff = last simulated day; on-time rate = due jobs ready by their need date / all due jobs, None when none are due; overdue at close = due and incomplete at the day's closing snapshot. The internal `js.waiting_days` counter feeds the rolling-horizon rollout only; changing it changes policy decisions.
- Interview scoring: modeled decision cost = added freight over Wait + job-day cost x (Prairie Ridge + Cedar Hollow job-days). Break-even compares expedite with transfer, or with wait when no transfer is feasible (`_pairwise`, status ok, no_threshold, no_feasible_expedite).

## Deterministic walkthrough
Inputs: `backend/rrp/data/fixtures/interview_scenario.json`. Outputs: `rrp.simulation.scenario.evaluate_interview`.
Check before and after any change:
```bash
cd backend && uv run pytest -q tests/test_interview.py
```
Expected at delay 5, $15 per job-day (also `tests/test_kpis.py`): jobs parts-ready by day 1 are 1, 4, 6 of 6; missing after day 1 are 5, 2, 0; waiting job-days 30, 12, 0; added freight $0, $45, $240; modeled decision cost $450, $225, $240. PRR-J5 and PRR-J6 are ready day 7 under transfer. Recommended: transfer, break-even $16.25.
With the donor repair: capacity 6 - 3 - 1 = 2; transfer 2 kits, 18 job-days (315); expedite recommended, break-even $10.83.
At exactly the break-even cost (`ranking.pairwise.break_even_exact`) the ranking reports `tied: ["transfer", "expedite"]` and lists the lower-freight option first; one cent above, expedite wins.
If a number moves, find the cause in the simulator before editing the fixture or the UI copy.

## Run IDs
Every API run is stored by `rrp.data.store.Store.save_run` as `run-NNNNN` with an input hash and engine version. The UI shows the run line and must ignore responses from superseded requests (`useLatest` in `frontend/src/api/client.ts`).
