"""Opening stock for two service centers and a regional pool: ABC rule versus CP-SAT.

Sites: Prairie Ridge (new), Brazos Bend, and a pool at Trinity DC that ships to either center.

Demand. Each scenario draws Poisson repair jobs per center, repair type, and vehicle group over
the opening horizon. Every job also draws a booking lead: how many days before its due date the
customer booked it (0 for a walk-in). Pooled stock reaches a center in `warehouse lead` days, so a
pooled kit makes a job on time only when warehouse lead (plus any delay in that scenario) is at
most the job's booking lead. Local stock is always on time.

Both plans are judged by the same non-anticipative dispatch rule (`dispatch_scenario`): jobs are
served in booking order and reserve their whole kit at once or nothing. When pooled stock can
arrive by the due date, each kit slot takes a pooled part first (keeping local stock for walk-ins)
and falls back to local stock; otherwise the whole kit must be local. Nothing is replenished
inside the horizon. No unit is allocated twice.

CP-SAT (planning model, fit samples only):
  decision   packs[p, site] for every part and site
  per sample x[c,r,g,b] <= demand[c,r,g,b] covered jobs; each covered job takes one compatible
             part per kit slot, from local stock or, when the pool can arrive by the due date in
             that sample, from the pool; per part, local use at c <= units[p, c] and pooled use
             summed over both centers <= units[p, pool]
  plan       units = pack size x packs; sum unit cost x units <= budget; storage per site;
             total units per part <= supplier availability
  objective  1. maximize expected weighted on-time repair coverage (repair weights are the
             critical-job weights); optional critical coverage target as a hard constraint
             2. at that coverage, minimize spend (or the worst site shortfall, then spend)

The CP-SAT allocation inside each fit sample is a planning relaxation that sees the whole
sample. The reported coverage always comes from `dispatch_scenario` on held-out samples.
"""

from __future__ import annotations

import itertools
import math
import time
from collections import defaultdict
from dataclasses import asdict, dataclass, field

import numpy as np
from ortools.sat.python import cp_model

from rrp.data.fixtures import load_json_fixture, load_network
from rrp.domain.models import Network
from rrp.planning.demand import estimate_repair_demand, part_daily_demand

W_SCALE = 10
STATUS = {cp_model.OPTIMAL: "OPTIMAL", cp_model.FEASIBLE: "FEASIBLE", cp_model.INFEASIBLE: "INFEASIBLE",
          cp_model.MODEL_INVALID: "MODEL_INVALID", cp_model.UNKNOWN: "UNKNOWN"}


@dataclass(frozen=True)
class OpeningConfig:
    centers: tuple[str, ...] = ("SC-PRR", "SC-BRZ")
    pool: str = "DC-TRN"
    horizon_days: int = 28
    budget: float = 18_000
    warehouse_lead_days: int = 3
    # free opening storage per site (Prairie Ridge is new; Brazos Bend and the DC give part of their space)
    storage: tuple[tuple[str, float], ...] = (("SC-PRR", 90.0), ("SC-BRZ", 70.0), ("DC-TRN", 120.0))
    # booking lead in days and its share of jobs (synthetic assumption)
    booking_leads: tuple[tuple[int, float], ...] = ((0, 0.30), (1, 0.15), (3, 0.25), (7, 0.30))
    delay_probability: float = 0.3
    delay_days: int = 3
    critical_weight: float = 1.5  # repair types at or above this weight count as critical
    critical_target: float | None = None  # optional minimum expected critical coverage
    tie_breaker: str = "spend"  # "spend" or "worst_site"
    fit_samples: int = 16
    eval_samples: int = 200
    seed: int = 7
    time_limit: float = 15.0

    @property
    def storage_map(self) -> dict[str, float]:
        return dict(self.storage)

    @property
    def sites(self) -> tuple[str, ...]:
        return (*self.centers, self.pool)


@dataclass
class Job:
    id: str
    center: str
    repair_type: str
    group: str
    due_day: int
    booking_lead: int

    @property
    def booked_day(self) -> int:
        return self.due_day - self.booking_lead


@dataclass
class Scenario:
    jobs: list[Job]
    pool_delay: int
    counts: dict[tuple[str, str, str, int], int] = field(default_factory=dict)


def sample_scenarios(cfg: OpeningConfig, n: int, seed: int) -> list[Scenario]:
    rng = np.random.default_rng(seed)
    leads = [b for b, _ in cfg.booking_leads]
    probs = np.array([w for _, w in cfg.booking_leads])
    probs = probs / probs.sum()
    rates = {c: estimate_repair_demand(None, c).daily_rate for c in cfg.centers}
    out = []
    for k in range(n):
        jobs, counts = [], defaultdict(int)
        for c in cfg.centers:
            for (rt, g), lam in sorted(rates[c].items()):
                for _ in range(int(rng.poisson(lam * cfg.horizon_days))):
                    b = int(rng.choice(leads, p=probs))
                    j = Job(f"{c[-3:]}-{len(jobs) + 1:04d}", c, rt, g, int(rng.integers(0, cfg.horizon_days)), b)
                    jobs.append(j)
                    counts[(c, rt, g, b)] += 1
        delay = cfg.delay_days if rng.random() < cfg.delay_probability else 0
        out.append(Scenario(jobs, delay, dict(counts)))
    return out


def pool_on_time(cfg: OpeningConfig, sc: Scenario, booking_lead: int) -> bool:
    return cfg.warehouse_lead_days + sc.pool_delay <= booking_lead


# ---------------------------------------------------------------------------------------------
# The shared operating rule used to score every plan
# ---------------------------------------------------------------------------------------------

def _take(net: Network, stock: dict[tuple[str, str], int], sites: list[str], job: Job) -> dict[tuple[str, str], int] | None:
    """Reserve a whole kit for `job` from `sites` (tried in order per slot), or nothing."""
    rt = net.repair_type(job.repair_type)
    plan: dict[tuple[str, str], int] = defaultdict(int)
    for slot in rt.slots:
        choice = next(((s, p) for s in sites for p in slot.compatible[job.group]
                       if stock[(s, p)] - plan.get((s, p), 0) >= slot.qty), None)
        if choice is None:
            return None
        plan[choice] += slot.qty
    for k, q in plan.items():
        stock[k] -= q
    return dict(plan)


def dispatch_scenario(net: Network, cfg: OpeningConfig, units: dict[tuple[str, str], int], sc: Scenario) -> dict:
    stock = defaultdict(int, units)
    served = []
    for job in sorted(sc.jobs, key=lambda j: (j.booked_day, j.due_day, j.id)):
        sites = [cfg.pool, job.center] if pool_on_time(cfg, sc, job.booking_lead) else [job.center]
        plan = _take(net, stock, sites, job)
        if plan is None:
            source = None
        elif all(s == cfg.pool for s, _ in plan):
            source = "pool"
        elif any(s == cfg.pool for s, _ in plan):
            source = "mixed"
        else:
            source = "local"
        served.append((job, source))
    return {"served": served, "leftover": dict(stock)}


def evaluate(net: Network, cfg: OpeningConfig, units: dict[tuple[str, str], int], scenarios: list[Scenario],
             focus_part: str = "KIT-DR") -> dict:
    weights = {rt.id: rt.weight for rt in net.repair_types}
    critical = {rt.id for rt in net.repair_types if rt.weight >= cfg.critical_weight}
    w_cov = w_dem = j_cov = j_dem = c_cov = c_dem = 0.0
    by_center = defaultdict(lambda: [0, 0])
    by_source = defaultdict(int)
    leftover_value = []
    ratios = []
    focus_jobs = defaultdict(int)  # (center, source or uncovered, booking lead) for jobs that use the focus part
    focus_rts = {rt.id for rt in net.repair_types if focus_part in rt.parts_used()}
    for sc in scenarios:
        res = dispatch_scenario(net, cfg, units, sc)
        sw = sd = 0.0
        for job, src in res["served"]:
            w = weights[job.repair_type]
            w_dem += w
            sd += w
            j_dem += 1
            by_center[job.center][1] += 1
            if job.repair_type in critical:
                c_dem += 1
            if src:
                w_cov += w
                sw += w
                j_cov += 1
                by_center[job.center][0] += 1
                by_source[src] += 1
                if job.repair_type in critical:
                    c_cov += 1
            if job.repair_type in focus_rts:
                focus_jobs[(job.center, src or "uncovered", job.booking_lead)] += 1
        ratios.append(sw / sd if sd else 1.0)
        leftover_value.append(sum(q * net.part(p).unit_cost for (site, p), q in res["leftover"].items() if q > 0))
    n = len(scenarios)
    ratios.sort()
    return {
        "samples": n,
        "weighted_coverage": round(w_cov / w_dem, 4) if w_dem else 1.0,
        "weighted_coverage_p10": round(ratios[int(0.1 * (n - 1))], 4) if n else 1.0,
        "jobs_covered_mean": round(j_cov / n, 2),
        "jobs_demanded_mean": round(j_dem / n, 2),
        "jobs_uncovered_mean": round((j_dem - j_cov) / n, 2),
        "job_coverage": round(j_cov / j_dem, 4) if j_dem else 1.0,
        "critical_coverage": round(c_cov / c_dem, 4) if c_dem else 1.0,
        "critical_jobs_mean": round(c_dem / n, 2),
        "by_center": {c: {"covered_mean": round(v[0] / n, 2), "demanded_mean": round(v[1] / n, 2),
                          "coverage": round(v[0] / v[1], 4) if v[1] else 1.0} for c, v in by_center.items()},
        "by_source_mean": {s: round(v / n, 2) for s, v in by_source.items()},
        "unused_inventory_value_mean": round(float(np.mean(leftover_value)), 2),
        "focus_part_jobs": [{"center": c, "source": s, "booking_lead": b, "jobs_mean": round(v / n, 2)}
                            for (c, s, b), v in sorted(focus_jobs.items())],
    }


def plan_summary(net: Network, cfg: OpeningConfig, units: dict[tuple[str, str], int], supply: dict[str, int]) -> dict:
    spend = sum(net.part(p).unit_cost * q for (_, p), q in units.items())
    space = {s: round(sum(net.part(p).storage_per_unit * q for (site, p), q in units.items() if site == s), 2)
             for s in cfg.sites}
    by_part = {}
    for p in net.parts:
        row = {s: units.get((s, p.id), 0) for s in cfg.sites}
        if any(row.values()):
            by_part[p.id] = row
    supply_binding = [p.id for p in net.parts
                      if sum(units.get((s, p.id), 0) for s in cfg.sites) + p.pack_size > supply.get(p.id, 0)
                      and sum(units.get((s, p.id), 0) for s in cfg.sites) > 0]
    return {
        "spend": round(spend, 2), "budget": cfg.budget, "budget_used": round(spend / cfg.budget, 4),
        "storage_used": space, "storage_capacity": cfg.storage_map,
        "units_by_part": by_part, "supply_binding_parts": supply_binding,
        "pooled_value": round(sum(net.part(p).unit_cost * q for (s, p), q in units.items() if s == cfg.pool), 2),
    }


# ---------------------------------------------------------------------------------------------
# ABC baseline
# ---------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class AbcParams:
    a_share: float = 0.80   # parts making up the top a_share of usage value are class A
    b_share: float = 0.95   # the next slice up to b_share is class B, the rest C
    z_a: float = 1.0
    z_b: float = 1.0
    z_c: float = 1.5
    a_placement: str = "pool"  # "pool": class A held at the DC; "local": every class held at the centers


def abc_classes(net: Network, cfg: OpeningConfig, params: AbcParams) -> list[dict]:
    """Rank parts by expected usage over the horizon (both centers) times unit cost."""
    use = defaultdict(float)
    per_center = {}
    for c in cfg.centers:
        d = part_daily_demand(estimate_repair_demand(None, c), net)
        per_center[c] = d
        for p, v in d.items():
            use[p] += v * cfg.horizon_days
    rows = sorted(({"part": p.id, "usage_units": round(use[p.id], 2), "usage_value": round(use[p.id] * p.unit_cost, 2),
                    "criticality": p.criticality.value} for p in net.parts), key=lambda r: -r["usage_value"])
    total = sum(r["usage_value"] for r in rows) or 1.0
    cum = 0.0
    for r in rows:
        share_before = cum / total
        cum += r["usage_value"]
        r["cumulative_share"] = round(cum / total, 4)
        r["abc"] = "A" if share_before < params.a_share else "B" if share_before < params.b_share else "C"
        r["per_center_units"] = {c: round(per_center[c].get(r["part"], 0.0) * cfg.horizon_days, 2) for c in cfg.centers}
    return rows


def abc_plan(net: Network, cfg: OpeningConfig, params: AbcParams, supply: dict[str, int]) -> tuple[dict, list[dict]]:
    """A items: pooled at the DC to combined mean + z_a sd when a_placement is "pool" (pooling
    expensive, high-value parts), otherwise local like the rest. B and C items: local at each
    center to mean + z sd. Critical override: high-criticality parts in
    class A also get one local pack per center, and every high-criticality part uses at least z_b.
    Targets are filled one pack per (part, site) per round, critical parts first, then A, B, C,
    until the budget, storage, or supplier availability binds."""
    classes = abc_classes(net, cfg, params)
    storage = cfg.storage_map
    targets: dict[tuple[str, str], int] = {}
    prio: dict[tuple[str, str], tuple] = {}
    for r in classes:
        p = net.part(r["part"])
        crit = p.criticality.value == "high"
        z = {"A": params.z_a, "B": params.z_b, "C": params.z_c}[r["abc"]]
        if crit:
            z = max(z, params.z_b)
        rank = (0 if crit else 1, "ABC".index(r["abc"]), -r["usage_value"])

        def up(mean: float, zz: float) -> int:
            return math.ceil((mean + zz * math.sqrt(mean)) / p.pack_size) * p.pack_size if mean > 0 else 0

        if r["abc"] == "A" and params.a_placement == "pool":
            total = sum(r["per_center_units"].values())
            targets[(cfg.pool, p.id)] = up(total, z)
            prio[(cfg.pool, p.id)] = rank
            if crit:
                for c in cfg.centers:
                    targets[(c, p.id)] = p.pack_size if r["per_center_units"][c] > 0 else 0
                    prio[(c, p.id)] = rank
        else:
            for c in cfg.centers:
                targets[(c, p.id)] = up(r["per_center_units"][c], z)
                prio[(c, p.id)] = rank
    units = defaultdict(int)
    spend = 0.0
    space = defaultdict(float)
    used = defaultdict(int)
    order = sorted(targets, key=lambda k: prio[k])
    progress = True
    while progress:
        progress = False
        for site, pid in order:
            p = net.part(pid)
            if units[(site, pid)] >= targets[(site, pid)]:
                continue
            c, s = p.pack_size * p.unit_cost, p.pack_size * p.storage_per_unit
            if spend + c > cfg.budget + 1e-9 or space[site] + s > storage[site] + 1e-9 or used[pid] + p.pack_size > supply.get(pid, 0):
                continue
            units[(site, pid)] += p.pack_size
            used[pid] += p.pack_size
            spend += c
            space[site] += s
            progress = True
    return {k: v for k, v in units.items() if v}, classes


ABC_GRID = {"a_share": (0.7, 0.8), "z_a": (0.0, 0.5, 1.0), "z_b": (0.5, 1.0, 1.5), "z_c": (1.0, 2.0),
            "a_placement": ("pool", "local")}


def tune_abc(net: Network, cfg: OpeningConfig, supply: dict[str, int], fit: list[Scenario]) -> dict:
    """Grid search the ABC thresholds and service factors on the fit samples only."""
    trials = []
    for a, za, zb, zc, place in itertools.product(*ABC_GRID.values()):
        params = AbcParams(a_share=a, b_share=max(0.95, a + 0.1), z_a=za, z_b=zb, z_c=zc, a_placement=place)
        units, _ = abc_plan(net, cfg, params, supply)
        score = evaluate(net, cfg, units, fit)["weighted_coverage"]
        trials.append((score, -sum(net.part(p).unit_cost * q for (_, p), q in units.items()), params))
    trials.sort(key=lambda t: (t[0], t[1]), reverse=True)
    best = trials[0][2]
    return {"params": best, "grid": {k: list(v) for k, v in ABC_GRID.items()}, "trials": len(trials),
            "fit_weighted_coverage": round(trials[0][0], 4),
            "worst_fit_weighted_coverage": round(trials[-1][0], 4)}


# ---------------------------------------------------------------------------------------------
# CP-SAT
# ---------------------------------------------------------------------------------------------

def solve_cpsat(net: Network, cfg: OpeningConfig, supply: dict[str, int], fit: list[Scenario]) -> dict:
    t0 = time.perf_counter()
    storage = cfg.storage_map
    critical = {rt.id for rt in net.repair_types if rt.weight >= cfg.critical_weight}

    def build():
        m = cp_model.CpModel()
        units = {}
        for s in cfg.sites:
            for p in net.parts:
                v = m.NewIntVar(0, supply.get(p.id, 0) // p.pack_size, f"packs_{s}_{p.id}")
                units[(s, p.id)] = p.pack_size * v
        for p in net.parts:
            m.Add(sum(units[(s, p.id)] for s in cfg.sites) <= supply.get(p.id, 0))
        spend = sum(int(round(p.unit_cost * 100)) * units[(s, p.id)] for s in cfg.sites for p in net.parts)
        m.Add(spend <= int(round(cfg.budget * 100)))
        for s in cfg.sites:
            m.Add(sum(int(round(p.storage_per_unit * 100)) * units[(s, p.id)] for p in net.parts) <= int(round(storage[s] * 100)))
        terms, crit_terms, crit_den, site_short = [], [], 0, defaultdict(list)
        for k, sc in enumerate(fit):
            use = defaultdict(list)  # (site, part) -> [(qty, var)]
            for (c, rt_id, g, b), d in sc.counts.items():
                rt = net.repair_type(rt_id)
                w = int(round(rt.weight * W_SCALE))
                sites = [c] + ([cfg.pool] if pool_on_time(cfg, sc, b) else [])
                x = m.NewIntVar(0, d, f"x_{k}_{c}_{rt_id}_{g}_{b}")
                for slot in rt.slots:
                    pairs = [(site, p) for site in sites for p in slot.compatible[g]]
                    if len(pairs) == 1:
                        use[pairs[0]].append((slot.qty, x))
                    else:
                        ys = [m.NewIntVar(0, d, f"y_{k}_{c}_{rt_id}_{g}_{b}_{slot.slot}_{site}_{p}") for site, p in pairs]
                        m.Add(sum(ys) == x)
                        for pair, y in zip(pairs, ys):
                            use[pair].append((slot.qty, y))
                terms.append((w, x))
                if rt_id in critical:
                    crit_terms.append(x)
                    crit_den += d
                site_short[c].append((w, d, [x]))
            for (site, p), uses in use.items():
                m.Add(sum(q * v for q, v in uses) <= units[(site, p)])
        if cfg.critical_target is not None and crit_den:
            m.Add(1000 * sum(crit_terms) >= int(round(cfg.critical_target * 1000)) * crit_den)
        cov = sum(w * x for w, x in terms)
        return m, units, cov, spend, site_short

    def solver():
        s = cp_model.CpSolver()
        s.parameters.max_time_in_seconds = cfg.time_limit
        s.parameters.num_workers = 8
        s.parameters.random_seed = 1
        return s

    m1, units1, cov1, _, _ = build()
    m1.Maximize(cov1)
    s1 = solver()
    st1 = s1.Solve(m1)
    if st1 not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return {"status": STATUS.get(st1, str(st1)), "coverage_status": STATUS.get(st1, str(st1)), "units": {},
                "solve_seconds": round(time.perf_counter() - t0, 2),
                "infeasible_reason": ("No plan meets the critical coverage target within the budget, storage, and supply."
                                      if cfg.critical_target is not None else "No feasible plan.")}
    best = int(round(s1.ObjectiveValue()))
    bound = s1.BestObjectiveBound()

    m2, units2, cov2, spend2, site_short = build()
    m2.Add(cov2 >= best)
    # The stage-one solution is feasible for stage two; hint it so stage two always starts from a plan.
    for i in range(len(m1.Proto().variables)):
        m2.AddHint(m2.GetIntVarFromProtoIndex(i), s1.Value(m1.GetIntVarFromProtoIndex(i)))
    if cfg.tie_breaker == "worst_site":
        worst = m2.NewIntVar(0, 10**9, "worst_site_short")
        for c, rows in site_short.items():
            m2.Add(worst >= sum(w * d - w * sum(xs) for w, d, xs in rows))
        m2.Minimize(worst * 10**7 + spend2)
    else:
        m2.Minimize(spend2)
    s2 = solver()
    st2 = s2.Solve(m2)
    if st2 in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        units = {k: int(s2.Value(v)) for k, v in units2.items() if s2.Value(v)}
        tie = STATUS[st2]
    else:  # no improvement found in the time limit: keep the stage-one plan
        units = {k: int(s1.Value(v)) for k, v in units1.items() if s1.Value(v)}
        tie = f"{STATUS.get(st2, str(st2))}, kept coverage-stage plan"
    return {
        "status": f"coverage {STATUS[st1]}, {cfg.tie_breaker} {tie}",
        "coverage_status": STATUS[st1],
        "tie_break_status": tie,
        "fit_objective_weighted_jobs": round(best / W_SCALE / len(fit), 2),
        "coverage_bound": round(bound / W_SCALE / len(fit), 2),
        "optimality_gap": round((bound - best) / bound, 4) if bound else 0.0,
        "units": units,
        "solve_seconds": round(time.perf_counter() - t0, 2),
    }


# ---------------------------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------------------------

def _units_json(units: dict[tuple[str, str], int]) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = defaultdict(dict)
    for (s, p), q in sorted(units.items()):
        out[s][p] = q
    return dict(out)


def opening_comparison(cfg: OpeningConfig | None = None) -> dict:
    cfg = cfg or OpeningConfig()
    net = load_network()
    supply = load_json_fixture("demand.json")["opening_supply"]
    fit = sample_scenarios(cfg, cfg.fit_samples, cfg.seed)
    held = sample_scenarios(cfg, cfg.eval_samples, cfg.seed + 10_000)
    t0 = time.perf_counter()
    tuned = tune_abc(net, cfg, supply, fit)
    abc_units, classes = abc_plan(net, cfg, tuned["params"], supply)
    abc_seconds = round(time.perf_counter() - t0, 2)
    cp = solve_cpsat(net, cfg, supply, fit)
    plans = {
        "abc": {"label": "ABC rule", "status": "rule, tuned on fit samples", "solve_seconds": abc_seconds,
                "params": asdict(tuned["params"]), "tuning": {k: v for k, v in tuned.items() if k != "params"},
                "units": _units_json(abc_units), **plan_summary(net, cfg, abc_units, supply),
                "evaluation": evaluate(net, cfg, abc_units, held),
                "fit_evaluation": evaluate(net, cfg, abc_units, fit)},
    }
    if cp.get("units"):
        plans["cpsat"] = {"label": "CP-SAT", **{k: v for k, v in cp.items() if k != "units"},
                          "units": _units_json(cp["units"]), **plan_summary(net, cfg, cp["units"], supply),
                          "evaluation": evaluate(net, cfg, cp["units"], held),
                          "fit_evaluation": evaluate(net, cfg, cp["units"], fit)}
    else:
        plans["cpsat"] = {"label": "CP-SAT", **cp, "infeasible": True}
    diff = None
    if not plans["cpsat"].get("infeasible"):
        a, c = plans["abc"]["evaluation"], plans["cpsat"]["evaluation"]
        diff = {k: round((c[k] - a[k]) * 100, 1) for k in ("weighted_coverage", "job_coverage", "critical_coverage")}
        diff["jobs_uncovered_mean"] = round(c["jobs_uncovered_mean"] - a["jobs_uncovered_mean"], 2)
        diff["spend"] = round(plans["cpsat"]["spend"] - plans["abc"]["spend"], 2)
    return {
        "config": {**asdict(cfg), "storage": cfg.storage_map, "booking_leads": [list(x) for x in cfg.booking_leads],
                   "fit_seed": cfg.seed, "eval_seed": cfg.seed + 10_000},
        "sites": list(cfg.sites),
        "abc_classes": classes,
        "plans": plans,
        "difference_cpsat_minus_abc_pp": diff,
        "metric": ("On-time complete-kit coverage: a job counts when every part of its kit is reserved for it from "
                   "local stock, or from the DC pool when the warehouse lead time (plus any delay in that sample) is at "
                   "most the job's booking lead. Weighted coverage uses repair weights; the denominator is all jobs "
                   "demanded in the held-out samples."),
        "operating_rule": ("Jobs are served in booking order and reserve the whole kit or nothing. When the pool can arrive "
                           "by the due date, each part comes from the pool first and local stock second; otherwise the "
                           "kit must be local. No replenishment in the horizon."),
        "assumptions": [
            f"Booking leads (days: share): {', '.join(f'{b}: {w:.0%}' for b, w in cfg.booking_leads)}. Synthetic.",
            f"In {cfg.delay_probability:.0%} of samples the DC to center lead is {cfg.delay_days} days longer for the whole horizon.",
            "Repair rates per vehicle are pooled from comparable centers and scaled by each center's synthetic vehicle population.",
            "A kit can combine local and pooled parts when the pooled parts arrive by the due date; walk-ins use local stock only.",
            f"Plans are fit on {cfg.fit_samples} samples (seed {cfg.seed}) and scored on {cfg.eval_samples} separate samples "
            f"(seed {cfg.seed + 10_000}).",
        ],
    }
