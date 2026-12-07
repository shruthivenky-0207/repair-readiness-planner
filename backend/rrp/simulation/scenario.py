"""Disruption scenario evaluation: wait, transfer, and expedite from one snapshot.

Each option is simulated from an identical initial state and identical job
stream. Only the day-0 recovery action differs. All outputs (jobs unblocked,
job-days avoided, freight, donor capacity, ranking) are derived here.
"""

from __future__ import annotations

from dataclasses import dataclass

from rrp.data.fixtures import InterviewScenarioConfig, load_interview_config, load_network
from rrp.domain.models import Network
from rrp.planning.feasibility import feasible_actions, shortfall_until, transfer_capacity
from rrp.simulation.compare import location_series, markers
from rrp.simulation.engine import Dispatch, job_metrics, location_inventory_value, need_day, run, waiting_days_through
from rrp.simulation.state import JobState, RouteDisruption, SimState, Shipment

RANKING_RULE = (
    "Score = freight + job-day cost x (job-days waiting at the new center + donor shortage job-days). "
    "Lowest score wins; ties go to lower freight. A higher-freight option is justified only when "
    "the waiting it removes, valued at the job-day cost, exceeds its extra freight."
)


@dataclass
class ScenarioInputs:
    delay_days: int = 5
    donor_extra_job: bool = False
    job_day_cost: float | None = None
    demand_extra_jobs: int = 0
    # recovery lead times in days; None keeps the network route's lead time. Only slower than the network
    # route is allowed, because the network lead is the fastest the carrier quotes.
    transfer_lead_days: int | None = None
    expedite_lead_days: int | None = None


def _lead_overrides(cfg: InterviewScenarioConfig, net: Network, inputs: ScenarioInputs) -> dict[str, int]:
    """Extra days per recovery route, from the requested lead times."""
    out: dict[str, int] = {}
    for o in cfg.options:
        if not o.route:
            continue
        route = next(r for r in net.routes if r.id == o.route)
        want = inputs.transfer_lead_days if o.id == "transfer" else inputs.expedite_lead_days if o.id == "expedite" else None
        if want is not None:
            if want < route.lead_days:
                raise ValueError(f"{o.id} lead time {want} is faster than the route's {route.lead_days} days")
            if want > route.lead_days:
                out[route.id] = want - route.lead_days
    return out


def build_state(cfg: InterviewScenarioConfig, net: Network, inputs: ScenarioInputs) -> SimState:
    state = SimState(net)
    for rec in cfg.inventory:
        state.add_stock(rec.location, rec.part, rec.on_hand)
    for r in cfg.reserves:
        state.reserve_floor[(r.location, r.part)] = r.protected_qty
    for s in cfg.shipments:
        route = next(r for r in net.routes if r.id == s.route)
        eta = s.eta_day
        if s.id == cfg.disruption.shipment_id:
            eta += inputs.delay_days
        ship = Shipment(id=s.id, route_id=route.id, source=route.source, destination=route.destination,
                        mode=route.mode, part=s.part, qty=s.qty, dispatch_day=s.dispatch_day, eta_day=eta,
                        freight=0.0, origin="snapshot", original_eta_day=s.eta_day)
        state.shipments.append(ship)
    jobs = list(cfg.jobs)
    if inputs.donor_extra_job:
        jobs.append(cfg.donor_extra_job)
    for i in range(inputs.demand_extra_jobs):
        base = cfg.jobs[0]
        jobs.append(base.model_copy(update={"id": f"PRR-X{i + 1}", "requested_day": 1, "label": "Demand spike job"}))
    for job in jobs:
        state.jobs[job.id] = JobState(job=job)
    for route_id, extra in _lead_overrides(cfg, net, inputs).items():
        state.route_disruptions.append(RouteDisruption(route_id, 0, cfg.horizon_days + 30, extra_days=extra))
    return state


class ScriptedOption:
    """Takes one recovery action on day 0, sized to the shortfall and capped by feasibility."""

    def __init__(self, option_id: str, route_id: str | None, location: str, part: str):
        self.name = option_id
        self.route_id = route_id
        self.location = location
        self.part = part
        self.planned: dict | None = None

    def decide(self, state: SimState, day: int) -> list[Dispatch]:
        if day != 0 or self.name == "wait":
            return []
        opts = feasible_actions(state, self.location, self.part, day)
        opt = next(o for o in opts if o.route_id == self.route_id)
        # cover every job that would otherwise wait for the next scheduled receipt
        receipts = [sh.eta_day for sh in state.inbound(self.location, self.part)]
        until = min(receipts) if receipts else day + 30
        shortfall = shortfall_until(state, self.location, self.part, until)
        qty = min(shortfall, opt.max_qty) if opt.available else 0
        self.planned = {"kind": opt.kind, "shortfall": shortfall, "max_qty": opt.max_qty, "qty": qty,
                        "eta_day": opt.eta(day), "freight": opt.freight(qty), "source": opt.source,
                        "route": opt.route_id, "lead_days": opt.lead_days, "reason": opt.reason}
        if qty <= 0:
            return []
        return [Dispatch(opt, self.part, self.location, qty, f"day-0 {opt.kind}")]


def _lead_of(cfg: InterviewScenarioConfig, net: Network, option_id: str, want: int | None) -> int:
    o = next(o for o in cfg.options if o.id == option_id)
    return want if want is not None else next(r.lead_days for r in net.routes if r.id == o.route)


def _event_dict(e) -> dict:
    return {"day": e.day, "kind": e.kind, "location": e.location, "text": e.text, "ref": e.ref,
            "qty": e.qty, "part": e.part}


def evaluate_interview(inputs: ScenarioInputs, cfg: InterviewScenarioConfig | None = None) -> dict:
    cfg = cfg or load_interview_config()
    net = load_network()
    job_day_cost = cfg.job_day_cost if inputs.job_day_cost is None else inputs.job_day_cost
    horizon = cfg.horizon_days
    parts = {cfg.focus_part, "ACT-DR"}

    snap = build_state(cfg, net, inputs)
    cap = transfer_capacity(snap, cfg.donor_location, cfg.focus_part, 0)
    delayed = next(s for s in snap.shipments if s.id == cfg.disruption.shipment_id)

    results = {}
    for opt in cfg.options:
        state = build_state(cfg, net, inputs)
        pol = ScriptedOption(opt.id, opt.route, cfg.focus_location, cfg.focus_part)
        sim = run(state, horizon, [pol], record=True, parts_of_interest=parts)
        focus = job_metrics(state, cfg.focus_location, horizon)
        donor = job_metrics(state, cfg.donor_location, horizon)
        action = pol.planned or {"kind": "wait", "qty": 0, "freight": 0.0, "eta_day": None, "source": None,
                                 "route": None, "shortfall": shortfall_until(snap, cfg.focus_location, cfg.focus_part, delayed.eta_day),
                                 "max_qty": 0, "lead_days": 0, "reason": "No new shipment"}
        freight = round(state.freight_spent, 2)
        results[opt.id] = {
            "id": opt.id,
            "label": opt.label,
            "action": action,
            "metrics": {
                "freight": freight,
                "job_days_waiting": focus["job_days_waiting"],
                "parts_ready_rate": focus["parts_ready_rate"],
                "jobs_due": focus["jobs_due"],
                "on_time_jobs": focus["on_time_jobs"],
                "overdue_at_close": focus["overdue_at_close"],
                "unresolved_backlog": focus["unresolved_backlog"],
                "donor_shortage_job_days": donor["job_days_waiting"],
                "donor_jobs": donor["jobs"],
                "focus_inventory_value_end": location_inventory_value(state, cfg.focus_location),
                "focus_kits_on_hand_end": state.on_hand[(cfg.focus_location, cfg.focus_part)]
                + state.reserved[(cfg.focus_location, cfg.focus_part)],
            },
            "score": None,  # set below from freight added over Wait
            "score_breakdown": None,
            "jobs": [
                {"id": js.job.id, "location": js.job.location, "label": js.job.label,
                 "requested_day": js.job.requested_day, "need_day": need_day(js.job), "ready_day": js.ready_day,
                 "completed_day": js.completed_day,
                 "waiting_days": waiting_days_through(js.ready_day, need_day(js.job), horizon - 1),
                 "reservation": js.reservation}
                for js in state.jobs.values()
            ],
            "frames": sim.frames,
            "events": [_event_dict(e) for e in sim.events],
            "series": location_series(sim.frames, cfg.focus_location, cfg.focus_part),
            "donor_series": location_series(sim.frames, cfg.donor_location, cfg.focus_part),
            "markers": markers([_event_dict(e) for e in sim.events], cfg.focus_location, cfg.focus_part),
            "donor_kits_after_day0": _kits(sim.frames[0], cfg.donor_location, cfg.focus_part),
        }

    wait = results["wait"]
    menu = [{"action": r["id"], "feasible": r["id"] == "wait" or r["action"]["qty"] > 0,
             "detail": "" if r["id"] == "wait" else f"{r['action']['kind']} {r['action']['qty']}",
             "freight": r["metrics"]["freight"]} for r in results.values()]
    for r in results.values():
        # modeled decision cost = freight added over Wait + penalty x (Prairie Ridge + Cedar Hollow waiting job-days)
        added = round(r["metrics"]["freight"] - wait["metrics"]["freight"], 2)
        jd = r["metrics"]["job_days_waiting"] + r["metrics"]["donor_shortage_job_days"]
        r["incremental_freight_vs_wait"] = added
        r["score"] = round(added + job_day_cost * jd, 2)
        r["score_breakdown"] = {"freight": added, "job_day_cost": job_day_cost, "job_days": jd,
                                "focus_job_days": r["metrics"]["job_days_waiting"],
                                "donor_job_days": r["metrics"]["donor_shortage_job_days"],
                                "penalty": round(job_day_cost * jd, 2)}
        bd = r["score_breakdown"]
        r["score_arithmetic"] = f"{_num(bd['freight'])} + {_num(bd['job_day_cost'])} x {bd['job_days']} = {_num(r['score'])}"
        r["donor_job_days_added_vs_wait"] = r["metrics"]["donor_shortage_job_days"] - wait["metrics"]["donor_shortage_job_days"]
        a = r["action"]
        r["decisions"] = [{"day": 0, "chosen": r["id"], "detail": "" if r["id"] == "wait" else f"{a['kind']} {a['qty']}",
                           "reason": (f"{a['qty']} kits = min(shortfall {a['shortfall']}, feasible {a['max_qty']})"
                                      if r["id"] != "wait" else f"no shipment; {a['shortfall']} kits short until day {delayed.eta_day}"),
                           "menu": menu,
                           "obs": {"kits_on_hand": snap.on_hand[(cfg.focus_location, cfg.focus_part)],
                                   "jobs_waiting_for_kits": a["shortfall"],
                                   "donor_feasible": cap.feasible_qty,
                                   "delayed_shipment_eta": delayed.eta_day}}]
    # A job unresolved under Wait at the cutoff counts as later than any ready day inside the run;
    # a job unresolved under both is not counted as sooner.
    wait_ready = {j["id"]: j["ready_day"] for j in wait["jobs"]}
    for res in results.values():
        res["donor_jobs_delayed_vs_wait"] = [
            j["id"] for j in res["jobs"] if j["location"] == cfg.donor_location
            and (j["ready_day"] if j["ready_day"] is not None else horizon) > (wait_ready[j["id"]] if wait_ready[j["id"]] is not None else horizon)]
        earlier = [j["id"] for j in res["jobs"]
                   if j["location"] == cfg.focus_location and j["ready_day"] is not None
                   and (wait_ready[j["id"]] is None or j["ready_day"] < wait_ready[j["id"]])]
        res["jobs_ready_earlier"] = earlier
        res["jobs_ready_earlier_count"] = len(earlier)
        res["job_days_avoided"] = wait["metrics"]["job_days_waiting"] - res["metrics"]["job_days_waiting"]

    order = sorted(results.values(), key=lambda r: (r["score"], r["metrics"]["freight"]))
    best = order[0]
    pairwise = _pairwise(results)
    # scores are rounded to cents, so options within half a cent of the best are a tie
    tied = [r["id"] for r in order if abs(r["score"] - best["score"]) < 0.005]
    reason = _recommendation_reason(best, results, pairwise, job_day_cost, tied)

    change = None
    if inputs.donor_extra_job:
        base_inputs = ScenarioInputs(delay_days=inputs.delay_days, donor_extra_job=False,
                                     job_day_cost=inputs.job_day_cost, demand_extra_jobs=inputs.demand_extra_jobs,
                                     transfer_lead_days=inputs.transfer_lead_days,
                                     expedite_lead_days=inputs.expedite_lead_days)
        before = transfer_capacity(build_state(cfg, net, base_inputs), cfg.donor_location, cfg.focus_part, 0)
        prior = evaluate_interview(base_inputs, cfg)
        change = {"before_qty": before.feasible_qty, "after_qty": cap.feasible_qty,
                  "before_committed": before.committed_qty, "after_committed": cap.committed_qty,
                  "added_job": cfg.donor_extra_job.id, "added_job_day": cfg.donor_extra_job.requested_day,
                  "before_recommended": prior["ranking"]["recommended"],
                  "after_recommended": best["id"],
                  "before": {o["id"]: {"qty": o["action"]["qty"], "job_days": o["metrics"]["job_days_waiting"],
                                       "freight": o["metrics"]["freight"], "score": o["score"],
                                       "score_arithmetic": o["score_arithmetic"]} for o in prior["options"]},
                  "before_break_even": (prior["ranking"]["pairwise"] or {}).get("break_even_job_day_cost")}

    first_ready = sum(1 for j in wait["jobs"] if j["location"] == cfg.focus_location and j["ready_day"] == 0)
    # decision deadline: the earliest day a feasible recovery shipment can land
    etas = [r["action"]["eta_day"] for r in results.values() if r["id"] != "wait" and r["action"]["qty"] > 0 and r["action"]["eta_day"] is not None]
    deadline = min(etas) if etas else delayed.eta_day
    group = [js.job.id for js in snap.jobs.values() if js.job.location == cfg.focus_location and js.job.requested_day <= 0]
    for res in results.values():
        ready_by = sorted(j["id"] for j in res["jobs"] if j["id"] in group and j["ready_day"] is not None and j["ready_day"] <= deadline)
        missing = [{"id": j["id"], "ready_day": j["ready_day"]} for j in res["jobs"] if j["id"] in group and j["id"] not in ready_by]
        res["by_deadline"] = {"day": deadline, "ready": len(ready_by), "of": len(group), "missing": len(group) - len(ready_by),
                              "ready_jobs": ready_by, "missing_jobs": sorted(missing, key=lambda m: m["id"])}
    return {
        "scenario_id": cfg.id,
        "scenario_name": cfg.name,
        "inputs": {"delay_days": inputs.delay_days, "donor_extra_job": inputs.donor_extra_job,
                   "job_day_cost": job_day_cost, "horizon_days": horizon,
                   "demand_extra_jobs": inputs.demand_extra_jobs,
                   "transfer_lead_days": _lead_of(cfg, net, "transfer", inputs.transfer_lead_days),
                   "expedite_lead_days": _lead_of(cfg, net, "expedite", inputs.expedite_lead_days)},
        "snapshot": {
            "focus_location": cfg.focus_location,
            "focus_part": cfg.focus_part,
            "donor_location": cfg.donor_location,
            "actuators_on_hand": snap.on_hand[(cfg.focus_location, "ACT-DR")],
            "kits_on_hand": snap.on_hand[(cfg.focus_location, cfg.focus_part)],
            "focus_jobs": sum(1 for js in snap.jobs.values() if js.job.location == cfg.focus_location),
            "jobs_parts_ready_day0": first_ready,
            "delayed_shipment": {"id": delayed.id, "qty": delayed.qty, "original_eta_day": delayed.original_eta_day,
                                 "eta_day": delayed.eta_day, "delay_days": inputs.delay_days},
        },
        "donor_capacity": {
            "donor": cap.donor, "part": cap.part, "unreserved_on_hand": cap.unreserved_on_hand,
            "already_reserved": cap.already_reserved, "committed_qty": cap.committed_qty,
            "protected_qty": cap.protected_qty, "feasible_qty": cap.feasible_qty,
            "window_end_day": cap.window_end_day, "formula": cap.formula(),
            "commitments": [{"job_id": c.job_id, "requested_day": c.requested_day, "qty": c.qty, "label": c.label}
                            for c in cap.commitments],
        },
        "donor_capacity_change": change,
        "deadline": {"day": deadline, "group": f"{cfg.focus_location} jobs open on day 0", "group_size": len(group),
                     "basis": "earliest day a feasible recovery shipment can arrive" if etas else "arrival of the delayed shipment (no feasible recovery shipment)"},
        "definitions": {
            "need_day": "requested day + 1",
            "waiting_cutoff_day": horizon - 1,
            "decision_cost": "freight added over Wait + penalty x (Prairie Ridge + Cedar Hollow waiting job-days)",
        },
        "options": [results[o.id] for o in cfg.options],
        "ranking": {"rule": RANKING_RULE, "order": [r["id"] for r in order], "recommended": best["id"],
                    "reason": reason, "pairwise": pairwise,
                    "tied": tied if len(tied) > 1 else []},
    }


def _pairwise(results: dict) -> dict:
    """Expedite against the cheaper recovery it competes with: transfer when transfer is feasible, otherwise wait.

    Break-even = extra freight / extra penalized job-days avoided (Prairie Ridge plus Cedar Hollow). It is None
    when expedite avoids no additional job-days (no threshold) or when expedite itself is not feasible.
    """
    t, e, w = results.get("transfer"), results.get("expedite"), results.get("wait")
    if not e or not w:
        return None
    base = t if t and t["action"]["qty"] > 0 else w
    jd = lambda r: r["metrics"]["job_days_waiting"] + r["metrics"]["donor_shortage_job_days"]  # noqa: E731
    extra_freight = round(e["incremental_freight_vs_wait"] - base["incremental_freight_vs_wait"], 2)
    extra_avoided = jd(base) - jd(e)
    if e["action"]["qty"] <= 0:
        status = "no_feasible_expedite"
    elif extra_avoided <= 0:
        status = "no_threshold"
    else:
        status = "ok"
    be = extra_freight / extra_avoided if status == "ok" else None
    return {
        "base": base["id"],
        "status": status,
        "no_feasible_transfer": not (t and t["action"]["qty"] > 0),
        "extra_freight_expedite_vs_transfer": extra_freight,
        "extra_job_days_avoided": extra_avoided,
        "extra_jobs_ready_earlier": e["jobs_ready_earlier_count"] - base["jobs_ready_earlier_count"],
        "break_even_job_day_cost": round(be, 2) if be is not None else None,
        # unrounded, so a client can set the cost exactly at the tie point
        "break_even_exact": round(be, 6) if be is not None else None,
    }


def _num(x: float) -> str:
    x = float(x)
    if x.is_integer():
        return f"{x:,.0f}"
    return f"{x:,.2f}" if abs(x - round(x, 2)) < 1e-9 else f"{x:,.4f}"


def _kits(frame: dict, loc: str, part: str) -> int:
    p = frame["locations"].get(loc, {}).get("parts", {}).get(part)
    return (p["on_hand"] + p["reserved"]) if p else 0


def _recommendation_reason(best: dict, results: dict, pairwise: dict | None, cost: float, tied: list[str]) -> str:
    bd = best["score_breakdown"]
    name = lambda r: r["label"].split(" ")[0]  # noqa: E731
    if len(tied) > 1:
        names = " and ".join(name(results[i]) for i in tied)
        text = (f"{names} tie at a modeled decision cost of ${_num(best['score'])}. The ranking rule sends a tie to the "
                f"lower-freight option, so {best['label']} is listed first (${_num(bd['freight'])} added freight).")
    else:
        text = (f"{best['label']} has the lowest modeled decision cost: ${_num(bd['freight'])} added freight + "
                f"{bd['job_days']} waiting job-days x ${_num(cost)} = ${_num(best['score'])}.")
    if pairwise and pairwise["status"] == "ok":
        base = name(results[pairwise["base"]]).lower()
        text += (f" Expediting costs ${_num(pairwise['extra_freight_expedite_vs_transfer'])} more freight than "
                 f"{'transferring' if base == 'transfer' else 'waiting'} and avoids {pairwise['extra_job_days_avoided']} more "
                 f"waiting job-days, so it pays off only when a waiting job-day is worth more than "
                 f"${pairwise['break_even_job_day_cost']:,.2f}. The current penalty is ${_num(cost)}.")
    elif pairwise and pairwise["status"] == "no_threshold":
        text += " Expediting avoids no more waiting job-days than the cheaper option, so no penalty makes it worth the extra freight."
    return text
