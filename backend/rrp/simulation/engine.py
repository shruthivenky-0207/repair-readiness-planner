"""Daily event loop.

Order of steps inside each simulated day (documented in the README):

1. Receipts: shipments whose ETA is today arrive and join unreserved on-hand.
   Route disruptions that start today push the ETA of in-transit shipments.
2. Repair completions: parts-ready jobs whose service time has elapsed consume
   their reserved units (repair completion is tracked separately from readiness).
3. Job requests: newly booked jobs become visible as scheduled; jobs whose
   requested day has come join the open backlog.
4. Reservations: open jobs, oldest request first, try to reserve their entire
   kit in one operation. A job either gets every part or none.
5. Backlog measurement: each open job past its requested day that still lacks
   a complete kit adds one tick to its internal waiting counter (used by planning
   lookaheads). Reported KPIs come from `job_metrics`, which applies the need-date
   contract: need date = requested day + 1, waiting = max(0, ready day - need date).
6. Planning: each policy sees the same snapshot and the shared feasible actions.
7. Dispatches: approved actions leave the source today, freight is charged once,
   and the shipment ETA is fixed from the route lead time plus known delays.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

from rrp.planning.feasibility import ActionOption, feasible_actions
from rrp.simulation.state import Event, JobState, SimState, Shipment


@dataclass
class Dispatch:
    option: ActionOption
    part: str
    destination: str
    qty: int
    reason: str
    label: str = ""


@dataclass
class DecisionRecord:
    day: int
    policy: str
    location: str
    part: str
    observation: dict
    options: list[dict]
    chosen: str
    qty: int
    reason: str


class Policy(Protocol):
    name: str

    def decide(self, state: SimState, day: int) -> list[Dispatch]: ...


@dataclass
class SimResult:
    frames: list[dict] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    decisions: list[DecisionRecord] = field(default_factory=list)
    state: SimState | None = None


def dispatch(state: SimState, d: Dispatch, day: int) -> Shipment | None:
    """Create a shipment after re-checking feasibility against current state."""
    if d.qty <= 0 or d.option.kind == "wait":
        return None
    live = {(o.kind, o.route_id): o for o in feasible_actions(state, d.destination, d.part, day)}
    opt = live.get((d.option.kind, d.option.route_id))
    if opt is None or not opt.available or d.qty > opt.max_qty:
        state.events.append(Event(day, "rejected", d.destination,
                                  f"Rejected {d.option.kind} of {d.qty} {d.part}: exceeds feasible {opt.max_qty if opt else 0}",
                                  part=d.part, qty=d.qty))
        return None
    route = next(r for r in state.network.routes if r.id == opt.route_id)
    freight = opt.freight(d.qty)
    state.on_hand[(opt.source, d.part)] -= d.qty
    state.freight_spent += freight
    ship = Shipment(
        id=state.next_shipment_id(), route_id=route.id, source=route.source, destination=route.destination,
        mode=route.mode, part=d.part, qty=d.qty, dispatch_day=day, eta_day=day + opt.lead_days,
        freight=freight, origin=d.option.kind, original_eta_day=day + opt.lead_days,
    )
    state.shipments.append(ship)
    src_name = state.network.location(route.source).name
    state.events.append(Event(day, "dispatch", route.source,
                              f"{d.option.kind.capitalize()}: {d.qty} x {d.part} from {src_name}, ETA day {ship.eta_day}, freight ${freight:,.0f}",
                              ref=ship.id, qty=d.qty, part=d.part))
    return ship


def _frame(state: SimState, day: int, parts_of_interest: set[str] | None) -> dict:
    net = state.network
    locs = {}
    for loc in net.locations:
        parts = {}
        for p in net.parts:
            if parts_of_interest and p.id not in parts_of_interest:
                continue
            oh, rs = state.on_hand[(loc.id, p.id)], state.reserved[(loc.id, p.id)]
            inbound = sum(s.qty for s in state.inbound(loc.id, p.id))
            if oh or rs or inbound:
                parts[p.id] = {"on_hand": oh, "reserved": rs, "inbound": inbound}
        jobs_here = [js for js in state.jobs.values() if js.job.location == loc.id]
        locs[loc.id] = {
            "parts": parts,
            "open": sum(1 for js in jobs_here if js.status == "open"),
            "waiting": sum(1 for js in jobs_here if js.status == "open" and day > js.job.requested_day),
            "ready": sum(1 for js in jobs_here if js.status == "ready"),
            "completed": sum(1 for js in jobs_here if js.status == "completed"),
            "inventory_value": round(sum(
                (state.on_hand[(loc.id, p.id)] + state.reserved[(loc.id, p.id)]) * p.unit_cost for p in net.parts), 2),
        }
    return {
        "day": day,
        "locations": locs,
        "shipments": [
            {"id": s.id, "route": s.route_id, "source": s.source, "destination": s.destination, "part": s.part,
             "qty": s.qty, "dispatch_day": s.dispatch_day, "eta_day": s.eta_day, "mode": s.mode.value,
             "delayed": s.eta_day > s.original_eta_day}
            for s in state.shipments if s.in_transit
        ],
        "jobs": {jid: {"status": js.status, "ready_day": js.ready_day} for jid, js in state.jobs.items()},
        "freight_to_date": round(state.freight_spent, 2),
    }


def run(
    state: SimState,
    horizon_days: int,
    policies: list[Policy],
    record: bool = True,
    parts_of_interest: set[str] | None = None,
    start_day: int = 0,
) -> SimResult:
    result = SimResult(state=state)
    for day in range(start_day, start_day + horizon_days):
        state.day = day
        # 1. receipts (after applying any route disruption that starts today)
        for rd in state.route_disruptions:
            if rd.start_day == day and not rd.applied:
                rd.applied = True
                for s in state.shipments:
                    if s.in_transit and s.route_id == rd.route_id and rd.extra_days:
                        s.eta_day += rd.extra_days
                        state.events.append(Event(day, "delay", s.destination,
                                                  f"{s.id} on {rd.route_id} delayed {rd.extra_days} days to day {s.eta_day}",
                                                  ref=s.id, qty=s.qty, part=s.part))
        for s in state.shipments:
            if s.in_transit and s.eta_day <= day:
                s.received_day = day
                state.on_hand[(s.destination, s.part)] += s.qty
                state.events.append(Event(day, "receipt", s.destination,
                                          f"Received {s.qty} x {s.part} ({s.id})", ref=s.id, qty=s.qty, part=s.part))
        # 2. completions
        for js in state.jobs.values():
            if js.status == "ready" and js.ready_day is not None and day >= js.ready_day + js.job.service_days:
                for part, qty in js.reservation.items():
                    state.reserved[(js.job.location, part)] -= qty
                    state.consumed[(js.job.location, part)] += qty
                js.status = "completed"
                js.completed_day = day
                state.events.append(Event(day, "complete", js.job.location, f"{js.job.id} repair completed", ref=js.job.id))
        # 3. bookings become visible as scheduled jobs, then due jobs open
        if state.future_jobs:
            booked = [j for b, j in state.future_jobs if b <= day]
            state.future_jobs = [(b, j) for b, j in state.future_jobs if b > day]
            for job in booked:
                state.jobs[job.id] = JobState(job=job)
        for js in state.jobs.values():
            if js.status == "scheduled" and js.job.requested_day <= day:
                js.status = "open"
                state.events.append(Event(day, "request", js.job.location, f"{js.job.id} requested", ref=js.job.id))
        # 4. reservations, oldest request first
        open_jobs = sorted((js for js in state.jobs.values() if js.status == "open"),
                           key=lambda j: (j.job.requested_day, j.job.id))
        for js in open_jobs:
            if state.try_reserve(js):
                js.status = "ready"
                js.ready_day = day
                state.events.append(Event(day, "ready", js.job.location, f"{js.job.id} parts-ready", ref=js.job.id))
        # 5. backlog measurement
        for js in state.jobs.values():
            if js.status == "open" and day > js.job.requested_day:
                js.waiting_days += 1
        # 6-7. planning and dispatch
        for pol in policies:
            for d in pol.decide(state, day):
                dispatch(state, d, day)
            if hasattr(pol, "drain_records"):
                result.decisions.extend(pol.drain_records())
        if record:
            result.frames.append(_frame(state, day, parts_of_interest))
    result.events = state.events
    return result


def need_day(job) -> int:
    """A job's need date: the day after it is requested (one day to pull parts is on time)."""
    return job.requested_day + 1


def waiting_days_through(ready_day: int | None, need: int, cutoff: int) -> int:
    """Elapsed days past the need date while the kit is incomplete, observed through the close of `cutoff`.

    A job ready on day r accrues max(0, r - need). A job still missing parts at the cutoff accrues
    max(0, cutoff - need) and is also reported as overdue. A job due on the cutoff day accrues 0.
    """
    end = cutoff if ready_day is None or ready_day > cutoff else ready_day
    return max(0, end - need)


def job_metrics(state: SimState, location: str, horizon_end: int) -> dict:
    """KPIs for jobs at one location over days 0 to `horizon_end - 1` (the cutoff is the close of the last day).

    - jobs: jobs requested in the window
    - jobs_due: jobs whose need date is on or before the cutoff (the on-time denominator; unresolved jobs included)
    - on_time_jobs: due jobs parts-ready on or before their own need date
    - parts_ready_rate: on_time_jobs / jobs_due, or None when no jobs are due
    - job_days_waiting: sum of waiting_days_through over due jobs
    - overdue_at_close: due jobs without a complete kit at the closing snapshot of the cutoff day
    - unresolved_backlog: jobs still missing parts at the cutoff, including ones not yet due
    """
    cutoff = horizon_end - 1
    jobs = [js for js in state.jobs.values() if js.job.location == location and js.job.requested_day < horizon_end]
    due = [js for js in jobs if need_day(js.job) <= cutoff]
    on_time = [js for js in due if js.ready_day is not None and js.ready_day <= need_day(js.job)]
    missing = lambda js: js.ready_day is None or js.ready_day > cutoff  # noqa: E731
    return {
        "jobs": len(jobs),
        "jobs_due": len(due),
        "on_time_jobs": len(on_time),
        "job_days_waiting": sum(waiting_days_through(js.ready_day, need_day(js.job), cutoff) for js in due),
        "parts_ready_rate": round(len(on_time) / len(due), 4) if due else None,
        "overdue_at_close": sum(1 for js in due if missing(js)),
        "unresolved_backlog": sum(1 for js in jobs if missing(js)),
        "cutoff_day": cutoff,
    }


def location_inventory_value(state: SimState, location: str) -> float:
    return round(sum((state.on_hand[(location, p.id)] + state.reserved[(location, p.id)]) * p.unit_cost
                     for p in state.network.parts), 2)


def new_job_state(job) -> JobState:
    return JobState(job=job)
