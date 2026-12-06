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
- A waiting job-day is one open job past its requested day without a complete kit, counted once per day.

## Deterministic walkthrough
Inputs: `backend/rrp/data/fixtures/interview_scenario.json`. Outputs: `rrp.simulation.scenario.evaluate_interview`.
Check before and after any change:
```bash
cd backend && uv run pytest -q tests/test_interview.py
```
Expected at delay 5, $15 per job-day: wait 30 job-days (score 450); transfer 3 kits, $45, day 1, 3 jobs sooner, 12 job-days (45 + 15 x 12 = 225); expedite 5 kits, $240, day 1, 5 jobs sooner, 0 job-days (240). Recommended: transfer, break-even $16.25.
With the donor repair: capacity 6 - 3 - 1 = 2; transfer 2 kits, 18 job-days (315); expedite recommended, break-even $10.83.
At exactly the break-even cost (`ranking.pairwise.break_even_exact`) the ranking reports `tied: ["transfer", "expedite"]` and lists the lower-freight option first; one cent above, expedite wins.
If a number moves, find the cause in the simulator before editing the fixture or the UI copy.

## Run IDs
Every API run is stored by `rrp.data.store.Store.save_run` as `run-NNNNN` with an input hash and engine version. The UI shows the run line and must ignore responses from superseded requests (`useLatest` in `frontend/src/api/client.ts`).
