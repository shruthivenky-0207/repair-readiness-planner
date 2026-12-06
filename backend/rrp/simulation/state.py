"""Mutable simulation state.

Every unit of a part is in exactly one of four states at any time:
unreserved on hand, reserved for a job, in transit, or consumed by a
completed repair. `total_units` sums the four so tests can assert
conservation after every day.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field, replace

from rrp.domain.models import Network, RepairJob, RouteMode


@dataclass
class Shipment:
    id: str
    route_id: str
    source: str
    destination: str
    mode: RouteMode
    part: str
    qty: int
    dispatch_day: int
    eta_day: int
    freight: float
    origin: str  # "snapshot" or the action that created it
    original_eta_day: int
    received_day: int | None = None

    @property
    def in_transit(self) -> bool:
        return self.received_day is None


@dataclass
class RouteDisruption:
    route_id: str
    start_day: int
    end_day: int  # exclusive
    extra_days: int = 0
    closed: bool = False
    applied: bool = False


@dataclass
class JobState:
    job: RepairJob
    status: str = "scheduled"  # scheduled -> open -> ready -> completed
    ready_day: int | None = None
    completed_day: int | None = None
    reservation: dict[str, int] = field(default_factory=dict)
    waiting_days: int = 0


@dataclass
class Event:
    day: int
    kind: str
    location: str
    text: str
    ref: str = ""
    qty: int = 0
    part: str = ""


class SimState:
    def __init__(self, network: Network):
        self.network = network
        self.day = 0
        self.on_hand: dict[tuple[str, str], int] = defaultdict(int)
        self.reserved: dict[tuple[str, str], int] = defaultdict(int)
        self.consumed: dict[tuple[str, str], int] = defaultdict(int)
        self.shipments: list[Shipment] = []
        self.jobs: dict[str, JobState] = {}
        self.reserve_floor: dict[tuple[str, str], int] = defaultdict(int)
        self.freight_spent = 0.0
        self.events: list[Event] = []
        self.reservation_log: list[tuple[int, str, dict[str, int]]] = []
        self._ship_seq = 0
        self.route_disruptions: list[RouteDisruption] = []
        # jobs not yet booked: (booking day, job). Policies cannot see them before booking.
        self.future_jobs: list[tuple[int, RepairJob]] = []

    def planning_copy(self, day: int, lookahead: int, forecast: list[tuple[int, RepairJob]]) -> "SimState":
        """A copy holding only what a planner knows at the end of `day`.

        Kept: stock, reservations, shipments in transit with their current ETAs, booked jobs, reserve
        floors, and route conditions in force today (assumed to last through the lookahead).
        Replaced: unbooked jobs become `forecast`. Dropped: disruptions that have not started.
        """
        c = SimState(self.network)
        c.day = day
        c.on_hand = defaultdict(int, self.on_hand)
        c.reserved = defaultdict(int, self.reserved)
        c.consumed = defaultdict(int, self.consumed)
        c.shipments = [replace(s) for s in self.shipments if s.in_transit]
        c.jobs = {k: replace(js, reservation=dict(js.reservation)) for k, js in self.jobs.items() if js.status != "completed"}
        c.reserve_floor = defaultdict(int, self.reserve_floor)
        c._ship_seq = self._ship_seq
        c.route_disruptions = [RouteDisruption(d.route_id, d.start_day, day + lookahead + 1, d.extra_days, d.closed, applied=True)
                               for d in self.route_disruptions if d.start_day <= day < d.end_day]
        c.future_jobs = list(forecast)
        return c

    # ---- route state ------------------------------------------------------
    def route_extra_delay(self, route_id: str, day: int) -> int:
        return sum(d.extra_days for d in self.route_disruptions
                   if d.route_id == route_id and d.start_day <= day < d.end_day)

    def route_closed(self, route_id: str, day: int) -> bool:
        return any(d.closed for d in self.route_disruptions
                   if d.route_id == route_id and d.start_day <= day < d.end_day)

    # ---- inventory helpers ------------------------------------------------
    def add_stock(self, loc: str, part: str, qty: int) -> None:
        self.on_hand[(loc, part)] += qty

    def inbound(self, loc: str, part: str) -> list[Shipment]:
        return [s for s in self.shipments if s.in_transit and s.destination == loc and s.part == part]

    def total_units(self, part: str) -> int:
        on = sum(v for (_, p), v in self.on_hand.items() if p == part)
        res = sum(v for (_, p), v in self.reserved.items() if p == part)
        con = sum(v for (_, p), v in self.consumed.items() if p == part)
        transit = sum(s.qty for s in self.shipments if s.in_transit and s.part == part)
        return on + res + con + transit

    def next_shipment_id(self) -> str:
        self._ship_seq += 1
        return f"SIM-{self._ship_seq:04d}"

    # ---- job requirements -------------------------------------------------
    def job_part_needs(self, job: RepairJob) -> dict[str, int]:
        """Preferred part per slot (first compatible), used for commitments."""
        rt = self.network.repair_type(job.repair_type)
        need: dict[str, int] = defaultdict(int)
        for slot in rt.slots:
            need[slot.compatible[job.vehicle_group][0]] += slot.qty
        return dict(need)

    def try_reserve(self, js: JobState) -> bool:
        """Reserve the entire kit for a job in one operation, or nothing.

        Each slot takes the first compatible part with enough unreserved stock,
        accounting for units already earmarked by earlier slots of the same job.
        Only if every slot is satisfied are the units moved to reserved.
        """
        job = js.job
        rt = self.network.repair_type(job.repair_type)
        plan: dict[str, int] = defaultdict(int)
        for slot in rt.slots:
            chosen = None
            for part in slot.compatible[job.vehicle_group]:
                if self.on_hand[(job.location, part)] - plan[part] >= slot.qty:
                    chosen = part
                    break
            if chosen is None:
                return False
            plan[chosen] += slot.qty
        for part, qty in plan.items():
            self.on_hand[(job.location, part)] -= qty
            self.reserved[(job.location, part)] += qty
        js.reservation = dict(plan)
        self.reservation_log.append((self.day, job.id, dict(plan)))
        return True

    def missing_parts(self, js: JobState) -> list[str]:
        job = js.job
        rt = self.network.repair_type(job.repair_type)
        missing = []
        for slot in rt.slots:
            if not any(self.on_hand[(job.location, p)] >= slot.qty for p in slot.compatible[job.vehicle_group]):
                missing.append(slot.compatible[job.vehicle_group][0])
        return missing
