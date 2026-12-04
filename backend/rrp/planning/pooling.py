"""Local versus pooled stocking under the synthetic assumptions.

For each part, compare two weekly costs at the new center:

  local  = holding cost of the local min/max stock (average of min and max)
           + storage cost for that stock
  pooled = expected uses per week x (standard freight for a one-unit order
           + lead time days x job-day cost of the repair waiting)

The pooled DC also needs less total safety stock across centers because
independent demand partially cancels: sqrt(sum sigma_i^2) versus sum sigma_i.
That saving is reported but does not reduce the waiting cost a pooled part
imposes on each repair.
"""

from __future__ import annotations

import math

from rrp.data.fixtures import load_json_fixture, load_network
from rrp.planning.demand import estimate_repair_demand, part_daily_demand
from rrp.planning.minmax import Z_BY_CRITICALITY, compute_minmax

HOLDING_RATE_WEEKLY = 0.30 / 52
STORAGE_COST_PER_UNIT_WEEK = 2.5
JOB_DAY_COST = 15.0


def pooling_analysis(vehicle_mix: dict[str, float] | None = None) -> dict:
    net = load_network()
    demand = load_json_fixture("demand.json")
    centers = list(demand["vehicle_population"].keys())
    target = demand["target_center"]
    per_center = {c: part_daily_demand(estimate_repair_demand(vehicle_mix if c == target else None, c), net) for c in centers}
    std = next(r for r in net.routes if r.destination == target and r.mode.value == "standard")
    rows = []
    for p in net.parts:
        mu = per_center[target].get(p.id, 0.0)
        z = Z_BY_CRITICALITY[p.criticality.value]
        mm = compute_minmax(mu, math.sqrt(mu), std.lead_days, z, p.pack_size)
        avg_units = (mm.min_qty + mm.max_qty) / 2 if mu > 0 else 0
        local = avg_units * (p.unit_cost * HOLDING_RATE_WEEKLY + p.storage_per_unit * STORAGE_COST_PER_UNIT_WEEK)
        uses_per_week = mu * 7
        pooled = uses_per_week * (std.freight_fixed + std.freight_per_unit + std.lead_days * JOB_DAY_COST)
        sig = [math.sqrt(per_center[c].get(p.id, 0.0)) for c in centers]
        ss_local = sum(z * s * math.sqrt(std.lead_days) for s in sig)
        ss_pooled = z * math.sqrt(sum(s * s for s in sig)) * math.sqrt(std.lead_days)
        decision = "local" if local <= pooled else "pool at DC"
        rows.append({
            "part": p.id, "name": p.name, "criticality": p.criticality.value, "unit_cost": p.unit_cost,
            "uses_per_week": round(uses_per_week, 2), "local_min": mm.min_qty, "local_max": mm.max_qty,
            "local_cost_per_week": round(local, 2), "pooled_cost_per_week": round(pooled, 2),
            "network_safety_stock_local_units": round(ss_local, 2), "network_safety_stock_pooled_units": round(ss_pooled, 2),
            "pooling_safety_stock_saving": round((ss_local - ss_pooled) * p.unit_cost, 2),
            "decision": decision,
            "reason": (f"{uses_per_week:.2f} uses a week would wait {std.lead_days} days each if pooled "
                       f"(${pooled:,.2f}/week) versus ${local:,.2f}/week to hold {avg_units:g} units locally."),
        })
    return {"center": target, "assumptions": {
        "holding_rate_per_year": 0.30, "storage_cost_per_unit_week": STORAGE_COST_PER_UNIT_WEEK,
        "job_day_cost": JOB_DAY_COST, "standard_lead_days": std.lead_days,
        "rule": "Stock locally when the weekly cost of holding local min/max stock is at most the weekly cost of "
                "shipping each use from the DC and making the repair wait the standard lead time."}, "parts": rows}
