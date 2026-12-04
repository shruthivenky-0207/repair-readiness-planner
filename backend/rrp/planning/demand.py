"""Local repair demand estimates for a new center.

Repair rates come from comparable centers: repairs / (vehicles x days),
pooled by repair type, vehicle group, and age band. The new center's demand
is its synthetic vehicle population times those rates. Part demand follows
from each repair type's kit using the preferred compatible part per slot.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass

import numpy as np

from rrp.data.fixtures import load_json_fixture, load_network
from rrp.domain.models import Network


@dataclass
class DemandEstimate:
    center: str
    daily_rate: dict[tuple[str, str], float]  # (repair type, vehicle group) -> jobs per day
    rate_table: list[dict]

    def jobs_per_day(self, rt: str) -> float:
        return sum(v for (r, _), v in self.daily_rate.items() if r == rt)


def estimate_repair_demand(vehicle_mix: dict[str, float] | None = None, center: str | None = None) -> DemandEstimate:
    data = load_json_fixture("demand.json")
    center = center or data["target_center"]
    mix = vehicle_mix or {}
    num: dict[tuple[str, str, str], float] = defaultdict(float)
    den: dict[tuple[str, str, str], float] = defaultdict(float)
    for row in data["comparable_history"]:
        key = (row["repair_type"], row["vehicle_group"], row["age_band"])
        num[key] += row["repairs"]
        den[key] += row["vehicles"] * row["days"]
    pop = data["vehicle_population"][center]
    daily: dict[tuple[str, str], float] = defaultdict(float)
    table = []
    for (rt, g, age), repairs in sorted(num.items()):
        rate = repairs / den[(rt, g, age)] if den[(rt, g, age)] else 0.0
        vehicles = pop.get(g, {}).get(age, 0) * mix.get(g, 1.0)
        daily[(rt, g)] += rate * vehicles
        table.append({"repair_type": rt, "vehicle_group": g, "age_band": age,
                      "rate_per_1000_per_28d": round(rate * 1000 * 28, 3), "vehicles": round(vehicles),
                      "jobs_per_28d": round(rate * vehicles * 28, 2)})
    return DemandEstimate(center=center, daily_rate=dict(daily), rate_table=table)


def part_daily_demand(est: DemandEstimate, net: Network | None = None) -> dict[str, float]:
    net = net or load_network()
    out: dict[str, float] = defaultdict(float)
    for (rt_id, g), lam in est.daily_rate.items():
        rt = net.repair_type(rt_id)
        for slot in rt.slots:
            out[slot.compatible[g][0]] += lam * slot.qty
    return dict(out)


def sample_demand(est: DemandEstimate, horizon_days: int, n: int, seed: int) -> list[dict[tuple[str, str], int]]:
    """Independent Poisson demand samples of jobs per (repair type, vehicle group) over the horizon."""
    rng = np.random.default_rng(seed)
    keys = sorted(est.daily_rate)
    lams = np.array([est.daily_rate[k] * horizon_days for k in keys])
    draws = rng.poisson(lams, size=(n, len(keys)))
    return [{k: int(v) for k, v in zip(keys, row)} for row in draws]


def batching_view() -> dict:
    """Weekly comparison of consumption, unmet requests, and field orders at a comparable center."""
    ex = load_json_fixture("demand.json")["batching_example"]
    weeks = []
    for w in range(len(ex["days"]) // 7):
        chunk = ex["days"][w * 7:(w + 1) * 7]
        weeks.append({"week": w + 1, **{k: sum(d[k] for d in chunk) for k in ("requests", "consumed", "unmet", "ordered")}})
    req = [w["requests"] for w in weeks]
    ords = [w["ordered"] for w in weeks]
    cons = [w["consumed"] for w in weeks]
    return {
        "center": ex["center"], "part": ex["part"], "order_rule": ex["order_rule"], "weeks": weeks,
        "summary": {
            "true_demand_per_week": round(float(np.mean(req)), 2),
            "consumption_per_week": round(float(np.mean(cons)), 2),
            "orders_per_week": round(float(np.mean(ords)), 2),
            "orders_cv": round(float(np.std(ords) / np.mean(ords)), 2) if np.mean(ords) else None,
            "demand_cv": round(float(np.std(req) / np.mean(req)), 2) if np.mean(req) else None,
            "unmet_total": int(sum(w["unmet"] for w in weeks)),
            "note": "Demand is consumption plus unmet requests. Orders are batched to packs and weeks, so their "
                    "variability reflects the ordering rule rather than repair demand. Consumption alone "
                    "understates demand whenever requests went unmet.",
        },
    }
