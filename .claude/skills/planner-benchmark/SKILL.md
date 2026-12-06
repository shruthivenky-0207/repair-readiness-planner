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
- Service is pooled over due jobs (`service` in `summarize`); a scenario with no jobs due adds nothing and is never scored 100%. Paired outcomes count lower, tie (equal to the cent), and higher separately. `cost_parts_mean` keeps 4 decimals and interval ends (`lo`, `hi`) come from unrounded values, so displayed parts and bounds reconcile. `tests/test_benchmark_kpis.py` checks all of this, plus the seed 50008 story ($385 vs $300 = $28 freight + $57 holding, no jobs).

## Reproduce
```bash
make import-external  # Car Parts zip into backend/var/external (gitignored), checksum checked
make train            # Q-table, about 2 minutes
make opening          # ABC vs CP-SAT grid: 4 budgets x 4 DC lead times, about 8 minutes -> opening_grid.json
make benchmark        # 4 policies x 2 datasets x 300 seeds, plus the 8-cell lifecycle matrix -> benchmark.json
cd backend && uv run pytest -q tests/test_learning.py tests/test_methods.py tests/test_planning.py
```
`make results` runs all four in order. `benchmark` reads the default opening plans from `opening_grid.json` to set lifecycle starting kits, so run `opening` first.
- `benchmark_v1.json` is the first benchmark (3 policies, regime read from the generator). Keep it unchanged; the CLI copies its means into `historical_v1`.
- The rolling-horizon lookahead is tuned on training seeds inside `benchmark()`; never tune on held-out seeds.
- CP-SAT runs in two stages (max weighted coverage, then min spend at that coverage). Stage two is hinted with the stage-one plan; report both statuses.
Results land in `backend/rrp/data/results/`. The API loads them at startup and never trains in a request. After regenerating, compare `benchmark_id` and `q_table_hash` and update README tables only from the new file.

## Provenance
External data: importer in `backend/rrp/data/external.py`, provenance written next to the derived fixture. Record URL, creator, license, retrieval date, checksum, rows, date range, and which fields are generated. Never commit restricted raw files.
