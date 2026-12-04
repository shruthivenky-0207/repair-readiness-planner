"""Fixed and adaptive min/max replenishment.

Inventory position (IP) counts each unit and each job once:
    IP = unreserved on hand + inbound in transit - backorders
where backorders are units needed by due jobs that do not yet hold a kit.
Reserved units are excluded from on-hand and their jobs are excluded from
backorders, so a reservation never appears on both sides.

Reorder rule, reviewed daily: when IP <= min, order (max - IP), rounded up to
whole packs, capped at the regional DC's available packs. Ship by the standard
route; ETA = today + route lead time + any known route delay.

    min = ceil(mu * L + z * sigma * sqrt(L))
    max = min + max(pack, ceil(mu * cycle_days))

Fixed: mu and sigma come from the planning estimate, L from the route table.
Adaptive: mu and sigma come from the trailing window of observed requests,
and L is the longer of the quoted lead time and recent realized lead times.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from rrp.planning.feasibility import feasible_actions, round_to_pack
from rrp.simulation.engine import DecisionRecord, Dispatch
from rrp.simulation.state import SimState

Z_BY_CRITICALITY = {"high": 1.65, "medium": 1.28, "low": 0.84}


@dataclass
class MinMax:
    min_qty: int
    max_qty: int
    mu: float
    sigma: float
    lead_days: float
    z: float
    cycle_days: int
    pack: int

    def as_dict(self) -> dict:
        return {"min": self.min_qty, "max": self.max_qty, "mu": round(self.mu, 3), "sigma": round(self.sigma, 3),
                "lead_days": round(self.lead_days, 2), "z": self.z, "cycle_days": self.cycle_days, "pack": self.pack}


def compute_minmax(mu: float, sigma: float, lead_days: float, z: float, pack: int, cycle_days: int = 7) -> MinMax:
    lo = math.ceil(mu * lead_days + z * sigma * math.sqrt(max(lead_days, 0)) - 1e-9)
    hi = lo + max(pack, math.ceil(mu * cycle_days - 1e-9))
    return MinMax(lo, hi, mu, sigma, lead_days, z, cycle_days, pack)


def inventory_position(state: SimState, loc: str, part: str, day: int) -> dict:
    unreserved = state.on_hand[(loc, part)]
    inbound = [s for s in state.inbound(loc, part)]
    inbound_qty = sum(s.qty for s in inbound)
    backorder = 0
    for js in state.jobs.values():
        if js.job.location == loc and js.status == "open" and js.job.requested_day <= day:
            backorder += state.job_part_needs(js.job).get(part, 0)
    return {
        "unreserved_on_hand": unreserved,
        "reserved": state.reserved[(loc, part)],
        "inbound": inbound_qty,
        "inbound_shipments": [{"id": s.id, "qty": s.qty, "eta_day": s.eta_day} for s in inbound],
        "backorder": backorder,
        "position": unreserved + inbound_qty - backorder,
    }


def jobs_at_risk(state: SimState, loc: str, part: str, day: int, next_receipt_day: int) -> list[dict]:
    """Scheduled jobs whose need is not covered by free stock plus receipts arriving by their date,
    limited to jobs due before the next receipt an order placed today could deliver."""
    free = state.on_hand[(loc, part)]
    backorder = sum(state.job_part_needs(js.job).get(part, 0) for js in state.jobs.values()
                    if js.job.location == loc and js.status == "open")
    free -= backorder
    receipts = sorted((s.eta_day, s.qty) for s in state.inbound(loc, part))
    upcoming = sorted((js for js in state.jobs.values()
                       if js.job.location == loc and js.status == "scheduled" and js.job.requested_day < next_receipt_day),
                      key=lambda j: (j.job.requested_day, j.job.id))
    risk = []
    for js in upcoming:
        need = state.job_part_needs(js.job).get(part, 0)
        if not need:
            continue
        arriving = sum(q for eta, q in receipts if eta <= js.job.requested_day)
        if free + arriving < need:
            risk.append({"job_id": js.job.id, "requested_day": js.job.requested_day, "short_by": need - free - arriving})
        free -= need
    return risk


@dataclass
class MinMaxPolicy:
    """Daily min/max review for one part at one location."""

    location: str
    part: str
    mode: str  # fixed | adaptive
    planned_mu: float
    planned_sigma: float
    z: float
    window_days: int = 14
    cycle_days: int = 7
    name: str = ""
    history: list[dict] = field(default_factory=list)
    _records: list[DecisionRecord] = field(default_factory=list)

    def __post_init__(self):
        self.name = self.name or f"{self.mode}_minmax"

    def observed_demand(self, state: SimState, day: int) -> list[int]:
        counts = [0] * (day + 1)
        for js in state.jobs.values():
            r = js.job.requested_day
            if js.job.location == self.location and 0 <= r <= day:
                counts[r] += state.job_part_needs(js.job).get(self.part, 0)
        return counts[max(0, day + 1 - self.window_days):]

    def params(self, state: SimState, day: int) -> MinMax:
        net = state.network
        pack = net.part(self.part).pack_size
        opts = {o.kind: o for o in feasible_actions(state, self.location, self.part, day)}
        quoted = opts["replenish"].lead_days if "replenish" in opts else 3
        if self.mode == "fixed":
            route = next((r for r in net.routes if r.destination == self.location and r.mode.value == "standard"), None)
            return compute_minmax(self.planned_mu, self.planned_sigma, route.lead_days if route else 3, self.z, pack,
                                  self.cycle_days)
        window = self.observed_demand(state, day)
        if len(window) >= 7:
            mu = float(np.mean(window))
            sigma = max(float(np.std(window, ddof=1)), math.sqrt(mu))
        else:
            mu, sigma = self.planned_mu, self.planned_sigma
        realized = [s.received_day - s.dispatch_day for s in state.shipments
                    if s.received_day is not None and s.destination == self.location and s.part == self.part
                    and s.origin != "snapshot"][-3:]
        lead = max([quoted] + realized)
        return compute_minmax(mu, sigma, lead, self.z, pack, self.cycle_days)

    def plan(self, state: SimState, day: int) -> dict:
        mm = self.params(state, day)
        ip = inventory_position(state, self.location, self.part, day)
        opts = {o.kind: o for o in feasible_actions(state, self.location, self.part, day)}
        rep = opts.get("replenish")
        raw = mm.max_qty - ip["position"] if ip["position"] <= mm.min_qty else 0
        cap = rep.max_qty if rep and rep.available else 0
        qty = round_to_pack(raw, mm.pack, cap) if raw > 0 else 0
        eta = rep.eta(day) if rep else None
        risk = jobs_at_risk(state, self.location, self.part, day, eta if eta is not None else day + 3)
        if raw <= 0:
            why = f"Position {ip['position']} is above min {mm.min_qty}; no order."
        elif qty <= 0:
            why = f"Position {ip['position']} is at or below min {mm.min_qty}, but the regional DC has no full pack available."
        else:
            why = (f"Position {ip['position']} <= min {mm.min_qty}. Order max {mm.max_qty} - {ip['position']} = {raw}, "
                   f"rounded to {qty} in packs of {mm.pack}" + (f", capped by DC stock {cap}" if qty < raw else "")
                   + f". Ships {rep.route_id}, ETA day {eta}.")
        return {"day": day, "params": mm.as_dict(), "position": ip, "raw_qty": raw, "qty": qty, "dc_available": cap,
                "source": rep.source if rep else None, "route": rep.route_id if rep else None, "eta_day": eta,
                "freight": rep.freight(qty) if rep and qty else 0.0, "jobs_at_risk": risk, "reason": why}

    def decide(self, state: SimState, day: int) -> list[Dispatch]:
        p = self.plan(state, day)
        self.history.append(p)
        if p["qty"] <= 0:
            return []
        rep = next(o for o in feasible_actions(state, self.location, self.part, day) if o.kind == "replenish")
        return [Dispatch(rep, self.part, self.location, p["qty"], p["reason"], label=self.name)]

    def drain_records(self) -> list[DecisionRecord]:
        out, self._records = self._records, []
        return out
