"""Synthetic repair job streams."""

from __future__ import annotations

import numpy as np

from rrp.domain.models import RepairJob
from rrp.planning.demand import DemandEstimate


def generate_jobs(est: DemandEstimate, location: str, horizon_days: int, rng: np.random.Generator,
                  repair_types: set[str] | None = None, multiplier: float | list[float] = 1.0,
                  booking_lead: int = 3, prefix: str = "J") -> list[tuple[int, RepairJob]]:
    """Poisson job arrivals per (repair type, vehicle group) and day.

    Returns (booking day, job) pairs. A job is booked `booking_lead` days before
    its requested day, so planners see a short window of scheduled work.
    `multiplier` may be a per-day list to model demand spikes.
    """
    out = []
    n = 0
    keys = sorted(k for k in est.daily_rate if repair_types is None or k[0] in repair_types)
    for day in range(horizon_days):
        m = multiplier[day] if isinstance(multiplier, list) else multiplier
        for rt, g in keys:
            for _ in range(int(rng.poisson(est.daily_rate[(rt, g)] * m))):
                n += 1
                job = RepairJob(id=f"{prefix}{n:04d}", location=location, repair_type=rt, vehicle_group=g,
                                requested_day=day, label=f"{rt} {g}")
                out.append((day - booking_lead, job))
    return out
