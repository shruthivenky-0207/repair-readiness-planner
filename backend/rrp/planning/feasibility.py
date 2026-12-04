"""Shared action feasibility.

Every policy (scripted walkthrough options, min/max, rule-based recovery,
Q-learning) gets its candidate actions from `feasible_actions`, so they all
see the same route availability, source inventory, donor commitments, and
protected reserve.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from rrp.domain.models import LocationKind, RouteMode
from rrp.simulation.state import SimState

DEFAULT_COMMITMENT_WINDOW = 14


@dataclass
class Commitment:
    job_id: str
    requested_day: int
    qty: int
    label: str = ""


@dataclass
class TransferCapacity:
    donor: str
    part: str
    unreserved_on_hand: int
    already_reserved: int
    commitments: list[Commitment]
    committed_qty: int
    protected_qty: int
    feasible_qty: int
    window_end_day: int

    def formula(self) -> str:
        return (
            f"{self.unreserved_on_hand} unreserved on hand - {self.committed_qty} committed to "
            f"scheduled jobs - {self.protected_qty} protected reserve = {self.feasible_qty} transferable"
        )


def transfer_capacity(
    state: SimState, donor: str, part: str, day: int, window_days: int = DEFAULT_COMMITMENT_WINDOW
) -> TransferCapacity:
    """Units a donor can release without starving its own scheduled work.

    Reserved units already belong to donor jobs and are excluded from
    on-hand. Donor jobs that are scheduled or open but not yet parts-ready
    within the window are commitments. Donor inbound receipts are not
    counted because they can slip too.
    """
    unreserved = state.on_hand[(donor, part)]
    window_end = day + window_days
    commitments = []
    for js in state.jobs.values():
        if js.job.location != donor or js.status not in ("scheduled", "open"):
            continue
        if js.job.requested_day > window_end:
            continue
        qty = state.job_part_needs(js.job).get(part, 0)
        if qty:
            commitments.append(Commitment(js.job.id, js.job.requested_day, qty, js.job.label))
    commitments.sort(key=lambda c: (c.requested_day, c.job_id))
    committed = sum(c.qty for c in commitments)
    protected = state.reserve_floor[(donor, part)]
    feasible = max(0, unreserved - committed - protected)
    return TransferCapacity(
        donor=donor,
        part=part,
        unreserved_on_hand=unreserved,
        already_reserved=state.reserved[(donor, part)],
        commitments=commitments,
        committed_qty=committed,
        protected_qty=protected,
        feasible_qty=feasible,
        window_end_day=window_end,
    )


def current_shortfall(state: SimState, loc: str, part: str, day: int) -> int:
    """Units of `part` needed by due, not-yet-ready jobs at `loc` beyond unreserved stock."""
    need = 0
    for js in state.jobs.values():
        if js.job.location == loc and js.status == "open" and js.job.requested_day <= day:
            need += state.job_part_needs(js.job).get(part, 0)
    return max(0, need - state.on_hand[(loc, part)])


def shortfall_until(state: SimState, loc: str, part: str, until_day: int) -> int:
    """Units of `part` that would complete kits for jobs requested before `until_day`.

    Used to size a recovery shipment. Jobs are taken oldest first, and a job counts only
    if its other kit parts are available in unreserved stock: sending a mounting kit to a
    job that also lacks an actuator unblocks nothing.
    """
    pool = {p.id: state.on_hand[(loc, p.id)] for p in state.network.parts}
    jobs = sorted((js for js in state.jobs.values()
                   if js.job.location == loc and js.status in ("open", "scheduled") and js.job.requested_day < until_day),
                  key=lambda j: (j.job.requested_day, j.job.id))
    need = 0
    for js in jobs:
        needs = state.job_part_needs(js.job)
        if part not in needs:
            continue
        companions = {p: q for p, q in needs.items() if p != part}
        if any(pool[p] < q for p, q in companions.items()):
            continue
        for p, q in companions.items():
            pool[p] -= q
        need += needs[part]
    return max(0, need - state.on_hand[(loc, part)])


@dataclass
class ActionOption:
    kind: str  # wait | replenish | transfer | expedite
    source: str | None
    route_id: str | None
    max_qty: int
    lead_days: int
    freight_fixed: float
    freight_per_unit: float
    pack_size: int = 1
    available: bool = True
    reason: str = ""
    capacity: TransferCapacity | None = field(default=None, repr=False)

    def freight(self, qty: int) -> float:
        return 0.0 if qty <= 0 else self.freight_fixed + self.freight_per_unit * qty

    def eta(self, day: int) -> int:
        return day + self.lead_days


def feasible_actions(
    state: SimState, loc: str, part: str, day: int, window_days: int = DEFAULT_COMMITMENT_WINDOW
) -> list[ActionOption]:
    net = state.network
    pack = net.part(part).pack_size
    options = [ActionOption("wait", None, None, 0, 0, 0.0, 0.0, pack, True, "No new shipment")]
    for route in net.routes:
        if route.destination != loc:
            continue
        src = net.location(route.source)
        lead = route.lead_days + state.route_extra_delay(route.id, day)
        closed = state.route_closed(route.id, day)
        if route.mode in (RouteMode.STANDARD, RouteMode.EXPEDITE) and src.kind == LocationKind.REGIONAL_DC:
            avail = state.on_hand[(src.id, part)]
            kind = "replenish" if route.mode == RouteMode.STANDARD else "expedite"
            ok = avail > 0 and not closed
            reason = "route closed" if closed else (f"{avail} available at {src.name}" if avail else "source empty")
            options.append(ActionOption(kind, src.id, route.id, avail, lead, route.freight_fixed,
                                        route.freight_per_unit, pack, ok, reason))
        elif route.mode == RouteMode.TRANSFER:
            cap = transfer_capacity(state, src.id, part, day, window_days)
            ok = cap.feasible_qty > 0 and not closed
            reason = "route closed" if closed else cap.formula()
            options.append(ActionOption("transfer", src.id, route.id, cap.feasible_qty, lead,
                                        route.freight_fixed, route.freight_per_unit, 1, ok, reason, cap))
    return options


def round_to_pack(qty: int, pack: int, cap: int | None = None) -> int:
    """Round a positive quantity up to whole packs, then down if it exceeds the source cap."""
    if qty <= 0:
        return 0
    rounded = -(-qty // pack) * pack
    if cap is not None and rounded > cap:
        rounded = (cap // pack) * pack
    return rounded
