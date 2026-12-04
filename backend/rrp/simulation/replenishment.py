"""Single-part replenishment run: min/max policy inside the daily simulator."""

from __future__ import annotations

import math

import numpy as np

from rrp.data.fixtures import load_network
from rrp.planning.demand import estimate_repair_demand, part_daily_demand
from rrp.planning.minmax import Z_BY_CRITICALITY, MinMaxPolicy, compute_minmax
from rrp.simulation.engine import job_metrics, run
from rrp.simulation.jobs import generate_jobs
from rrp.simulation.state import RouteDisruption, SimState

COMPANION_STOCK = 500  # companion kit parts are held ample so readiness reflects the focus part


def replenishment_run(location: str = "SC-PRR", part: str = "KIT-DR", demand_multiplier: float = 1.0,
                      lead_time_days: int | None = None, policy: str = "adaptive", horizon_days: int = 28,
                      seed: int = 3) -> dict:
    net = load_network()
    p = net.part(part)
    est = estimate_repair_demand(center=location if location == "SC-PRR" else None)
    mu_plan = part_daily_demand(est, net).get(part, 0.0)
    sigma_plan = math.sqrt(mu_plan)
    users = {rt.id for rt in net.repair_types if any(s.compatible[g][0] == part for s in rt.slots for g in rt.vehicle_groups)}
    z = Z_BY_CRITICALITY[p.criticality.value]

    state = SimState(net)
    std_route = next(r for r in net.routes if r.destination == location and r.mode.value == "standard")
    if lead_time_days is not None and lead_time_days != std_route.lead_days:
        extra = lead_time_days - std_route.lead_days
        state.route_disruptions.append(RouteDisruption(std_route.id, 0, horizon_days + 30, extra_days=max(extra, 0)))
    planned = compute_minmax(mu_plan, sigma_plan, std_route.lead_days, z, p.pack_size)
    state.add_stock(location, part, planned.min_qty)
    state.add_stock(std_route.source, part, 400)
    for rt_id in users:
        for slot in net.repair_type(rt_id).slots:
            for g, alts in slot.compatible.items():
                if alts[0] != part and state.on_hand[(location, alts[0])] == 0:
                    state.add_stock(location, alts[0], COMPANION_STOCK)
    rng = np.random.default_rng(seed)
    state.future_jobs = generate_jobs(est, location, horizon_days, rng, users, demand_multiplier, prefix="R")

    pol = MinMaxPolicy(location, part, policy, mu_plan, sigma_plan, z)
    sim = run(state, horizon_days, [pol], record=True, parts_of_interest={part})
    metrics = job_metrics(state, location, horizon_days)

    series = []
    for frame, plan in zip(sim.frames, pol.history):
        fp = frame["locations"][location]["parts"].get(part, {"on_hand": 0, "reserved": 0, "inbound": 0})
        d = frame["day"]
        series.append({
            "day": d, "unreserved": fp["on_hand"], "reserved": fp["reserved"], "inbound": fp["inbound"],
            "position_before_order": plan["position"]["position"], "min": plan["params"]["min"], "max": plan["params"]["max"],
            "order_qty": plan["qty"], "receipt_qty": sum(e.qty for e in sim.events if e.kind == "receipt" and e.day == d
                                                         and e.part == part and e.location == location),
            "waiting_jobs": frame["locations"][location]["waiting"], "jobs_at_risk": len(plan["jobs_at_risk"]),
            "demand_units": sum(state.job_part_needs(js.job).get(part, 0) for js in state.jobs.values()
                                if js.job.requested_day == d and js.job.location == location),
        })
    orders = [h for h in pol.history if h["qty"] > 0]
    shipments = [{"id": s.id, "source": s.source, "destination": s.destination, "dispatch": s.dispatch_day,
                  "eta": s.eta_day, "qty": s.qty, "part": s.part, "delayed": s.eta_day > s.original_eta_day,
                  "mode": s.mode.value, "route": s.route_id} for s in state.shipments]
    return {
        "location": location, "part": part, "part_name": p.name, "policy": policy,
        "inputs": {"demand_multiplier": demand_multiplier, "lead_time_days": lead_time_days or std_route.lead_days,
                   "quoted_lead_days": std_route.lead_days, "horizon_days": horizon_days, "seed": seed},
        "planned": planned.as_dict(),
        "today": pol.history[0],
        "latest": pol.history[-1],
        "series": series,
        "orders": orders,
        "decisions": pol.history,
        "shipments": shipments,
        "metrics": {**metrics, "freight": round(state.freight_spent, 2),
                    "avg_on_hand_units": round(float(np.mean([s["unreserved"] + s["reserved"] for s in series])), 2),
                    "avg_on_hand_value": round(float(np.mean([s["unreserved"] + s["reserved"] for s in series])) * p.unit_cost, 2),
                    "orders": len(orders)},
        "rules": {
            "position": "Inventory position = unreserved on hand + inbound - backorders. Reserved units and their jobs are left out of both sides.",
            "min": "min = ceil(mu x L + z x sigma x sqrt(L))",
            "max": "max = min + max(pack, ceil(mu x 7 days))",
            "order": "If position <= min, order max - position rounded up to whole packs and capped by DC stock.",
            "adaptive": "Adaptive re-estimates mu and sigma from the last 14 days of requests and uses the longer of quoted and recent realized lead times.",
        },
    }
