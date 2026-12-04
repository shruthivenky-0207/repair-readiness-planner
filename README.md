# Repair Readiness Planner

A service center can have six door actuators on the shelf and still start only one repair. Each repair also needs an $18 mounting kit, and there is one kit. This project plans service parts by the number of repairs they make possible, not by the units on hand.

It is an independent portfolio project. It is not affiliated with Tesla. Every location, part, cost, demand figure, and result in it is synthetic.

![Network and Disruption Lab after adding a donor repair](docs/screenshots/disruption-lab.png)

## The decision it helps make

A new service center, Prairie Ridge, is opening in North Texas. The planner has to decide which parts to stock locally, when to replenish, and what to do when a regional DC shipment slips. The main screen answers the last question for a specific case. The normal mounting kit shipment is five days late, so the planner can wait, transfer kits from the nearby Cedar Hollow center, or expedite from the Trinity regional DC. The app shows how many jobs each option makes parts-ready, what it costs, and how much stock the donor can safely give up.

A repair is **parts-ready** when every part in its kit is reserved for it. The simulator reserves the whole kit in one operation, so a job either holds all of its parts or none, and two jobs can never claim the same unit. Parts readiness is tracked separately from repair completion.

## Requirements

| Tool | Version | Notes |
| --- | --- | --- |
| uv | tested with 0.13.7 | Installs Python 3.12 and the pinned backend packages from `backend/uv.lock`. A different system Python is fine. Very old uv releases may not read the lockfile. |
| Python | 3.12 | Fetched by uv. The pinned OR-Tools 9.12 has no wheels for Python 3.14 or newer. |
| Node.js | 22 or newer (tested with 26.9) | npm 10 or newer. Packages are pinned in `frontend/package-lock.json`. |
| make, git, curl | any recent | Used by the commands below. |

No API keys, paid services, or network calls are needed at run time.

## Run it

```bash
git clone https://github.com/shruthivenky-0207/repair-readiness-planner.git
cd repair-readiness-planner
make setup
make dev
```

`make setup` runs `uv sync --frozen` in `backend/` and `npm ci` in `frontend/`. `make dev` loads the fixtures and the saved benchmark into SQLite at `backend/var/rrp.sqlite`, then starts both servers. Press Ctrl+C to stop both.

| What | URL |
| --- | --- |
| Dashboard | http://localhost:5173 |
| API health | http://127.0.0.1:8000/api/health |
| API docs | http://127.0.0.1:8000/docs |

Quick check from another terminal. Both commands should print `"status":"ok"` and `"benchmark_available":true`. The second goes through the dashboard's proxy, so it confirms the two services can reach each other.

```bash
curl -s http://127.0.0.1:8000/api/health
curl -s http://localhost:5173/api/health
```

The saved Q-learning policy and benchmark results are committed in `backend/rrp/data/results/`, so the dashboard opens with real results without retraining.

## 90-second walkthrough

1. Open http://localhost:5173. The Network and Disruption Lab is the first tab. Click **Load interview scenario** (or press L).
2. Read the kit strip at the top right. Prairie Ridge has 6 actuators and 1 kit, so **1 of 6 jobs** is parts-ready. The orange dashed lane in the scene is shipment SH-1001: 5 kits, moved from day 2 to **day 7**.
3. Look at the Recovery options table. **Transfer** sends 3 kits from Cedar Hollow for **$45**. **Expedite** sends 5 kits from Trinity DC for **$240**. Both arrive on day 1, so 3 and 5 jobs become parts-ready earlier. Job-days waiting drop from 30 to 12 (transfer) or 0 (expedite). The text under the table says expediting costs **$195 more** and that it pays off only above $16.25 per job-day. At the default $15 per job-day, **Transfer** is recommended.
4. Click **Transfer** (or press 2), then **Play** (Space). Watch the green lane carry 3 kits on day 0 and the strip go to 4 of 6 on day 1. Press 3 to replay Expedite: 6 of 6 on day 1.
5. Click **Add donor repair** (or press D). Cedar Hollow now has a third scheduled repair on day 4. The readout beside the button changes to **3 struck through, 2 kits**. The donor panel shows the arithmetic: 6 unreserved, minus 3 committed, minus 1 protected reserve, equals 2. Transfer now unblocks 2 jobs, expedite buys 18 more avoided job-days for the same $195, the break-even falls to $10.83, and the recommendation switches to **Expedite**.
6. In **Explain this decision**, click "Why this transfer quantity?" for the same calculation in sentences, sourced from the run id shown at the top of the panel.

## Architecture

```mermaid
flowchart LR
  subgraph UI["React + TypeScript (Vite)"]
    Lab["Disruption Lab"]
    Open["Opening Stock"]
    Rep["Replenishment"]
    Bench["Policy Benchmark"]
    Scene["Shared 3D scene\n(React Three Fiber, 2D SVG fallback)"]
  end
  subgraph API["FastAPI routes: validation and serialization"]
    R1["/api/scenarios/interview/run"]
    R2["/api/opening-stock"]
    R3["/api/replenishment"]
    R4["/api/benchmarks/*"]
    R5["/api/explain"]
  end
  subgraph Core["Python backend"]
    Dom["domain: locations, routes, parts,\nrepair types, jobs, shipments"]
    Plan["planning: demand, CP-SAT opening stock,\nmin/max, pooling, shared feasibility"]
    Sim["simulation: daily event loop,\nscenario options, replays"]
    Learn["learning: Q-learning, benchmark"]
  end
  DB[("SQLite: scenarios,\nrun history, benchmarks")]
  Files[("fixtures/*.json\nresults/*.json")]
  Lab & Open & Rep & Bench --> Scene
  UI -- "typed JSON over /api (Vite proxy)" --> API
  API --> Plan & Sim & Learn
  Plan & Sim & Learn --> Dom
  API --> DB
  Files --> DB
```

The backend is the only place that does inventory arithmetic, scoring, ranking, or policy evaluation. The frontend sends inputs and renders the returned numbers. Every response carries a run id and input hash, and the views show which run produced what you are looking at. Requests are latest-wins, so a slow earlier response cannot replace the scenario currently selected.

| Path | Contents |
| --- | --- |
| `backend/rrp/domain` | Pydantic models for the network, parts, compatibility, repair templates, and jobs |
| `backend/rrp/data` | Fixtures, SQLite store, saved results |
| `backend/rrp/planning` | Demand estimate, CP-SAT opening stock, min/max, pooling, shared action feasibility |
| `backend/rrp/simulation` | Daily event loop, interview scenario, replenishment runs |
| `backend/rrp/learning` | Benchmark environment, policies, Q-learning, evaluation |
| `backend/rrp/api` | FastAPI routes and request schemas |
| `frontend/src` | Views, shared scene, typed API client |

## How the models work

### Opening stock (CP-SAT)

Decision: an integer number of packs of each of 15 parts for Prairie Ridge's first 28 days.

Objective, solved in two passes:

1. Maximize expected weighted repair coverage. This is the mean, over 24 sampled demand scenarios, of the sum over repair types of weight times jobs that receive a complete kit.
2. At that coverage, minimize spend.

Constraints for every demand sample: covered jobs cannot exceed sampled demand; every covered job takes one compatible part per kit line; and for each part, units used across all repair types together cannot exceed units stocked. That last constraint allocates shared parts such as M8 fasteners across competing repairs. Constraints on the plan: units equal pack size times packs; units cannot exceed the DC's opening supply; total cost is within budget; total storage is within the center's capacity.

Demand per repair type and vehicle group is Poisson. Its rate is the comparable centers' repair rate (repairs per vehicle-day, by model and age band) times Prairie Ridge's synthetic vehicle population. Plans are fit on 24 samples (seed 7) and scored on 200 separate samples (seed 10007). The baseline stocks each part on its own, toward its mean usage plus one standard deviation, adding one pack per part per round in criticality order under the same budget, storage, and supply limits. It never checks whether kits are complete.

At the default $11,000 budget:

| | CP-SAT | Part-by-part |
| --- | --- | --- |
| Actual spend | $10,954 | $10,993 |
| Weighted repair coverage (held-out) | 94.1% | 67.1% |
| Coverage in the worst 10% of samples | 88.2% | 57.8% |
| Jobs with complete kits, mean of 69.1 | 65.0 | 50.2 |
| Stock that cannot form a kit | $88 | $333 |

The solver proves both passes optimal in about 0.05 seconds. It stocks zero high-voltage contactors. That agrees with the pooling table, which sends this slow, $520 part to the DC: about 0.12 uses a week cost $7.78 a week to ship on demand, against $10.12 a week to hold locally.

### Demand versus orders

The Opening Stock view also shows a comparable center's brake hardware history. Requests average 9.75 a week, but consumption shows 9.12 because 5 requests went unmet. Weekly batched orders have a coefficient of variation of 0.58, against 0.32 for requests. Demand estimates use requests (consumption plus unmet), not orders.

### Min/max replenishment

Inventory position counts each unit and each job once:

```
position = unreserved on hand + inbound in transit - backorders
```

Backorders are units needed by due jobs that do not hold a kit yet. Reserved units are left out of on-hand, and their jobs are left out of backorders.

```
min = ceil(mu x L + z x sigma x sqrt(L))
max = min + max(pack size, ceil(mu x 7))
```

z is 1.65, 1.28, or 0.84 for high, medium, or low criticality. When position is at or below min, the policy orders max minus position, rounds up to whole packs, caps at what the DC can ship, and sends it on the standard route. ETA is today plus lead time plus any known route delay. **Fixed** uses the planning estimate and quoted lead time. **Adaptive** re-estimates mu and sigma from the last 14 days of requests and uses the longer of the quoted and recently realized lead times. Scheduled jobs whose kits will not be covered before the next feasible receipt are listed as at risk.

### Daily simulator event order

Each simulated day runs these steps in order:

1. **Receipts.** Shipments due today arrive. A route disruption that starts today first pushes the ETA of shipments in transit on that route.
2. **Completions.** Parts-ready jobs whose service time has passed consume their reserved parts.
3. **Requests.** Jobs booked today become visible as scheduled, and jobs whose requested day has come join the open backlog.
4. **Reservations.** Open jobs, oldest first, try to reserve their whole kit in one operation.
5. **Backlog measurement.** Each open job past its requested day without a full kit adds one job-day.
6. **Planning.** Each policy sees the same snapshot and the same feasible actions.
7. **Dispatches.** Approved shipments leave the source today, freight is charged once, and the ETA is fixed.

Every unit is always in exactly one state: unreserved, reserved, in transit, or consumed. Tests check that this total never changes. A donor's transferable quantity is its unreserved stock, minus kits committed to its own scheduled repairs in the next 14 days, minus its protected reserve. Donor inbound shipments are not counted because they can slip too. Recovery shipments are sized to the jobs that would otherwise wait for the next receipt **and** already have their other kit parts. A kit sent to a job with no actuator unblocks nothing.

The walkthrough ranks options by **freight + $15 x (job-days at the new center + donor shortage job-days)**, lowest first, with ties going to lower freight. A higher-freight option wins only when the waiting it removes, valued at the job-day cost, is worth more than its extra freight.

### Q-learning experiment

Scope: one constrained part, the mounting kit at Prairie Ridge, with Cedar Hollow as donor and Trinity DC as source, over 60-day episodes. Actuators are held ample so the experiment isolates the kit decision. Scenarios are seeded and mix route delays (+4 to +9 days for 6 to 14 days), demand spikes (x2 to x3 for 7 to 14 days), and donor schedule changes.

| | |
| --- | --- |
| State | position minus adaptive min (5 buckets), kits needed before the next receipt (3), overdue jobs (3), days to next receipt (4), demand regime (2), donor transferable kits (3) |
| Actions | wait, replenish, transfer, expedite, replenish + transfer, replenish + expedite. Infeasible actions are masked. |
| Reward | negative of: network freight (including the donor's own reorders after a transfer) + $15 per job-day at Prairie Ridge + $0.25 per kit held per day + $15 per donor shortage job-day |
| Training | tabular Q-learning, alpha 0.1, gamma 0.95, epsilon 1.0 to 0.05, 15,000 episodes on training seeds 1000 to 1399, RNG seed 42, about 100 seconds |
| Evaluation | policy frozen, 300 held-out seeds 50000 to 50299, all policies on identical streams |

All three policies get the same observation and the same action menu each day, with the same quantity rules. Replenish orders up to the adaptive max. Transfer sends the smaller of kits needed and donor capacity. Expedite sends kits needed. How each one chooses:

- **Fixed min/max** replenishes from its fixed min and max and never recovers.
- **Adaptive min/max with recovery rule** replenishes at its adaptive min. When kits are needed before a receipt two or more days away, it transfers if the donor covers at least half of the need, and otherwise expedites.
- **Q-learning** takes the feasible action with the highest learned value.

## Benchmark results

300 held-out scenarios. Means, with a 95% interval for the mean on total cost:

| | Fixed min/max | Adaptive + rule | Q-learning |
| --- | --- | --- | --- |
| Total cost | $591 (plus or minus 21) | $578 (plus or minus 15) | **$552** (plus or minus 22) |
| Job-days waiting | 5.15 | **0.00** | 4.28 |
| On-time parts-ready | 95.1% | **100%** | 95.3% |
| Network freight | $440 | $462 | **$402** |
| Avg kit inventory value | **$88** | $139 | $102 |
| Donor shortage job-days | 0.02 | 0.02 | 0.02 |

Paired on the same scenarios, Q-learning costs $26 less than adaptive + rule (95% interval $12 to $41 less) and is cheaper in 69% of scenarios. It costs $39 less than fixed min/max and is cheaper in 71%. Adaptive + rule costs $13 less than fixed (interval $1 to $25 less) but is cheaper in only 51% of scenarios.

By disruption condition (mean total cost; a scenario can have several conditions):

| Condition | Scenarios | Fixed | Adaptive + rule | Q-learning |
| --- | --- | --- | --- | --- |
| Demand spike | 151 | $640 | $619 | **$595** |
| Donor change | 129 | $611 | $592 | **$572** |
| Route delay | 163 | $647 | **$610** | $631 |
| No disruption | 31 | $478 | $482 | **$397** |

**Takeaway.** Q-learning wins on average by spending less on freight and accepting some waiting. The rule never lets a job wait, but it pays for that in freight and inventory. Under route delays, the rule is better.

**Observed failure case.** Seed 50120 combines a +9-day route delay on days 25 to 38, double demand on days 20 to 28, and four added donor jobs. Q-learning ordered 10 kits on day 23, and the delay that began on day 25 pushed that receipt to day 35. It waited while overdue jobs rose to 7, transferred one kit on day 29, did not reorder until day 36, and finished with 66 job-days and a cost of $1,553. Adaptive + rule reacted to the longer quoted lead time on day 25 by ordering 19 kits, expedited 1 and 2 kits on days 30 and 33, kept job-days at 0, and cost $849 (with $692 of freight against Q-learning's $493). The state lumps "receipt in 5 days" with "receipt in 10 days", which is one reason the policy cannot tell a short wait from a long one. Open the Policy Benchmark tab to replay this seed. It is selected by default.

![Policy Benchmark with the failure case replay](docs/screenshots/policy-benchmark.png)

### Reproduce the benchmark

```bash
cd backend
uv run python -m rrp.cli train       # retrains and overwrites rrp/data/results/q_policy.json (about 100 s)
uv run python -m rrp.cli benchmark   # re-evaluates on 300 held-out seeds and overwrites benchmark.json (about 6 s)
```

`make train` and `make benchmark` do the same from the repository root. Training is seeded, so the same commands on the same package versions reproduce the committed numbers. `benchmark` also reloads the results into SQLite, and a running API serves them on the next request. Add `--scenarios N` to `benchmark` for a different sample size, or `--episodes N` to `train` for a different training budget.

## Limitations

- **Synthetic data.** Repair rates, populations, costs, lead times, and disruptions are invented so the mechanics can be shown. The numbers say nothing about any real network.
- **Modeled readiness.** Parts-ready means the kit is reserved in the model. It ignores technician capacity, bays, mis-picks, damaged parts, and parts found missing only during the repair. Each job needs one fixed kit with no substitutions beyond the listed compatible parts.
- **Opening stock** assumes Poisson demand with known rates and no replenishment inside the 28-day opening window.
- **Q-learning scope.** The experiment covers one kit, with ample actuators, three locations, and 60-day episodes. The tabular state is coarse, and the policy was tuned on the same scenario generator it is tested on, though with different seeds. The result shows the setup works and where it fails. It does not show that RL would beat a well-tuned rule on a real network. The interval on the average win is about plus or minus $14.
- **Job-day cost.** The $15 job-day cost drives every ranking. The walkthrough reports the break-even value so the reader can apply their own.

## Tests

```bash
make test        # backend: 50 pytest tests (walkthrough numbers, three-to-two donor change, shared-part
                 # contention, duplicate reservations, conservation, delays, CP-SAT and min/max hand cases, RL)
make typecheck   # frontend TypeScript check
make build       # frontend production build
make e2e         # 11 Playwright tests, including the full interview walkthrough (see below)
```

Before the first `make e2e`, install the test browser once with `cd frontend && npx playwright install chromium`. The e2e tests start the API and dashboard if they are not already running.

## Troubleshooting

- **Port already in use.** Run `lsof -i :8000` or `lsof -i :5173` to find the process. Or pick other ports: `make dev API_PORT=8001 UI_PORT=5174`. The dashboard proxy follows `API_PORT`.
- **`uv sync` picks the wrong Python, or OR-Tools fails to install.** The backend needs Python 3.12. Run `uv python install 3.12`, then `make setup` again. Python 3.14 or newer is not supported by the pinned OR-Tools.
- **`npm ci` fails.** Check `node --version` (22 or newer). Delete `frontend/node_modules` and rerun `make setup`.
- **The dashboard says it cannot reach the planning API.** The API is not running or is on another port. Check `curl -s http://127.0.0.1:8000/api/health`.
- **Blank or slow 3D view.** If the browser has no WebGL, the app switches to a 2D map with the same data and shows a "WebGL unavailable" badge. To force that view, add `?webgl=off` to the URL. The Reduced motion checkbox in the top bar steps replays one day at a time and snaps the camera.
- **Stale results after editing fixtures.** Run `make clean-db` and then `make dev`.

## Keyboard

| Key | Action in the Disruption Lab |
| --- | --- |
| L | Load interview scenario |
| 1, 2, 3 | Replay wait, transfer, expedite |
| D | Add or remove the donor repair |
| Space | Play or pause |
| Left, Right | Step one day |
| R | Reset camera |

## License and notices

Code in this repository is for portfolio review. Third-party packages keep their own licenses: OR-Tools (Apache 2.0), FastAPI, Pydantic, React, three.js, React Three Fiber and Drei (MIT), and Public Sans (SIL Open Font License 1.1).
