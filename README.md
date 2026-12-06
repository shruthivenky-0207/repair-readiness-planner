# Repair Readiness Planner

A service center can have six door actuators on the shelf and still start only one repair. Each repair also needs an $18 mounting kit, and there is one kit. This project plans service parts by the number of repairs they make possible, not by the units on hand.

It answers four planning questions for a new service center:

1. Which parts to stock locally, and which to pool at the regional DC.
2. When to reorder, and how much.
3. When a shipment is late: wait, transfer from a nearby center, or expedite.
4. Which of two operating policies is better, and on which day their decisions split.

This is an independent portfolio project. It is not affiliated with Tesla and makes no claims about Tesla's systems, data, or policies. Facilities, parts, costs, jobs, and disruptions are synthetic. One benchmark mode borrows the month-to-month shape of demand from a public dataset, described under [External data](#external-data).

![Disruption Lab first screen: the late shipment, 5 of 6 jobs blocked, the transfer recommendation, and the wait, transfer, expedite comparison](docs/screenshots/disruption-lab.png)

A repair is **parts-ready** when every part in its kit is reserved for it. The simulator reserves the whole kit in one operation, so a job holds all of its parts or none, and two jobs never claim the same unit.

## Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| uv | tested with 0.13.7 | Installs Python 3.12 and the pinned backend packages from `backend/uv.lock`. |
| Python | 3.12 | Fetched by uv. The pinned OR-Tools 9.12 has no wheels for Python 3.14 or newer. |
| Node.js | 22 or newer (tested with 26.9) | npm 10 or newer. Packages are pinned in `frontend/package-lock.json`. |
| make, git, curl | any recent | Used by the commands below. |

No API keys or paid services. After `make setup`, the app runs offline: the saved policy, benchmark, opening grid, and the derived external demand patterns are committed. Only `make import-external` needs the network, to download the public dataset again.

## Run it

```bash
gh repo clone shruthivenky-0207/repair-readiness-planner   # private repo: gh, or git clone with your GitHub credentials
cd repair-readiness-planner
make setup
make dev
```

`make setup` runs `uv sync --frozen` in `backend/` and `npm ci` in `frontend/`. `make dev` loads fixtures and saved results into SQLite at `backend/var/rrp.sqlite`, then starts both servers. Press Ctrl+C to stop both.

| What | URL |
| --- | --- |
| Dashboard | http://localhost:5173 |
| API health | http://127.0.0.1:8000/api/health |
| API docs | http://127.0.0.1:8000/docs |

Quick check from another terminal. Both should print `"status":"ok"` and `"benchmark_available":true`. The second goes through the dashboard's proxy.

```bash
curl -s http://127.0.0.1:8000/api/health
curl -s http://localhost:5173/api/health
```

## 90-second walkthrough

**Planner: one shipment, one decision today.**

1. Open http://localhost:5173. **Network and Disruption Lab** opens on the decision, not the map. The top strip says SH-1001 (5 mounting kits) is 5 days late, due day 2 and now day 7; **5 of 6 jobs** at Prairie Ridge are missing parts; and kits are needed by **day 1**, the earliest day a recovery shipment can arrive.
2. Read the recommendation: **Transfer 3 kits from Cedar Hollow.** Prairie Ridge has 1 of 6 jobs parts-ready today. The transfer gets 4 of 6 parts-ready by day 1; PRR-J5 and PRR-J6 wait until day 7. Cedar Hollow has 6 unreserved, 2 committed in the window, and 1 protected, so 3 are transferable.
3. Read the comparison beside it. Jobs parts-ready by day 1: 1, 4, and 6 of 6. Waiting job-days: 30, 12, 0. Added freight $0, $45, $240 and waiting penalty $450, $180, $0 are listed separately, then summed into the modeled decision cost: **$450, $225, $240**. The sentence underneath says expedite spends $195 more freight, readies 2 more jobs by day 1, avoids 12 more job-days, costs $15 more at $15 per job-day, and ties at **$16.25**. Click **Break-even $16.25**: the tie goes to transfer, the lower-freight option. Click **$15** to go back.
4. Click **Add donor repair** next to the Cedar Hollow breakdown. Committed kits go from 2 to 3, so transferable kits fall from 3 to 2. With 2 kits, transfer readies 3 of 6 by day 1 and costs $315, so **Expedite 5 kits from Trinity DC** ($240) becomes the recommendation, and the note says why. Click **Remove donor repair**.
5. Scroll to **Replay**. The route line states what the selected option ships, where, and when, and which bays it changes. Drag the scrubber or click a milestone (**Day 0 Dispatch**, **Day 1 Arrival**, **Day 1 Parts-ready**): the selected-day panel updates, while the comparison above stays fixed at day 1 and the full run. Click bay **PRR-J3** to trace its kit to each source. **Copy link to this view** reproduces the inputs, option, and day.

**Leadership: which replenishment policy to run.**

6. Open **Policy Benchmark**. The scorecard covers 300 held-out scenarios against a named baseline (Adaptive + rule, selectable). It shows the policy with the lowest observed mean modeled operating cost, the paired difference with its 95% interval, lower/tie/higher counts, on-time rate with the job counts behind it, waiting job-days with the 90th percentile, scenarios ending with overdue jobs, Cedar Hollow impact, and a cost breakdown that sums to the mean.
7. Click **Replay the costliest loss**. The selected 60-day scenario reconciles each policy's cost into waiting, freight, holding, and donor charges, then shows the first day the two policies decided differently: what each could see, what was feasible, what it chose, and what followed. The replay day below has one map with a policy toggle.

## Before and after this revision

| Before | After |
| --- | --- |
| ![Earlier Disruption Lab: network scene first, decision in a side panel](docs/screenshots/before-disruption-lab.png) | ![Disruption Lab with the recommendation and comparison first](docs/screenshots/disruption-lab.png) |

The earlier Lab opened on the 3D scene and kept the decision in a side panel with keyboard hints, run hashes, a compare mode, and a second donor button. The redesign puts the decision first and the scene below it, with one control per action.

| Donor repair added | Break-even tie | Replay with milestones |
| --- | --- | --- |
| ![Donor repair: transferable 3 to 2, expedite recommended](docs/screenshots/disruption-donor.png) | ![Tie at the break-even cost](docs/screenshots/disruption-tie.png) | ![Replay of the transfer with the selected-day panel and labeled milestones](docs/screenshots/disruption-replay.png) |

The Lab is also checked at [1280 x 720](docs/screenshots/disruption-lab-1280.png) and [390 px wide](docs/screenshots/disruption-lab-narrow.png).

### Numbers corrected in this revision

- **On-time rate counted scenarios with no jobs as 100%.** 135 of the 300 External Benchmark scenarios have no Prairie Ridge job due; each used to add a perfect score to the average. The rate is now pooled over due jobs (for example Rolling horizon 5,067 of 5,165) and a scenario with no jobs due shows **No jobs due**.
- **Seed 50008 looked like a service result.** Both policies showed zero waiting job-days and 100% on time, but the scenario has no Prairie Ridge jobs at all. Its $85 difference is $28 of Prairie Ridge freight plus $57 of holding (468 against 240 kit-days at $0.25), which the scenario view now spells out.
- **A job still missing parts at the cutoff counted one day too many.** Waiting now runs through the close of the last simulated day. Q-learning's Interview mean moved from $600.91 to $600.26 and Fixed min/max from $590.96 to $590.71; the ranking did not change.
- **"Cheaper in 23% of scenarios" counted ties as losses.** Rolling horizon against Q-learning on the External Benchmark is lower in 68, tied in 136, and higher in 96 of 300.
- **The break-even used Prairie Ridge job-days only, and the score used total freight.** Both now match the ranking rule: added freight over Wait, and job-days at Prairie Ridge and Cedar Hollow.
- **A benchmark link opened the Lab.** Links that carried benchmark parameters with view=lab now open Policy Benchmark with the dataset, seed, pair, and day.

Glitches fixed in the earlier revision, still covered by browser tests: stacked timeline markers, Space on a focused button also toggling playback, scrubbing not pausing playback, and the Lab resetting after a tab switch.

## What each view shows

| View | Question | Main controls |
| --- | --- | --- |
| Network and Disruption Lab | Wait, transfer, or expedite for the late kit shipment, decided today | delay, walk-ins, reset, copy link; cost of one waiting job-day with Break-even; Add donor repair beside the donor breakdown; replay option, camera views, Follow shipment, Highlight jobs ready sooner, bay board and kit trace, milestones |
| Opening Stock | Stock locally or pool at the DC; ABC rule or CP-SAT | budget, DC lead time, minimum critical coverage (live solve), plan and site in 3D, part selection |
| Replenishment | When and how much to reorder; fixed or adaptive min/max | part, demand multiplier, actual lead time; click or drag the kits chart to set the day |
| Policy Benchmark | Which replenishment policy to run, what service it delivers, what it costs, and where it loses | dataset, baseline, copy link; example replays; seed and compared policy; one map with a policy toggle or side by side; first and next decision difference |

Share links: `?view=lab&delay=&donor=&cost=&walkins=&option=&day=&bay=` and `?view=benchmark&dataset=&seed=&a=&b=&day=`, where `a` is the baseline and `b` the compared policy.

![Policy Benchmark scorecard against the Adaptive + rule baseline](docs/screenshots/policy-benchmark.png)

## Architecture

```mermaid
flowchart LR
  subgraph UI["React + TypeScript (Vite)"]
    Lab["Disruption Lab"]
    Open["Opening Stock"]
    Rep["Replenishment"]
    Bench["Policy Benchmark"]
    Scene["3D scene (React Three Fiber)\n2D SVG fallback, camera sync"]
  end
  subgraph API["FastAPI: validation and serialization"]
    R1["/api/scenarios/interview/run"]
    R2["/api/opening/grid, /api/opening/solve"]
    R3["/api/replenishment/compare"]
    R4["/api/benchmarks/latest, /compare"]
    R5["/api/explain, /api/external/provenance"]
  end
  subgraph Core["Python backend"]
    Dom["domain: network, parts, kits, jobs"]
    Plan["planning: demand, ABC, CP-SAT,\nmin/max, feasibility"]
    Sim["simulation: daily event loop,\nscenario options, run comparison"]
    Learn["learning: policies, Q-learning,\nrolling horizon, benchmark"]
    Ext["data/external: importer, provenance"]
  end
  DB[("SQLite: scenarios,\nrun history, benchmarks")]
  Files[("fixtures/*.json\nresults/*.json\nexternal/carparts_patterns.json")]
  Lab & Open & Rep & Bench --> Scene
  UI -- "typed JSON over /api (Vite proxy)" --> API
  API --> Plan & Sim & Learn
  Plan & Sim & Learn --> Dom
  Learn --> Ext
  API --> DB
  Files --> DB
```

The backend does all inventory arithmetic, scoring, ranking, and policy evaluation; the frontend renders what it returns. Every interview run gets a run id and input hash. Requests are latest-wins, and each view checks that a response matches the current selection (dataset, seed, and policy pair) before showing it. Benchmark summaries are precomputed; decision traces for one seed are computed on request in well under a second.

| Path | Contents |
| --- | --- |
| `backend/rrp/domain` | Pydantic models for the network, parts, compatibility, repair templates, and jobs |
| `backend/rrp/data` | Fixtures, SQLite store, external importer, saved results |
| `backend/rrp/planning` | Demand estimate, opening stock (single center and network), min/max, feasibility |
| `backend/rrp/simulation` | Daily event loop, interview scenario, replenishment runs, run comparison |
| `backend/rrp/learning` | Benchmark environment, four policies, Q-learning, evaluation |
| `backend/rrp/api` | FastAPI routes and request schemas |
| `frontend/src` | Views, shared scene, timeline, typed API client |

## Methods

### KPI definitions

Every number on screen names its scope (one job, the decision group, one replay day, one 60-day scenario, or the held-out set), its unit, its baseline when it is a difference, and which direction is better. The **?** next to a label opens the same text. The code is `rrp.simulation.engine.job_metrics`, `rrp.simulation.scenario`, and `rrp.learning.benchmark`.

| Measure | Definition |
| --- | --- |
| Parts-ready | The first day every required part is reserved for one job. Each job counts once. A parts-ready job can still wait for a technician. |
| Need date | Request day + 1. |
| Jobs parts-ready by day X | Jobs in a named group (Prairie Ridge jobs open on day 0) with parts-ready day on or before X, shown as "4 of 6". X is the earliest day a feasible recovery shipment can arrive. |
| On-time parts-ready rate | Jobs due in the window that are parts-ready on or before their need date, divided by all jobs due. Unresolved jobs stay in the denominator. No jobs due shows **No jobs due**. The scorecard pools jobs across scenarios. |
| Overdue at close of day X | Jobs due on or before X whose kit is incomplete at that day's closing snapshot. A job due today can be overdue at close with zero waiting days so far. |
| Waiting job-days | Per job, max(0, parts-ready day - need date). A job still missing parts at the cutoff counts through the close of the last simulated day (day 9 in the Lab, day 59 in the benchmark) and is also reported as overdue. Five jobs due day 1 and ready day 7 are 30. |
| Jobs ready sooner than Wait | Jobs parts-ready earlier than under Wait. A job unresolved under Wait counts as later than any ready day in the run; a job unresolved under both is not counted. |
| Added freight | Shipping expense of the option minus the shipping expense under Wait. "Total simulated freight" is the network-wide total, including Cedar Hollow's own reorders. |
| Modeled decision cost | Added freight + $15 x waiting job-days at Prairie Ridge and Cedar Hollow, so a transfer that delays the donor pays for it. Lowest wins; a tie goes to the lower-freight option. Break-even = extra freight of expedite over its competitor (transfer, or wait when no transfer is possible) / extra job-days it avoids; there is no break-even when expedite avoids nothing more. |
| Transferable donor kits | Unreserved donor kits - kits needed by donor jobs in the next 14 days that are not yet parts-ready - protected reserve, floored at zero. Kits already reserved are not in unreserved stock, so they count once. |
| Cedar Hollow job-days added | Donor waiting job-days under the option minus under Wait. |
| Modeled operating cost | Per 60-day scenario: $15 per Prairie Ridge waiting job-day (accrues each day past need date) + total simulated freight (charged at dispatch) + $0.25 per kit-day at Prairie Ridge (on hand plus reserved, counted at each day's planning step) + $15 per Cedar Hollow waiting job-day. Opening inventory spend is separate; the lifecycle table can add it. |
| Paired difference | Policy cost minus baseline cost on the same seed; mean and 95% interval (1.96 x sample sd / sqrt(n)). An interval that crosses zero is reported as a lower observed mean with an uncertain advantage. |
| Lower, tie, higher | Scenario counts against the baseline; costs equal to the cent are a tie. |

### Opening stock: ABC rule or CP-SAT

Two new centers (Prairie Ridge and Brazos Bend) open together. Stock can sit at either center or in a shared pool at Trinity DC. Both methods get the same budget, storage per site, DC supply, pack sizes, compatible parts, and demand model.

- **Demand.** 28 days of Poisson repair jobs per center, repair type, and vehicle group, from comparable centers' rates times each center's synthetic vehicle population. Booking leads are 0 days (30% of jobs), 1 (15%), 3 (25%), and 7 (30%). In 30% of samples the DC lead time is 3 days longer for the whole horizon.
- **Dispatch, shared by both methods.** Jobs are served in booking order and reserve their whole kit or nothing. A part can come from the pool only if the DC lead time in that sample is at most the job's booking lead; otherwise it must be local. A kit may mix local and pooled parts. No unit is used twice, and nothing is replenished inside the 28 days. The rule uses only what is known when the job is booked.
- **ABC rule.** Parts are ranked by 28-day usage times unit cost. The top share of usage value is class A, the next slice class B, the rest class C. Each class stocks mean plus z standard deviations, with class A optionally pooled at the DC. Critical parts get at least the class B factor and a local pack. Packs are added in priority order until budget, storage, or supply binds. The thresholds, the three z factors, and A placement are tuned over a 144-point grid on the fit samples, so the baseline is the best version of the rule, not a default one.
- **CP-SAT.** Integer packs per part and site. Stage one maximizes weighted on-time complete-kit coverage over the fit samples under the dispatch constraints. Stage two holds that coverage and minimizes spend, starting from the stage-one plan. An optional constraint sets a minimum critical-repair coverage.
- **Scoring.** Plans are fit on 16 samples (seed 7) and scored on 200 separate samples (seed 10007). Weighted coverage = weighted jobs with a complete kit on time / weighted jobs demanded.

### Replenishment: fixed or adaptive min/max

```
position = unreserved on hand + inbound in transit - backorders
min = ceil(mu x L + z x sigma x sqrt(L))
max = min + max(pack size, ceil(mu x 7))
```

Backorders are units owed to due jobs that do not hold a kit. When position is at or below min, the policy orders max minus position, rounded up to whole packs and capped by what the DC can ship. **Fixed** uses the planning estimate and quoted lead time. **Adaptive** re-estimates mu and sigma from the last 14 days of requests and uses the longer of the quoted and recently realized lead times. The view runs both on the same job stream and shows on-hand, inbound, commitments, position, min/max, the pack-rounded order, source, ETA, and jobs at risk before the next receipt.

### Daily simulator event order

1. Receipts (a route disruption starting today first pushes ETAs on that route).
2. Completions consume reserved parts.
3. Requests: booked jobs become visible; due jobs join the backlog.
4. Reservations, oldest first, whole kit at once.
5. Backlog measurement: each overdue job without a kit adds one job-day.
6. Planning: every policy sees the same snapshot and feasible menu.
7. Dispatches leave today; freight is charged once.

Every unit is unreserved, reserved, in transit, or consumed, and tests check the total never changes.

### Operating policies

Scope: one constrained part, the mounting kit at Prairie Ridge, with Cedar Hollow as donor and Trinity DC as source, over 60-day episodes. Actuators are held ample so the experiment isolates the kit decision. Scenarios mix route delays (+4 to +9 days for 6 to 14 days), demand spikes (x2 to x3 for 7 to 14 days, synthetic dataset only), and donor schedule changes.

All four policies see the same observation and the same feasible menu each day: wait, replenish, transfer, expedite, replenish + transfer, replenish + expedite. The observation includes a demand regime computed from bookings already seen (spike when requests in the last 7 days are at least 3 and at least 1.8 times the planned 7-day volume).

- **Fixed min/max** replenishes at its fixed min and never recovers.
- **Adaptive min/max with recovery rule** replenishes at its adaptive min. When kits are needed before a receipt two or more days away, it transfers if the donor covers at least half the need, otherwise expedites.
- **Rolling horizon** scores each feasible action by simulating the next H days on a planning copy of the state, then following the adaptive rule. The copy keeps stock, reservations, in-transit shipments, booked jobs, and route conditions in force today. Unbooked jobs are replaced by a forecast from observed bookings, and disruptions that have not started are dropped. H is picked from {3, 5, 7} on training seeds (5 won) and frozen.
- **Q-learning** is tabular: state is position minus adaptive min, kits needed before the next receipt, overdue jobs, days to next receipt, regime, and donor capacity. Trained for 15,000 episodes on synthetic seeds 1000 to 1399 (alpha 0.1, gamma 0.95, epsilon 1.0 to 0.05), then frozen. It is not retrained for the external dataset.

**Modeled operating cost** per scenario = $15 per waiting job-day at Prairie Ridge + network freight (including the donor's reorders after a transfer) + $0.25 per kit held per day + $15 per donor shortage job-day. Opening spend is reported separately.

## Results

All numbers below come from the committed `backend/rrp/data/results/benchmark.json` (`bench-d7c994c33b70`, Q-table `fd949240b953`) and `opening_grid.json`, regenerated with the commands under [Reproduce](#reproduce).

### Opening stock, $18,000 budget, 3-day DC lead

200 held-out samples, 151.8 jobs demanded per sample across both centers.

| | ABC rule (tuned) | CP-SAT | CP-SAT minus ABC |
| --- | --- | --- | --- |
| Spend | $17,988 | $17,992 | $4 |
| Weighted coverage | 61.4% | 83.1% | +21.7 pp |
| Job coverage | 66.8% | 83.6% | +16.8 pp |
| Critical repair coverage (75.5 jobs per sample) | 50.1% | 87.0% | +36.9 pp |
| Jobs without a complete kit, mean | 50.4 | 24.9 | -25.5 |
| Coverage, worst 10% of samples | 56.2% | 77.5% | |
| Stock unused after 28 days | $3,822 | $1,802 | |
| Value pooled at the DC | $0 | $4,574 | |

CP-SAT coverage stage: OPTIMAL. Spend stage: stopped at its 15 s limit with a feasible plan at that coverage. Total solve time 23 s. The tuned ABC rule kept every class local; its best fit-sample setting was `a_share 0.7, z_a 0, z_b 0.5, z_c 1.0`.

Across the grid (budgets $12,000 to $21,000, DC lead 1 to 8 days), CP-SAT leads by 12.8 to 30.5 points of weighted coverage. The lead time matters less than expected. At 8 days no booking lead is long enough to use the pool, so CP-SAT keeps everything local and still reaches 82.9% at $18,000. Most of its gain comes from buying complete kits, not from pooling. Some grid points stop at the time limit as FEASIBLE with gaps up to 0.2%; the view shows each status.

For the mounting kit, the ABC rule puts 7 at Prairie Ridge and 6 at Brazos Bend. CP-SAT puts 4, 5, and 5 in the pool, and serves pooled kits only to jobs booked at least 3 days ahead.

**Earlier single-center check, kept separately.** The first version planned Prairie Ridge alone with no pool, against a part-by-part rule, at $11,000. Rerun for this revision: CP-SAT 94.1% weighted coverage for $10,954; part-by-part 67.1% for $10,993. It uses a different model and denominator (one center, 69.1 jobs per sample), so it does not compare with the table above.

![Opening Stock: ABC rule versus CP-SAT, mounting kit selected](docs/screenshots/opening-stock.png)

### Daily operations, 300 held-out scenarios per dataset

No service target is set, so the ranking is by mean modeled operating cost and the service measures are reported next to it. Rolling horizon has the lowest observed mean on both datasets: $555.20 on the Interview Scenario and $410.77 on the External Benchmark. Adaptive + rule is the only policy that readies every due job on time on both.

Interview Scenario (synthetic). Per 60-day scenario; the parenthesis is the 95% interval half-width for the mean.

| | Fixed min/max | Adaptive + rule | Rolling horizon | Q-learning |
| --- | --- | --- | --- | --- |
| Mean modeled operating cost | $590.71 (21) | $578.04 (15) | $555.20 (15) | $600.26 (23) |
| On-time parts-ready, pooled over due jobs | 94.8% (10,917 of 11,512) | 100.0% (11,512 of 11,512) | 98.7% (11,364 of 11,512) | 93.6% (10,772 of 11,512) |
| Waiting job-days, mean (p90) | 5.14 (17.1) | 0.00 (0.0) | 0.61 (2.0) | 4.90 (13.0) |
| Scenarios ending with overdue jobs | 2 of 300 | 0 of 300 | 1 of 300 | 9 of 300 |
| Cedar Hollow waiting job-days, mean | 0.017 | 0.017 | 0.013 | 0.023 |
| Cost: Prairie Ridge waiting | $77.05 | $0.00 | $9.20 | $73.45 |
| Cost: total simulated freight | $440.37 | $461.55 | $455.47 | $445.13 |
| Cost: holding | $73.04 | $116.24 | $90.34 | $81.34 |
| Cost: Cedar Hollow waiting | $0.25 | $0.25 | $0.20 | $0.35 |
| Decision time, mean | 0.05 ms | 0.09 ms | 1.19 ms | 0.09 ms |

0 of 300 scenarios have no Prairie Ridge job due; the pooled rate counts jobs, so they add nothing to it.

External Benchmark (public demand shape, held-out months; everything else synthetic). Per 60-day scenario; the parenthesis is the 95% interval half-width for the mean.

| | Fixed min/max | Adaptive + rule | Rolling horizon | Q-learning |
| --- | --- | --- | --- | --- |
| Mean modeled operating cost | $507.73 (60) | $464.58 (31) | $410.77 (33) | $430.89 (46) |
| On-time parts-ready, pooled over due jobs | 87.2% (4,504 of 5,165) | 100.0% (5,165 of 5,165) | 98.1% (5,067 of 5,165) | 91.8% (4,741 of 5,165) |
| Waiting job-days, mean (p90) | 7.23 (8.2) | 0.00 (0.0) | 0.40 (1.0) | 3.85 (6.1) |
| Scenarios ending with overdue jobs | 0 of 300 | 0 of 300 | 0 of 300 | 2 of 300 |
| Cedar Hollow waiting job-days, mean | 0.003 | 0.003 | 0.003 | 0.003 |
| Cost: Prairie Ridge waiting | $108.40 | $0.00 | $6.05 | $57.80 |
| Cost: total simulated freight | $300.45 | $336.12 | $321.33 | $294.49 |
| Cost: holding | $98.83 | $128.41 | $83.34 | $78.55 |
| Cost: Cedar Hollow waiting | $0.05 | $0.05 | $0.05 | $0.05 |
| Decision time, mean | 0.05 ms | 0.09 ms | 0.90 ms | 0.09 ms |

135 of 300 scenarios have no Prairie Ridge job due; the pooled rate counts jobs, so they add nothing to it.

Paired against the baseline, Adaptive + rule, on the same seeds (policy minus baseline; a tie is equal to the cent):

| Dataset | Policy | Difference | 95% CI | Lower / tie / higher |
| --- | --- | --- | --- | --- |
| Interview | Rolling horizon | -$22.84 | -$32.26 to -$13.41 | 206 / 0 / 94 |
| Interview | Q-learning | $22.22 | $5.37 to $39.07 | 156 / 0 / 144 |
| Interview | Fixed min/max | $12.67 | $0.41 to $24.92 | 147 / 1 / 152 |
| External | Rolling horizon | -$53.81 | -$64.57 to -$43.05 | 243 / 0 / 57 |
| External | Q-learning | -$33.69 | -$56.04 to -$11.35 | 241 / 0 / 59 |
| External | Fixed min/max | $43.15 | $8.26 to $78.03 | 98 / 129 / 73 |

Rolling horizon against Q-learning on the External Benchmark: $20.12 lower observed mean, 95% CI $42.95 lower to $2.72 higher. The interval crosses zero, so that advantage is uncertain; it is lower in 68, tied in 136, and higher in 96 of 300 scenarios.

Normal versus disrupted (Interview, mean cost): with no route delay or donor change (75 scenarios), Q-learning has the lowest mean at $500, ahead of rolling horizon at $515. With a route delay or donor change (225 scenarios), rolling horizon is lowest at $569 and Q-learning highest at $634.

Job-day cost sensitivity: re-pricing the same runs, rolling horizon has the lowest mean cost from $10 to $45 per job-day on both datasets. At $5, fixed min/max (Interview) and Q-learning (External) come out ahead, because waiting is then cheap enough to accept.

**Reading the result.** Rolling horizon has the lowest observed mean modeled operating cost on both datasets and against Adaptive + rule the interval excludes zero. It buys that with service: 98.7% and 98.1% on time against Adaptive + rule's 100%, and 1 Interview scenario ending with an overdue job. Whether that trade is right depends on a service target this project does not set.

### Opening plus operations (lifecycle)

The default opening plan sets Prairie Ridge's starting kits (ABC 7, CP-SAT 4); then each policy runs the same 300 Interview scenarios.

| Policy | ABC start | CP-SAT start | CP-SAT minus ABC (95% CI) |
| --- | --- | --- | --- |
| Fixed min/max | $573 | $591 | $17.69 ($12.47 to $22.91) |
| Adaptive + rule | $561 | $578 | $16.78 ($12.17 to $21.38) |
| Rolling horizon | **$537** | $555 | $18.44 ($13.72 to $23.16) |
| Q-learning | $584 | $601 | $16.88 (-$0.91 to $34.67) |

The ABC start is cheaper to operate for every policy, by about $17 per scenario, because it holds 3 more kits locally. Two cautions. These are operations-only costs; the **Opening plus operations** switch in the dashboard adds the one-time opening spend (ABC $17,988, CP-SAT $17,992, network-wide, all parts). And the 5 kits CP-SAT pools at Trinity DC are not added to the operating simulation, whose DC already holds ample stock, so this comparison favors the ABC start. Read it as the policy ranking holding for either starting point, not as ABC beating CP-SAT.

![Lifecycle matrix](docs/screenshots/lifecycle-matrix.png)

### The first benchmark, kept for reference

The first benchmark (`bench-db8f63390ab6`, Q-table `744fe65345ea`) was rerun before this revision and reproduced exactly: fixed $590.96, adaptive + rule $578.04, Q-learning $551.62. Q-learning ranked first then. In that version the demand regime in its state was read from the scenario generator, which tells the policy about a spike the moment it starts. The next revision computed the regime from bookings already observed, and retrained Q-learning averaged $600.91 against the rules' unchanged $590.96 and $578.04, so the change was in Q-learning's information, not in the scenarios. Under the corrected waiting-day cutoff (see above) the current figures are $600.26, $590.71, and $578.04. The saved file is `backend/rrp/data/results/benchmark_v1.json`.

### Loss cases

**Rolling horizon's costliest loss against Adaptive + rule** (Interview seed 50196, click "Replay the costliest loss", or open `/?view=benchmark&dataset=synthetic&seed=50196&a=adaptive_rule&b=rolling_horizon&day=41`): a +9-day route delay on days 25 to 38, triple demand on days 39 to 50, and 3 added donor jobs. Rolling horizon costs $1,019.00 against the rule's $732.75: $60 more waiting, $262 more freight, and $35.75 less holding. It waits on day 0 where the rule orders 4, places its first order on day 4, and picks up 4 waiting job-days. The larger loss is day 41. Its forecast comes from bookings already seen, so it lags the spike, and it orders 10 and expedites 8 kits ($360 of expedite freight). Its freight totals $859 against the rule's $597.

**Q-learning's worst scenario against the rule** (seed 50119; choose Q-learning as the compared policy): a +7-day route delay on days 32 to 45. The first decision difference is day 0 (the rule orders 5; Q-learning waits). The decision before waiting splits is day 12: with 0 kits on the shelf, 10 inbound in 2 days, and 1 kit owed, the rule orders 5 and Q-learning waits. Over the next week that costs 1 job-day. The real damage comes in the delay window, where Q-learning finishes at 50 job-days and $1,239 against the rule's 0 and $544. The state buckets days to next receipt as none, 0 to 1, 2 to 4, and 5 or more, so a 5-day wait and a 12-day wait look the same.

![Seed 50008: the $85 reconciled into freight and holding, and the first decision difference](docs/screenshots/decision-difference.png)

## External data

The External Benchmark mode takes the timing and lumpiness of demand from:

> Car Parts Dataset (with Missing Values), Monash Time Series Forecasting Repository. Rakshitha Godahewa, Christoph Bergmeir, Geoff Webb, Rob Hyndman, Pablo Montero-Manso. Version 2, published 2020-08-21. DOI [10.5281/zenodo.4656022](https://zenodo.org/records/4656022). License [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Originally from the R package expsmooth (Hyndman, 2015).

| | |
| --- | --- |
| Download | `make import-external` fetches the zip from Zenodo into `backend/var/external/` (not committed) and checks md5 `7b104f4549c0b10ad22299304d5fee63`. sha256 `80557703397c7dca6c007bd28930b0e213e529f428afd02e5af87804fdc38ee1`. |
| Source rows | 2,674 monthly series x 51 months = 136,374 series-months, 1998-01 to 2002-03 |
| Validation | unique names, equal length, one start date, non-negative integer units. 165 series have missing months (6,122 values); they are dropped, not zero-filled. |
| Selection | 498 series with no missing months and a training-period mean of at least 1 unit a month |
| Split | chronological. Training months 1 to 33 (1998-01 to 2000-09); held out months 34 to 51 (2000-10 to 2002-03). Each series is divided by its training-period mean only. |
| Use | Each scenario picks a series and two consecutive months; the scaled values multiply the daily job rate at Prairie Ridge. Training seeds draw training months; held-out seeds draw held-out months. |
| From the data | series name, start month, monthly units sold |
| Generated | daily repair jobs (Poisson around the scaled level), booking leads, the network, route delays, donor changes, costs, lead times |

**Caveat.** These are monthly sales of car parts by a US automobile company, not repair demand. Months where a part was out of stock may understate demand, and the data gives no way to recover it. The benchmark uses the series only for the shape of demand over time, not its level. The derived file committed in the repo, `backend/rrp/data/external/carparts_patterns.json`, holds the selected series, scaled factors, and the provenance record above, as allowed by CC BY 4.0 with attribution.

## Reproduce

```bash
make import-external  # download and validate the public dataset (network needed once)
make train            # retrain Q-learning, about 2 minutes -> q_policy.json
make opening          # ABC vs CP-SAT over 4 budgets x 4 lead times, about 8 minutes -> opening_grid.json
make benchmark        # 4 policies x 2 datasets x 300 seeds + lifecycle, about 40 s -> benchmark.json
make results          # all four in order
```

Training, tuning, and evaluation are seeded. On the pinned package versions, `train` and `benchmark` reproduce the committed numbers exactly; this was checked for this revision. CP-SAT runs with 8 workers and a time limit, so a grid point that stops at the limit can return a slightly different plan on another machine; the status column says when that happened. `benchmark` reloads results into SQLite; restart `make dev` to pick them up.

## Tests

```bash
make test        # 80 backend tests: KPI contract (waiting formula, no jobs due, due-today overdue, unresolved at cutoff),
                 # fixture table and break-even, donor toggle, zero donor capacity, no-threshold case, pooled on-time rate,
                 # tie counting and pair orientation, cost reconciliation, seed 50008, conservation, CP-SAT, policies
make typecheck   # frontend TypeScript check
make build       # frontend production build
make e2e         # 34 Playwright tests: Lab first screen and fixture numbers, donor toggle, exact tie, no-delay tie,
                 # scrub versus fixed comparison, milestones, Lab share link, legacy benchmark link, seed 50008
                 # reconciliation, scorecard and baseline switch, cost breakdown sums, example replays, WebGL fallback
```

Before the first `make e2e`, install the browser once: `cd frontend && npx playwright install chromium`. The e2e tests start both servers if they are not running.

## Limitations

- **Synthetic network.** Facilities, populations, costs, lead times, and disruptions are invented. The numbers say nothing about any real network.
- **Parts-ready is not repair-ready.** Technician capacity, bays, mis-picks, damaged parts, and diagnosis changes are outside the parts-ready metric. A job with a reserved kit can still wait for a technician.
- **Opening stock** assumes Poisson demand at known rates, fixed booking-lead shares, and no replenishment inside 28 days.
- **Operating benchmark** covers one kit at one center over 60 days. The lifecycle experiment carries over only that kit's starting stock at Prairie Ridge.
- **Q-learning** has a coarse tabular state and was trained on the same generator it is tested on, with different seeds. It shows where a learned policy helps and where it fails; it is not evidence that RL beats a well-tuned rule on a real network.
- **External data** shapes demand only; it is sales history with possible stock-out censoring.
- **Job-day cost** drives every ranking. The views report break-even values and a sensitivity table so readers can apply their own.

## Troubleshooting

- **Port already in use.** `lsof -i :8000` or `lsof -i :5173` finds the process. Or run `make dev API_PORT=8001 UI_PORT=5174`; the dashboard proxy follows `API_PORT`.
- **`uv sync` picks the wrong Python or OR-Tools fails to install.** Run `uv python install 3.12`, then `make setup`.
- **`npm ci` fails.** Check `node --version` (22 or newer). Delete `frontend/node_modules` and rerun `make setup`.
- **"Cannot reach the planning API".** The API is not running or is on another port: `curl -s http://127.0.0.1:8000/api/health`.
- **"No saved benchmark" or "No opening grid".** Results are missing from `backend/rrp/data/results/`. Run `make opening` and `make benchmark`, then restart `make dev`.
- **`make import-external` fails with a checksum mismatch.** The download was cut short or the record changed. Run `cd backend && uv run python -m rrp.cli import-external --force-download`.
- **Blank or slow 3D view.** Without WebGL the app switches to a 2D map with the same data. Add `?webgl=off` to the URL to force it. The Reduced motion checkbox steps replays a day at a time.
- **Stale results after editing fixtures.** Run `make clean-db`, then `make dev`.

## Keyboard

Every action has one visible control. Replays also take Space (play or pause), Left and Right (step one day), and Esc (clear the selected bay in the Lab).

## License and notices

Code in this repository is for portfolio review. Third-party packages keep their own licenses: OR-Tools (Apache 2.0), FastAPI, Pydantic, React, three.js, React Three Fiber and Drei (MIT), and Public Sans (SIL Open Font License 1.1). The Car Parts dataset is used under CC BY 4.0 with the attribution above.
