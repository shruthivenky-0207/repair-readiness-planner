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
from rrp.simulation.engine import Dispatch, job_metrics, location_inventory_value, run
from rrp.simulation.state import JobState, SimState, Shipment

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
        score = freight + job_day_cost * (focus["job_days_waiting"] + donor["job_days_waiting"])
        results[opt.id] = {
            "id": opt.id,
            "label": opt.label,
            "action": action,
            "metrics": {
                "freight": freight,
                "job_days_waiting": focus["job_days_waiting"],
                "parts_ready_rate": focus["parts_ready_rate"],
                "unresolved_backlog": focus["unresolved_backlog"],
                "donor_shortage_job_days": donor["job_days_waiting"],
                "focus_inventory_value_end": location_inventory_value(state, cfg.focus_location),
                "focus_kits_on_hand_end": state.on_hand[(cfg.focus_location, cfg.focus_part)]
                + state.reserved[(cfg.focus_location, cfg.focus_part)],
            },
            "score": round(score, 2),
            "score_breakdown": {"freight": freight, "job_day_cost": job_day_cost,
                                "job_days": focus["job_days_waiting"] + donor["job_days_waiting"]},
            "jobs": [
                {"id": js.job.id, "location": js.job.location, "label": js.job.label,
                 "requested_day": js.job.requested_day, "ready_day": js.ready_day,
                 "completed_day": js.completed_day, "waiting_days": js.waiting_days,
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
        bd = r["score_breakdown"]
        r["score_arithmetic"] = f"{_num(bd['freight'])} + {_num(bd['job_day_cost'])} x {bd['job_days']} = {_num(r['score'])}"
        r["incremental_freight_vs_wait"] = round(r["metrics"]["freight"] - wait["metrics"]["freight"], 2)
        a = r["action"]
        r["decisions"] = [{"day": 0, "chosen": r["id"], "detail": "" if r["id"] == "wait" else f"{a['kind']} {a['qty']}",
                           "reason": (f"{a['qty']} kits = min(shortfall {a['shortfall']}, feasible {a['max_qty']})"
                                      if r["id"] != "wait" else f"no shipment; {a['shortfall']} kits short until day {delayed.eta_day}"),
                           "menu": menu,
                           "obs": {"kits_on_hand": snap.on_hand[(cfg.focus_location, cfg.focus_part)],
                                   "jobs_waiting_for_kits": a["shortfall"],
                                   "donor_feasible": cap.feasible_qty,
                                   "delayed_shipment_eta": delayed.eta_day}}]
    wait_ready = {j["id"]: j["ready_day"] for j in wait["jobs"]}
    for res in results.values():
        earlier = [j["id"] for j in res["jobs"]
                   if j["location"] == cfg.focus_location and j["ready_day"] is not None
                   and (wait_ready[j["id"]] is None or j["ready_day"] < wait_ready[j["id"]])]
        res["jobs_ready_earlier"] = earlier
        res["jobs_ready_earlier_count"] = len(earlier)
        res["job_days_avoided"] = wait["metrics"]["job_days_waiting"] - res["metrics"]["job_days_waiting"]

    order = sorted(results.values(), key=lambda r: (r["score"], r["metrics"]["freight"]))
    best = order[0]
    t, e = results.get("transfer"), results.get("expedite")
    pairwise = None
    if t and e:
        extra_freight = round(e["metrics"]["freight"] - t["metrics"]["freight"], 2)
        extra_avoided = t["metrics"]["job_days_waiting"] - e["metrics"]["job_days_waiting"]
        pairwise = {
            "extra_freight_expedite_vs_transfer": extra_freight,
            "extra_job_days_avoided": extra_avoided,
            "extra_jobs_ready_earlier": e["jobs_ready_earlier_count"] - t["jobs_ready_earlier_count"],
            "break_even_job_day_cost": round(extra_freight / extra_avoided, 2) if extra_avoided > 0 else None,
            # unrounded, so a client can set the cost exactly at the tie point
            "break_even_exact": round(extra_freight / extra_avoided, 6) if extra_avoided > 0 else None,
        }
    # scores are rounded to cents, so options within half a cent of the best are a tie
    tied = [r["id"] for r in order if abs(r["score"] - best["score"]) < 0.005]
    reason = _recommendation_reason(best, results, pairwise, job_day_cost, tied)

    change = None
    if inputs.donor_extra_job:
        base_inputs = ScenarioInputs(delay_days=inputs.delay_days, donor_extra_job=False,
                                     job_day_cost=inputs.job_day_cost, demand_extra_jobs=inputs.demand_extra_jobs)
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
    return {
        "scenario_id": cfg.id,
        "scenario_name": cfg.name,
        "inputs": {"delay_days": inputs.delay_days, "donor_extra_job": inputs.donor_extra_job,
                   "job_day_cost": job_day_cost, "horizon_days": horizon,
                   "demand_extra_jobs": inputs.demand_extra_jobs},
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
        "options": [results[o.id] for o in cfg.options],
        "ranking": {"rule": RANKING_RULE, "order": [r["id"] for r in order], "recommended": best["id"],
                    "reason": reason, "pairwise": pairwise,
                    "tied": tied if len(tied) > 1 else []},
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
    m = best["metrics"]
    if len(tied) > 1:
        names = " and ".join(results[i]["label"].split(" ")[0] for i in tied)
        text = (f"{names} tie at a score of {_num(best['score'])}. The ranking rule sends a tie to the lower-freight "
                f"option, so {best['label']} is listed first (${_num(m['freight'])} freight).")
    else:
        text = (f"{best['label']} scores {_num(best['score'])} (${_num(m['freight'])} freight + "
                f"{best['score_breakdown']['job_days']} job-days x ${_num(cost)}).")
    if pairwise and pairwise["break_even_job_day_cost"] is not None:
        be = pairwise["break_even_job_day_cost"]
        text += (f" Expediting costs ${_num(pairwise['extra_freight_expedite_vs_transfer'])} more than transferring "
                 f"and avoids {pairwise['extra_job_days_avoided']} more job-days, so it pays off when a job-day "
                 f"of waiting is worth more than ${be:,.2f}. The current job-day cost is ${_num(cost)}.")
    return text
