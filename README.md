# Repair Readiness Planner

A service center can have six door actuators on the shelf and still start only one repair. Each repair also needs an $18 mounting kit, and there is one kit. This project plans service parts by the number of repairs they make possible, not by the units on hand.

It answers four planning questions for a new service center:

1. Which parts to stock locally, and which to pool at the regional DC.
2. When to reorder, and how much.
3. When a shipment is late: wait, transfer from a nearby center, or expedite.
4. Which of two operating policies is better, and on which day their decisions split.

This is an independent portfolio project. It is not affiliated with Tesla and makes no claims about Tesla's systems, data, or policies. Facilities, parts, costs, jobs, and disruptions are synthetic. One benchmark mode borrows the month-to-month shape of demand from a public dataset, described under [External data](#external-data).

![Leadership KPI dashboard: part availability and repair SLA gauges against a 95% target, repair status donut, readiness over the run, SLA and cost by option, kit stock by site, days late by repair, and the network service level across 300 scenarios](docs/screenshots/leadership.png)

The dashboard has four connected views on one shared scenario: **Leadership**, **Planner**, **Digital Twin**, and **Forecast & Impact**.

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

## Deploy on Render

The repository includes a `Dockerfile` and a Render Blueprint (`render.yaml`). The image builds the dashboard, installs the pinned backend, and runs one web service: FastAPI serves the API under `/api` and the dashboard on every other path, so no proxy or CORS setup is needed. On startup the service loads the fixtures and saved results into SQLite inside the container; nothing persists between deploys, and nothing needs to.

1. In the Render dashboard choose **New > Blueprint** and connect GitHub. Because the repository is private, grant Render access to `repair-readiness-planner`.
2. Pick the repository and the `main` branch. Render reads `render.yaml` and proposes one free web service, `repair-readiness-planner`, with the health check `/api/health`.
3. Click **Apply**. The first build takes a few minutes (npm, OR-Tools). The dashboard is then at `https://repair-readiness-planner.onrender.com` or the URL Render shows; if the name is taken, Render adds a suffix.

Every push to `main` redeploys. CI builds the same image and checks the API and the dashboard inside it before you rely on a deploy. Free services sleep after 15 minutes without traffic, so the first visit after a pause takes about a minute; open the URL before a demo. The deployed app is reachable by anyone with the link; the code stays private.

## Other ways to run it

All of these need access to this private repository.

**Prebuilt image, no build.** CI publishes every tested commit on `main` to GitHub Container Registry. The package is private like the repo, so log in once with a GitHub token that has `read:packages` (`gh auth token` works if your gh login has that scope):

```bash
echo "$(gh auth token)" | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin
docker run -p 8000:8000 ghcr.io/shruthivenky-0207/repair-readiness-planner:latest
```

Then open http://localhost:8000. Tags: `latest` and the short commit id.

**GitHub Codespaces, nothing to install.** On the repository page choose **Code > Codespaces > Create codespace on main**. The container installs uv, Python 3.12, Node 22, and the pinned packages, then starts both servers; the dashboard opens on port 5173 when it is ready (about 3 to 5 minutes the first time). If it does not open, use the **Ports** tab, or run `bash .devcontainer/start.sh`. Server log: `/tmp/rrp-dev.log`.

**Docker from source.** `docker build -t rrp . && docker run -p 8000:8000 rrp`, then open http://localhost:8000.

## 90-second walkthrough

One path through all four views. Every view reads the same completed run, so the run id in the header stays the same as you switch tabs.

1. **Leadership (0:00).** Open http://localhost:5173 and pick day 1. The alert reads **One missing part is holding up five repairs.**, and the recommendation is **Transfer 3 mounting kits from Cedar Hollow**. The KPI row shows part availability 80% and the repair SLA 67% (4 of 6 repairs have parts by their need date), both against a 95% target and up from the baseline; 4 of 6 repairs with all parts; 2.0 days late on average; and a $225 plan cost. The charts show why: the SLA by option (Wait 17%, Transfer 67%, Expedite 100%), cost by option ($450, $225, $240), and mounting kits at 60% availability while actuators are at 100%. Click **Select transfer as the plan**.
2. **Days late by repair (0:15).** Each repair has a bar for the plan and one for the baseline. Click **PRR-J5** for the reason it still waits until day 7 and a link to its bay in the twin. Below, the network section shows the repair SLA and mean cost of four replenishment policies across 300 simulated scenarios.
3. **Digital Twin, donor shelf (0:30).** Open **Digital Twin** and click **Go to donor stock**. The camera moves inside Cedar Hollow to the mounting kit bin. The inspection panel lists 6 kits: 2 committed to CDH-J1 and CDH-J2, 1 protected, 3 transferable.
4. **Add a donor repair (0:45).** In the walkthrough panel, click step 4, **Add a donor repair** (or tick **Donor repair at Cedar Hollow** in the controls). The header shows **Calculating** with the pending change until the new run lands. Then committed kits go from 2 to 3 and transferable kits fall from **3 to 2**. The plan stays Transfer, now 2 kits, and the header notes that Expedite now ranks first.
5. **Forecast & Impact (1:00).** Open **Forecast & Impact**. Three timelines share one day cursor: supply to Prairie Ridge, kits on hand, and jobs with all parts. The trace on the right reads: donor repair added, kits committed 2 to 3, kits free to transfer 3 to 2, transfer shipment 3 kits to 2 kits arriving day 1, jobs with all parts on day 1 4 to 3, waiting job-days 12 to 18. **Replay this change in the Digital Twin** goes back to the donor shelf.
6. **Planner (1:15).** Open **Planner**. The queue now reads **Move 2 mounting kits from Cedar Hollow**, and the stock-to-action flow splits Cedar Hollow's shelf into 3 committed, 1 protected, and 2 transferable. **Reset** in the header returns to the opening scenario.

## The four views

| View | Question it answers | What is on it |
| --- | --- | --- |
| Leadership | Are parts available and are we meeting the repair SLA? | Alert and recommended action; KPI cards for part availability, repair SLA, repairs with all parts, average days late, and plan cost, each against the baseline; repair status donut; readiness over the run; SLA and cost by option; kit stock by site; days late by repair; part availability by part; network SLA and cost by policy |
| Planner | Which action, how many, from where, by when, for which jobs? | Ranked action queue with alternatives, donor commitments, inventory position and feasibility; repair deadline timeline (proposed or baseline); stock-to-action flow |
| Digital Twin | Where are the parts and the trucks, and what changes when an input changes? | Real-time 3D network and facility interiors (receiving dock, racks, staging, service bays), walkthrough, docked scenario controls, inspection panel, shared playhead, camera shortcuts, 2D fallback |
| Forecast & Impact | How does the change play out over the run? | Baseline and current run on one axis: supply events, kits on hand, jobs with all parts; first downstream change traced step by step; side summary; evidence (opening stock, policy benchmark, replenishment) |

Leadership is the screenshot at the top of this page.

![Planner: ranked actions, the selected action's detail, the repair deadline timeline, and the stock-to-action flow](docs/screenshots/planner.png)

![Digital Twin inside Cedar Hollow after a donor repair was added: the mounting kit bin, the walkthrough, and the controls](docs/screenshots/digital-twin.png)

![Forecast & Impact: three synchronized timelines, the summary, and the change trace after the donor repair](docs/screenshots/forecast.png)

The twin's [network view](docs/screenshots/digital-twin-network.png) shows the delayed route from Trinity DC with cones and the proposed transfer route lit. Leadership is also checked [390 px wide](docs/screenshots/leadership-narrow.png).

### One scenario across the views

- **The header** on every view shows the scenario, its run id, the plan, the selected day, and the baseline. While a run is calculating it says what changed and that the results on screen are from the previous run. Requests are latest-wins, so a slow response never replaces a newer one.
- **The baseline** starts as the opening scenario with Wait. **Pin as baseline** makes the current scenario and plan the comparison; **Reset baseline** goes back.
- **Inputs** (shipment delay, donor repair, walk-in demand, cost of a waiting job-day, transfer and expedite lead times) are edited in the twin's control panel. Sliders commit when released, so a drag sends one request.
- **Selection carries over.** A job chosen in the Planner or the readiness strip opens its bay in the twin and is marked on the Forecast readiness timeline.
- **State persists** across tab switches and reloads (session storage plus the address bar).

Share link parameters: `view` (leadership, planner, twin, forecast), `delay`, `donor`, `walkins`, `cost`, `tlead`, `elead`, `option`, `day`, `job`, `base`. On Forecast, `sec` opens an evidence section (opening, benchmark, replenishment), and the benchmark keeps `dataset`, `seed`, `a`, `b`, and `bday`. Older links still work: `view=lab` opens the twin, and `view=benchmark`, `view=opening`, and `view=replenishment` open the matching Forecast section.

### Measures on the four views

| Measure | Definition |
| --- | --- |
| Part availability | On the selected day, units of each part on the Prairie Ridge shelf (free plus reserved) against units the repairs not yet completed need, capped at the need and summed over parts. |
| Repair SLA met | Share of booked Prairie Ridge repairs whose parts are all reserved on or before their need date. The 95% target is a setting of this demo, shown as a dashed line or a tick on the gauge. |
| Average days late | Waiting job-days divided by the number of booked repairs. |
| Network repair SLA | The benchmark's pooled on-time parts-ready rate for each policy over 300 held-out 60-day scenarios. |
| Jobs with all parts by day X | Prairie Ridge jobs whose kit is fully reserved on or before the selected day X, shown as "4 of 6". |
| Jobs sooner than the baseline | Jobs whose parts-ready day is earlier in this run than in the baseline run. A job unresolved in the baseline counts as later than any ready day. |
| Extra freight | Added freight of the plan minus added freight of the baseline plan, both measured over Wait. |
| Day every job has its parts | The first day all Prairie Ridge jobs are parts-ready; "still waiting at end of run" when that never happens by day 9. |
| Waiting job-days | Per job, max(0, parts-ready day minus need date), summed; see the full definition under [KPI definitions](#kpi-definitions). |
| Modeled decision cost | Added freight plus the cost of one waiting job-day times waiting job-days at Prairie Ridge and Cedar Hollow. |
| Transferable donor kits | Unreserved donor kits minus kits committed to donor jobs in the window minus the protected reserve. |
| First downstream change | The same plan run under the baseline inputs and under the current inputs; each step names the first quantity that differs, in order. |

The interview run is deterministic, so the four views show no ranges. Intervals appear only where many scenarios stand behind them: the opening-stock evaluation and the policy benchmark, under Evidence on Forecast & Impact.

![Policy Benchmark scorecard against the Adaptive + rule baseline](docs/screenshots/policy-benchmark.png)

## Architecture

```mermaid
flowchart LR
  subgraph UI["React + TypeScript (Vite)"]
    State["Shared scenario: inputs, run, day,\nbaseline, selected job"]
    Lead["Leadership"]
    Planr["Planner"]
    Twin["Digital Twin: 3D network and facility\n(React Three Fiber), 2D SVG fallback"]
    Fc["Forecast & Impact\nevidence: opening stock, replenishment,\npolicy benchmark"]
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
  State --> Lead & Planr & Twin & Fc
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
| `frontend/src` | Four views, shared scenario state (`state/scenario.tsx`), twin scene, timeline, typed API client |

## Methods

### KPI definitions

Every number on screen names its scope (one job, the decision group, one replay day, one 60-day scenario, or the held-out set), its unit, its baseline when it is a difference, and which direction is better. Leadership keeps formulas and methods behind a details panel. The code is `rrp.simulation.engine.job_metrics`, `rrp.simulation.scenario`, and `rrp.learning.benchmark`.

| Measure | Definition |
| --- | --- |
| Parts-ready | The first day every required part is reserved for one job. Each job counts once. A parts-ready job can still wait for a technician. |
| Need date | Request day + 1. |
| Jobs parts-ready by day X | Jobs in a named group (Prairie Ridge jobs open on day 0) with parts-ready day on or before X, shown as "4 of 6". X is the earliest day a feasible recovery shipment can arrive. |
| On-time parts-ready rate | Jobs due in the window that are parts-ready on or before their need date, divided by all jobs due. Unresolved jobs stay in the denominator. No jobs due shows **No jobs due**. The scorecard pools jobs across scenarios. |
| Overdue at close of day X | Jobs due on or before X whose kit is incomplete at that day's closing snapshot. A job due today can be overdue at close with zero waiting days so far. |
| Waiting job-days | Per job, max(0, parts-ready day - need date). A job still missing parts at the cutoff counts through the close of the last simulated day (day 9 in the interview run, day 59 in the benchmark) and is also reported as overdue. Five jobs due day 1 and ready day 7 are 30. |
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
make test        # 82 backend tests: KPI contract (waiting formula, no jobs due, due-today overdue, unresolved at cutoff),
                 # fixture table and break-even, donor toggle, lead-time inputs, zero donor capacity, pooled on-time rate,
                 # tie counting and pair orientation, cost reconciliation, seed 50008, conservation, CP-SAT, policies
make typecheck   # frontend TypeScript check
make build       # frontend production build
make e2e         # 22 Playwright tests: Leadership KPIs and charts, the full four-view path (transfer 3 to 2 kits, one run id everywhere),
                 # Planner job to twin bay to Forecast marker, rapid edits, tab switches and reload, pinned baseline,
                 # keyboard, reduced motion, WebGL fallback, 390 px layout, older links, opening stock,
                 # replenishment, benchmark scorecard, seed 50008 reconciliation, example replays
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

Every action has one visible control, and every object in the twin's 2D view is a button. In the twin, Space plays or pauses and Left and Right step one day. The Forecast timelines take Left and Right on the focused chart to move the shared day. Readiness tiles open with Enter.

## License and notices

Code in this repository is for portfolio review. Third-party packages keep their own licenses: OR-Tools (Apache 2.0), FastAPI, Pydantic, React, three.js, React Three Fiber and Drei (MIT), and Public Sans (SIL Open Font License 1.1). The Car Parts dataset is used under CC BY 4.0 with the attribution above.
