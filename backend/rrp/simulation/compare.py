"""Side-by-side comparison of two recorded runs of the same scenario.

Both runs must come from the same seed (or the same interview inputs), so
every difference in the series below is caused by the decisions alone.
"""

from __future__ import annotations

MARKER_KINDS = ("delay", "dispatch", "receipt", "ready")


def location_series(frames: list[dict], location: str, part: str) -> list[dict]:
    """Per-day state at one location, read from recorded frames.

    `waiting` is the overdue count at the day's closing snapshot: jobs past their need date
    (the day after the request) without a complete kit.
    `job_days` is waiting job-days accrued through the close of that day. A job overdue at the close
    of day d-1 adds one job-day on day d, so a job due today and still missing parts at close is
    overdue with zero elapsed days, and a job ready on day r accrues r - need in total. The last
    value equals `job_metrics(...)["job_days_waiting"]`.
    """
    out, cum, prev_overdue = [], 0, 0
    for f in frames:
        loc = f["locations"].get(location, {})
        p = loc.get("parts", {}).get(part, {"on_hand": 0, "reserved": 0, "inbound": 0})
        waiting = loc.get("waiting", 0)
        cum += prev_overdue
        prev_overdue = waiting
        out.append({
            "day": f["day"],
            "parts_ready": loc.get("ready", 0) + loc.get("completed", 0),
            "open": loc.get("open", 0),
            "waiting": waiting,
            "job_days": cum,
            "freight": f.get("freight_to_date", 0.0),
            "on_hand": p["on_hand"],
            "reserved": p["reserved"],
            "inbound": p["inbound"],
        })
    return out


def decision_key(d: dict) -> tuple[str, str]:
    return d.get("chosen", "wait"), d.get("detail", "") or ""


def difference_days(dec_a: list[dict], dec_b: list[dict]) -> list[int]:
    by_b = {d["day"]: d for d in dec_b}
    days = []
    for d in dec_a:
        other = by_b.get(d["day"])
        if other is not None and decision_key(d) != decision_key(other):
            days.append(d["day"])
    return days


def window_outcome(series: list[dict], day: int, window: int) -> dict:
    """What happened from the start of `day` (before its decision) through the end of `day + window`."""
    start = series[day - 1] if day > 0 else {"parts_ready": 0, "job_days": 0, "freight": 0.0}
    end = series[min(day + window, len(series) - 1)]
    return {
        "through_day": end["day"],
        "parts_ready_added": end["parts_ready"] - start["parts_ready"],
        "job_days_added": end["job_days"] - start["job_days"],
        "freight_added": round(end["freight"] - start["freight"], 2),
        "waiting_at_end": end["waiting"],
    }


def markers(events: list[dict], location: str, part: str) -> list[dict]:
    out = []
    for e in events:
        if e["kind"] not in MARKER_KINDS:
            continue
        if e["kind"] == "ready" and e["location"] != location:
            continue
        if e["kind"] != "ready" and e.get("part") not in (part, None, ""):
            continue
        out.append({"day": e["day"], "kind": e["kind"], "location": e["location"], "text": e["text"],
                    "qty": e.get("qty", 0)})
    return out


def difference_detail(a: dict, b: dict, sa: list[dict], sb: list[dict], d: int, window: int) -> dict:
    da = next(x for x in a["decisions"] if x["day"] == d)
    db = next(x for x in b["decisions"] if x["day"] == d)
    return {
        "day": d,
        "a": {**da, "outcome": window_outcome(sa, d, window), "state_at_day": sa[d]},
        "b": {**db, "outcome": window_outcome(sb, d, window), "state_at_day": sb[d]},
        "window_days": window,
    }


def compare_runs(a: dict, b: dict, location: str, part: str, window: int = 7, job_day_cost: float = 15.0) -> dict:
    """`a` and `b` carry `frames`, `decisions`, and optionally `events`."""
    sa = location_series(a["frames"], location, part)
    sb = location_series(b["frames"], location, part)
    days = difference_days(a["decisions"], b["decisions"])
    first = difference_detail(a, b, sa, sb, days[0], window) if days else None
    # Waiting first diverges on `divergence_day`. The last decision difference on or before it is
    # the decision that put the two runs on different paths. Without a waiting divergence, use the
    # difference whose window costs (at the run's job-day cost) differ most.
    divergence_day = next((x["day"] for x, y in zip(sa, sb) if x["job_days"] != y["job_days"]), None)
    decisive = None
    if days:
        before = [d for d in days if divergence_day is not None and d <= divergence_day]
        if before:
            decisive = before[-1]
        else:
            def gap(d: int) -> float:
                oa, ob = window_outcome(sa, d, window), window_outcome(sb, d, window)
                return abs(job_day_cost * (oa["job_days_added"] - ob["job_days_added"])
                           + (oa["freight_added"] - ob["freight_added"]))
            decisive = max(days, key=lambda d: (gap(d), -d))
    end_a, end_b = sa[-1], sb[-1]
    return {
        "difference_days": days,
        "first_difference": first,
        "waiting_divergence_day": divergence_day,
        "decisive_difference": difference_detail(a, b, sa, sb, decisive, window) if decisive is not None else None,
        "details": {str(d): difference_detail(a, b, sa, sb, d, window) for d in days},
        "series": {"a": sa, "b": sb},
        "markers": {"a": markers(a.get("events", []), location, part), "b": markers(b.get("events", []), location, part)},
        "totals": {
            "a": {"job_days": end_a["job_days"], "freight": end_a["freight"], "parts_ready": end_a["parts_ready"]},
            "b": {"job_days": end_b["job_days"], "freight": end_b["freight"], "parts_ready": end_b["parts_ready"]},
        },
    }
