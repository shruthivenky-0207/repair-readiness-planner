"""Opening inventory with CP-SAT.

Decision: integer packs of each part for the new center.

Objective (lexicographic, two solves):
  1. maximize expected weighted repair coverage = mean over fit demand samples of
     sum_r weight_r * (jobs of repair type r that receive a complete kit)
  2. at that coverage, minimize spend.

Constraints, per demand sample k:
  - covered jobs x[k,r,g] <= sampled demand D[k,r,g]
  - every covered job takes one compatible part per kit slot; slots with several
    compatible parts split the job across alternatives (y variables)
  - for every part, units used by all repair types together <= units stocked
    (shared parts such as fasteners are allocated across competing repair types)
and on the plan itself:
  - units = pack size x packs (pack rounding)
  - units <= opening supply available at the regional DC
  - sum unit cost x units <= budget
  - sum storage per unit x units <= center storage capacity

Plans are fit on one set of demand samples and scored on a separate set.
"""

from __future__ import annotations

import math
import time
from collections import defaultdict

from ortools.sat.python import cp_model

from rrp.data.fixtures import load_json_fixture, load_network
from rrp.domain.models import Network
from rrp.planning.demand import DemandEstimate, estimate_repair_demand, part_daily_demand, sample_demand

W_SCALE = 10  # repair weights are given to one decimal place
STATUS = {cp_model.OPTIMAL: "OPTIMAL", cp_model.FEASIBLE: "FEASIBLE", cp_model.INFEASIBLE: "INFEASIBLE",
          cp_model.MODEL_INVALID: "MODEL_INVALID", cp_model.UNKNOWN: "UNKNOWN"}


def _add_coverage(model: cp_model.CpModel, net: Network, units: dict, samples: list[dict]) -> list:
    """Add per-sample kit allocation constraints. Returns weighted coverage terms."""
    terms = []
    for k, sample in enumerate(samples):
        usage = defaultdict(list)
        for (rt_id, g), demand in sample.items():
            if demand <= 0:
                continue
            rt = net.repair_type(rt_id)
            x = model.NewIntVar(0, demand, f"x_{k}_{rt_id}_{g}")
            terms.append((int(round(rt.weight * W_SCALE)), x))
            for slot in rt.slots:
                alts = slot.compatible[g]
                if len(alts) == 1:
                    usage[alts[0]].append((slot.qty, x))
                else:
                    ys = []
                    for p in alts:
                        y = model.NewIntVar(0, demand, f"y_{k}_{rt_id}_{g}_{slot.slot}_{p}")
                        ys.append(y)
                        usage[p].append((slot.qty, y))
                    model.Add(sum(ys) == x)
        for p, uses in usage.items():
            model.Add(sum(q * v for q, v in uses) <= units[p])
    return terms


def solve_opening_plan(net: Network, est: DemandEstimate, budget: float, storage: float, supply: dict[str, int],
                       fit_samples: list[dict], time_limit: float = 20.0) -> dict:
    t0 = time.perf_counter()

    def build():
        m = cp_model.CpModel()
        packs, units = {}, {}
        for p in net.parts:
            max_packs = supply.get(p.id, 0) // p.pack_size
            packs[p.id] = m.NewIntVar(0, max_packs, f"packs_{p.id}")
            units[p.id] = p.pack_size * packs[p.id]
        spend = sum(int(round(p.unit_cost * 100)) * units[p.id] for p in net.parts)
        m.Add(spend <= int(round(budget * 100)))
        m.Add(sum(int(round(p.storage_per_unit * 100)) * units[p.id] for p in net.parts) <= int(round(storage * 100)))
        terms = _add_coverage(m, net, units, fit_samples)
        cov = sum(w * x for w, x in terms)
        return m, packs, cov, spend

    m1, _, cov1, _ = build()
    m1.Maximize(cov1)
    s1 = cp_model.CpSolver()
    s1.parameters.max_time_in_seconds = time_limit
    s1.parameters.num_workers = 8
    s1.parameters.random_seed = 1
    st1 = s1.Solve(m1)
    if st1 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {"status": STATUS.get(st1, str(st1)), "units": {}, "solve_seconds": round(time.perf_counter() - t0, 2)}
    best = int(s1.ObjectiveValue())

    m2, packs2, cov2, spend2 = build()
    m2.Add(cov2 >= best)
    m2.Minimize(spend2)
    s2 = cp_model.CpSolver()
    s2.parameters.max_time_in_seconds = time_limit
    s2.parameters.num_workers = 8
    s2.parameters.random_seed = 1
    st2 = s2.Solve(m2)
    solver, status_code, pk = (s2, st2, packs2) if st2 in (cp_model.OPTIMAL, cp_model.FEASIBLE) else (s1, st1, None)
    if pk is None:
        raise RuntimeError("stage 2 failed after stage 1 succeeded")
    units = {p.id: int(solver.Value(pk[p.id])) * p.pack_size for p in net.parts}
    return {
        "status": f"coverage {STATUS[st1]}, spend {STATUS[status_code]}",
        "coverage_status": STATUS[st1],
        "spend_status": STATUS[status_code],
        "fit_objective_weighted_jobs": round(best / W_SCALE / len(fit_samples), 2),
        "coverage_bound": round(s1.BestObjectiveBound() / W_SCALE / len(fit_samples), 2),
        "units": units,
        "solve_seconds": round(time.perf_counter() - t0, 2),
    }


def part_by_part_baseline(net: Network, est: DemandEstimate, budget: float, storage: float, supply: dict[str, int],
                          horizon_days: int, z: float = 1.0) -> dict:
    """Stock each part independently toward mean + z*sqrt(mean) of its own usage. Packs are
    added one per part per round, most critical and highest-usage-value parts first, until
    the same budget, storage, or supply limit binds. It never looks at kit completeness."""
    daily = part_daily_demand(est, net)
    crit_rank = {"high": 0, "medium": 1, "low": 2}
    order = sorted(net.parts, key=lambda p: (crit_rank[p.criticality.value], -daily.get(p.id, 0) * p.unit_cost))
    targets = {}
    for p in order:
        mean = daily.get(p.id, 0) * horizon_days
        t = math.ceil((mean + z * math.sqrt(mean)) / p.pack_size) * p.pack_size if mean > 0 else 0
        targets[p.id] = min(t, (supply.get(p.id, 0) // p.pack_size) * p.pack_size)
    units = {p.id: 0 for p in net.parts}
    spend, space = 0.0, 0.0
    progress = True
    while progress:  # one pack per part per round, in priority order, until limits bind
        progress = False
        for p in order:
            if units[p.id] >= targets[p.id]:
                continue
            c, s = p.pack_size * p.unit_cost, p.pack_size * p.storage_per_unit
            if spend + c > budget + 1e-9 or space + s > storage + 1e-9:
                continue
            units[p.id] += p.pack_size
            spend += c
            space += s
            progress = True
    return {"status": "heuristic", "units": units}


def evaluate_plan(net: Network, units: dict[str, int], samples: list[dict]) -> dict:
    """Best weighted coverage each held-out sample can achieve from the stocked units."""
    per_rt_cov = defaultdict(float)
    per_rt_dem = defaultdict(float)
    weighted_cov, weighted_dem, jobs_cov, jobs_dem = [], [], [], []
    for sample in samples:
        m = cp_model.CpModel()
        terms = _add_coverage(m, net, units, [sample])
        m.Maximize(sum(w * x for w, x in terms))
        s = cp_model.CpSolver()
        s.parameters.max_time_in_seconds = 5
        s.parameters.num_workers = 1
        s.Solve(m)
        wc = wd = jc = jd = 0.0
        xs = {v.Name(): v for _, v in terms}
        for (rt_id, g), d in sample.items():
            if d <= 0:
                continue
            w = net.repair_type(rt_id).weight
            got = s.Value(xs[f"x_0_{rt_id}_{g}"])
            wc += w * got
            wd += w * d
            jc += got
            jd += d
            per_rt_cov[rt_id] += got
            per_rt_dem[rt_id] += d
        weighted_cov.append(wc)
        weighted_dem.append(wd)
        jobs_cov.append(jc)
        jobs_dem.append(jd)
    ratios = sorted(c / d if d else 1.0 for c, d in zip(weighted_cov, weighted_dem))
    n = len(samples)
    return {
        "samples": n,
        "weighted_coverage": round(sum(weighted_cov) / sum(weighted_dem), 4),
        "weighted_coverage_p10": round(ratios[int(0.1 * (n - 1))], 4),
        "jobs_covered_mean": round(sum(jobs_cov) / n, 2),
        "jobs_demanded_mean": round(sum(jobs_dem) / n, 2),
        "by_repair_type": {rt: round(per_rt_cov[rt] / per_rt_dem[rt], 4) if per_rt_dem[rt] else None
                           for rt in sorted(per_rt_dem)},
    }


def plan_summary(net: Network, units: dict[str, int], budget: float, storage: float, supply: dict[str, int]) -> dict:
    spend = sum(net.part(p).unit_cost * q for p, q in units.items())
    space = sum(net.part(p).storage_per_unit * q for p, q in units.items())
    # complete kits each repair type could form if it had the stock to itself
    kits = {}
    missing = []
    stranded_value = 0.0
    exclusive = defaultdict(set)
    for rt in net.repair_types:
        for p in rt.parts_used():
            exclusive[p].add(rt.id)
    for rt in net.repair_types:
        best = 0
        for g in rt.vehicle_groups:
            n = min(sum(units.get(p, 0) for p in slot.compatible[g]) // slot.qty for slot in rt.slots)
            best = max(best, n)
        kits[rt.id] = best
        stocked = [p for p in rt.parts_used() if units.get(p, 0) > 0]
        for slot in rt.slots:
            alts = {p for parts in slot.compatible.values() for p in parts}
            if stocked and all(units.get(p, 0) < slot.qty for p in alts):
                missing.append({"repair_type": rt.id, "slot": slot.slot, "parts": sorted(alts),
                                "stranded_parts": sorted(set(stocked) - alts)})
        for p in rt.parts_used():
            if exclusive[p] == {rt.id}:
                qty_per = max(s.qty for s in rt.slots if any(p in v for v in s.compatible.values()))
                stranded_value += max(0, units.get(p, 0) - best * qty_per) * net.part(p).unit_cost
    binding = [p for p, q in units.items() if q > 0 and q + net.part(p).pack_size > supply.get(p, 0)]
    return {
        "units": units,
        "spend": round(spend, 2),
        "budget": budget,
        "budget_used": round(spend / budget, 4),
        "storage_used": round(space, 2),
        "storage_capacity": storage,
        "supply_binding_parts": binding,
        "max_complete_kits": kits,
        "missing_components": missing,
        "unpaired_stock_value": round(stranded_value, 2),
    }


def opening_stock(budget: float = 11000, vehicle_mix: dict[str, float] | None = None, horizon_days: int = 28,
                  fit_samples: int = 24, eval_samples: int = 200, seed: int = 7) -> dict:
    net = load_network()
    demand = load_json_fixture("demand.json")
    center = demand["target_center"]
    storage = net.location(center).storage_capacity
    supply = demand["opening_supply"]
    est = estimate_repair_demand(vehicle_mix, center)
    fit = sample_demand(est, horizon_days, fit_samples, seed)
    held_out = sample_demand(est, horizon_days, eval_samples, seed + 10_000)

    cp = solve_opening_plan(net, est, budget, storage, supply, fit)
    base = part_by_part_baseline(net, est, budget, storage, supply, horizon_days)
    plans = {}
    for name, plan in (("cpsat", cp), ("baseline", base)):
        if not plan.get("units"):
            plans[name] = {"status": plan["status"]}
            continue
        plans[name] = {**{k: v for k, v in plan.items() if k != "units"},
                       **plan_summary(net, plan["units"], budget, storage, supply),
                       "evaluation": evaluate_plan(net, plan["units"], held_out)}
    daily_parts = part_daily_demand(est, net)
    return {
        "center": center,
        "inputs": {"budget": budget, "vehicle_mix": vehicle_mix or {}, "horizon_days": horizon_days,
                   "fit_samples": fit_samples, "eval_samples": eval_samples, "seed": seed,
                   "eval_seed": seed + 10_000, "storage_capacity": storage},
        "demand": {
            "jobs_per_horizon": {rt.id: round(est.jobs_per_day(rt.id) * horizon_days, 2) for rt in net.repair_types},
            "part_units_per_horizon": {p: round(v * horizon_days, 2) for p, v in sorted(daily_parts.items())},
            "rate_table": est.rate_table,
        },
        "plans": plans,
        "assumptions": [
            "Repair demand per repair type and vehicle group is Poisson with the rate estimated from comparable centers.",
            f"Plans are fit on {fit_samples} demand samples (seed {seed}) and scored on {eval_samples} separate samples "
            f"(seed {seed + 10_000}).",
            "Opening stock is not replenished inside the opening period, so coverage measures what the first order supports.",
            "Each slot takes one compatible part. The sedan TPMS slot can use either sensor.",
            "The baseline stocks each part to mean + 1 standard deviation of its own usage, most critical parts first, "
            "with the same budget, storage, and supply limits.",
        ],
        "objective": "Maximize mean weighted repair jobs with complete kits over fit samples, then minimize spend at that coverage.",
    }
