---
name: planner-benchmark
description: Benchmark and opening stock rules for Repair Readiness Planner. Use when touching ABC or CP-SAT opening stock, operating policies (min/max, rolling horizon, Q-learning), the external dataset importer, or saved results in backend/rrp/data/results.
---

# Planner benchmark

## Fairness rules
- All operating policies see the same `Observation` (`rrp.learning.env.observe`) and the same feasible menu (`rrp.learning.policies.build_menu`). No policy reads `state.future_jobs` or future `route_disruptions`. The rolling-horizon planner replaces unbooked jobs with a forecast and drops disruptions that have not started.
- Exogenous streams (job arrivals, delays, spikes, donor changes) come from the scenario seed only, so every policy faces the same stream. `tests/test_learning.py::test_all_policies_face_the_same_scenario` checks this.
- Q-learning trains on seeds 1000 to 1399 and is frozen before evaluation on seeds from 50000. The benchmark asserts the ranges are disjoint.
- Opening stock: ABC and CP-SAT plans are fit on fit samples and scored on separate held-out samples with the same non-anticipative dispatch rule (first booked, first served; pooled stock only when the warehouse lead time meets the due date).
- Report sample counts, paired differences, and 95% intervals. Opening spend stays separate from operating cost.

## Reproduce
```bash
make train        # Q-table, about 2 minutes
make benchmark    # all experiments from the frozen policy
cd backend && uv run pytest -q tests/test_learning.py tests/test_planning.py
```
Results land in `backend/rrp/data/results/`. The API loads them at startup and never trains in a request. After regenerating, compare `benchmark_id` and `q_table_hash` and update README tables only from the new file.

## Provenance
External data: importer in `backend/rrp/data/external.py`, provenance written next to the derived fixture. Record URL, creator, license, retrieval date, checksum, rows, date range, and which fields are generated. Never commit restricted raw files.
