"""Benchmark episodes for one critical kit at the new center.

Every policy runs the same daily simulator on the same seeded scenario:
identical starting stock, job stream, route delays, demand spikes, and donor
schedule changes. Policies differ only in how they pick among the shared
feasible actions each day.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field

import numpy as np

from rrp.data.fixtures import load_network
from rrp.domain.models import RepairJob
from rrp.planning.demand import estimate_repair_demand
from rrp.planning.feasibility import feasible_actions, shortfall_until, transfer_capacity
from rrp.simulation.state import RouteDisruption, SimState

FOCUS = "SC-PRR"
DONOR = "SC-CDH"
DC = "DC-TRN"
PART = "KIT-DR"
ROUTE_STD = "R-TRN-PRR-STD"
DONOR_ROUTE_STD = "R-TRN-CDH-STD"
HORIZON = 60
AMPLE = 999  # actuators are held ample so the experiment isolates the mounting kit decision


@dataclass(frozen=True)
class RewardWeights:
    job_day: float = 15.0
    freight: float = 1.0
    holding_per_kit_day: float = 0.25
    donor_job_day: float = 15.0


@dataclass
class ScenarioSpec:
    seed: int
    horizon: int = HORIZON
    focus_rate: float = 0.38
    donor_rate: float = 0.28
    spike: tuple[int, int, float] | None = None  # start, end (exclusive), multiplier
    route_delay: tuple[int, int, int] | None = None  # start, end, extra days
    donor_change: tuple[int, int] | None = None  # day, extra donor jobs booked that day
    start_kits: int = 4
    donor_kits: int = 8
    dataset: str = "synthetic"
    series: str | None = None       # external dataset series name
    start_month: int | None = None  # external dataset month index of day 0
    profile: list[float] | None = None  # external: daily demand multiplier, from the scaled monthly series

    @property
    def conditions(self) -> list[str]:
        out = []
        if self.route_delay:
            out.append("route delay")
        if self.spike or (self.profile and max(self.profile) >= 2.0):
            out.append("demand spike")
        if self.donor_change:
            out.append("donor change")
        return out or ["no disruption"]

    def as_dict(self) -> dict:
        d = {**asdict(self), "conditions": self.conditions}
        if self.profile:
            d["profile_monthly"] = [round(self.profile[i], 3) for i in range(0, len(self.profile), 30)]
            d.pop("profile")
        return d

    def demand_multiplier(self, day: int) -> float:
        if self.profile is not None:
            return self.profile[day]
        return self.spike[2] if self.spike and self.spike[0] <= day < self.spike[1] else 1.0


HELD_OUT_SEED_START = 50_000
DATASETS = ("synthetic", "external")


def make_spec(seed: int, dataset: str = "synthetic") -> ScenarioSpec:
    """One scenario per seed. Disruptions use the same generator for both datasets. The synthetic
    dataset adds demand spikes; the external dataset takes its demand level month by month from a
    scaled car parts sales series: training seeds draw months from the training period, held-out
    seeds from the held-out period."""
    rng = np.random.default_rng(seed)
    est = estimate_repair_demand()
    # the new center ramps up: door demand 1.6x the opening estimate
    focus_rate = est.jobs_per_day("RT-DOOR") * 1.6
    spike = route = donor = None
    if rng.random() < 0.5:
        s = int(rng.integers(5, 40))
        spike = (s, s + int(rng.integers(7, 15)), float(rng.choice([2.0, 2.5, 3.0])))
    if rng.random() < 0.6:
        s = int(rng.integers(3, 45))
        route = (s, s + int(rng.integers(6, 15)), int(rng.integers(4, 10)))
    if rng.random() < 0.4:
        donor = (int(rng.integers(3, 50)), int(rng.integers(2, 5)))
    if dataset == "synthetic":
        return ScenarioSpec(seed=seed, focus_rate=round(focus_rate, 4), spike=spike, route_delay=route, donor_change=donor)
    if dataset != "external":
        raise ValueError(f"unknown dataset {dataset}")
    from rrp.data.external import load_patterns

    pat = load_patterns()
    ser = pat["series"][int(rng.integers(0, len(pat["series"])))]
    months_per_episode = -(-HORIZON // 30)
    lo, hi = pat["split"]["held_out_months"] if seed >= HELD_OUT_SEED_START else pat["split"]["train_months"]
    start = int(rng.integers(lo - 1, hi - months_per_episode + 1))  # zero-based month index
    profile = [ser["values"][start + d // 30] / ser["train_mean"] for d in range(HORIZON)]
    return ScenarioSpec(seed=seed, focus_rate=round(focus_rate, 4), route_delay=route, donor_change=donor,
                        dataset="external", series=ser["name"], start_month=start, profile=profile)


def build_episode(spec: ScenarioSpec) -> SimState:
    net = load_network()
    st = SimState(net)
    st.add_stock(FOCUS, PART, spec.start_kits)
    st.add_stock(FOCUS, "ACT-DR", AMPLE)
    st.add_stock(DONOR, PART, spec.donor_kits)
    st.add_stock(DONOR, "ACT-DR", AMPLE)
    st.add_stock(DC, PART, 2000)
    st.reserve_floor[(DONOR, PART)] = 1
    if spec.route_delay:
        s, e, extra = spec.route_delay
        st.route_disruptions.append(RouteDisruption(ROUTE_STD, s, e, extra_days=extra))
    rng = np.random.default_rng(spec.seed + 7919)
    n = 0
    for day in range(spec.horizon):
        mult = spec.demand_multiplier(day)
        for _ in range(int(rng.poisson(spec.focus_rate * mult))):
            n += 1
            g = "V-SED" if rng.random() < 0.55 else "V-XOV"
            st.future_jobs.append((day - 2, RepairJob(id=f"P{n:03d}", location=FOCUS, repair_type="RT-DOOR",
                                                       vehicle_group=g, requested_day=day)))
        for _ in range(int(rng.poisson(spec.donor_rate))):
            n += 1
            st.future_jobs.append((day - 4, RepairJob(id=f"D{n:03d}", location=DONOR, repair_type="RT-DOOR",
                                                       vehicle_group="V-SED", requested_day=day)))
    if spec.donor_change:
        day, extra = spec.donor_change
        for i in range(extra):
            n += 1
            st.future_jobs.append((day, RepairJob(id=f"DX{n:03d}", location=DONOR, repair_type="RT-DOOR",
                                                   vehicle_group="V-XOV", requested_day=min(day + 2 + i, spec.horizon - 1),
                                                   label="Donor schedule change")))
    return st


@dataclass
class Observation:
    """Decision-time information given to every policy."""

    day: int
    unreserved: int
    inbound: int
    backorder: int
    position: int
    overdue_jobs: int
    days_to_next_receipt: int | None
    regime: str
    donor_feasible: int
    quoted_lead: int
    recent_demand: list[int] = field(default_factory=list)
    need_before_receipt: int = 0


def observe(st: SimState, day: int, spec: ScenarioSpec) -> Observation:
    inbound = st.inbound(FOCUS, PART)
    backorder = sum(st.job_part_needs(js.job).get(PART, 0) for js in st.jobs.values()
                    if js.job.location == FOCUS and js.status == "open" and js.job.requested_day <= day)
    overdue = sum(1 for js in st.jobs.values()
                  if js.job.location == FOCUS and js.status == "open" and day > js.job.requested_day)
    nxt = min((s.eta_day for s in inbound), default=None)
    # demand regime is read from observed bookings, never from the scenario generator
    last7 = sum(1 for js in st.jobs.values() if js.job.location == FOCUS and day - 7 < js.job.requested_day <= day)
    spike_on = last7 >= max(3, 1.8 * 7 * spec.focus_rate)
    recent = [0] * 14
    for js in st.jobs.values():
        r = js.job.requested_day
        if js.job.location == FOCUS and day - 14 < r <= day:
            recent[r - (day - 13)] += 1
    opts = {o.kind: o for o in feasible_actions(st, FOCUS, PART, day)}
    xfer = next((o for o in feasible_actions(st, FOCUS, PART, day) if o.kind == "transfer" and o.source == DONOR), None)
    until = nxt if nxt is not None else day + opts["replenish"].lead_days + 1
    return Observation(
        day=day, unreserved=st.on_hand[(FOCUS, PART)], inbound=sum(s.qty for s in inbound), backorder=backorder,
        position=st.on_hand[(FOCUS, PART)] + sum(s.qty for s in inbound) - backorder, overdue_jobs=overdue,
        days_to_next_receipt=None if nxt is None else nxt - day, regime="spike" if spike_on else "normal",
        donor_feasible=xfer.max_qty if xfer and xfer.available else 0, quoted_lead=opts["replenish"].lead_days,
        recent_demand=recent, need_before_receipt=shortfall_until(st, FOCUS, PART, until),
    )


def donor_capacity(st: SimState, day: int) -> int:
    return transfer_capacity(st, DONOR, PART, day).feasible_qty


def poisson_mu_sigma(rate: float) -> tuple[float, float]:
    return rate, math.sqrt(rate)
