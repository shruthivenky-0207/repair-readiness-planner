"""Daily simulator invariants: atomic reservations, conservation, delays, freight, feasibility."""

import numpy as np
import pytest

from rrp.data.fixtures import load_interview_config, load_network
from rrp.domain.models import RepairJob
from rrp.planning.demand import estimate_repair_demand
from rrp.planning.feasibility import feasible_actions, shortfall_until, transfer_capacity
from rrp.simulation.engine import Dispatch, dispatch, run
from rrp.simulation.jobs import generate_jobs
from rrp.simulation.scenario import ScenarioInputs, ScriptedOption, build_state, evaluate_interview
from rrp.simulation.state import JobState, RouteDisruption, SimState, Shipment

NET = load_network()


def job(jid, rt="RT-ARM", g="V-XOV", day=0, loc="SC-PRR"):
    return RepairJob(id=jid, location=loc, repair_type=rt, vehicle_group=g, requested_day=day)


def test_shared_part_contention_reserves_whole_kits_only():
    # RT-ARM needs 4 fasteners, RT-CAM needs 2. Six fasteners cannot serve both an arm job and two camera jobs.
    s = SimState(NET)
    for p, q in {"ARM-F": 1, "BUSH-KIT": 1, "CAM-MOD": 2, "CAM-BRKT": 2, "FAST-M8": 6}.items():
        s.add_stock("SC-PRR", p, q)
    s.jobs["arm"] = JobState(job("arm", "RT-ARM", "V-XOV", 0))
    s.jobs["cam1"] = JobState(job("cam1", "RT-CAM", "V-SED", 0))
    s.jobs["cam2"] = JobState(job("cam2", "RT-CAM", "V-SED", 1))
    run(s, 2, [], record=False)
    assert s.jobs["arm"].status in ("ready", "completed")
    assert s.jobs["cam1"].status in ("ready", "completed")  # 6 - 4 = 2 fasteners left: exactly one camera kit
    assert s.jobs["cam2"].status == "open"
    # the blocked camera job holds nothing: its module and bracket stay unreserved
    assert s.jobs["cam2"].reservation == {}
    assert s.on_hand[("SC-PRR", "CAM-MOD")] == 1 and s.on_hand[("SC-PRR", "CAM-BRKT")] == 1
    assert s.on_hand[("SC-PRR", "FAST-M8")] == 0


def test_no_duplicate_reservations():
    s = SimState(NET)
    s.add_stock("SC-PRR", "ACT-DR", 3)
    s.add_stock("SC-PRR", "KIT-DR", 3)
    for i in range(6):
        s.jobs[f"j{i}"] = JobState(job(f"j{i}", "RT-DOOR", "V-SED", 0))
    run(s, 3, [], record=False)
    reserved_jobs = [jid for _, jid, _ in s.reservation_log]
    assert len(reserved_jobs) == len(set(reserved_jobs)) == 3
    units = sum(q for _, _, plan in s.reservation_log for q in plan.values())
    assert units == 6  # three kits of two parts; no unit claimed twice


def _total(s, part):
    return s.total_units(part)


@pytest.mark.parametrize("option", ["wait", "transfer", "expedite"])
@pytest.mark.parametrize("donor_extra", [False, True])
def test_inventory_conservation_every_day(option, donor_extra):
    cfg = load_interview_config()
    s = build_state(cfg, NET, ScenarioInputs(donor_extra_job=donor_extra))
    route = next(o.route for o in cfg.options if o.id == option)
    pol = ScriptedOption(option, route, cfg.focus_location, cfg.focus_part)
    start = {p.id: _total(s, p.id) for p in NET.parts}
    for d in range(cfg.horizon_days):
        run(s, 1, [pol], record=False, start_day=d)
        for p in NET.parts:
            assert _total(s, p.id) == start[p.id], f"{p.id} not conserved on day {d}"
        assert all(v >= 0 for v in s.on_hand.values())
        assert all(v >= 0 for v in s.reserved.values())


def test_delayed_receipt_arrives_on_new_eta():
    cfg = load_interview_config()
    s = build_state(cfg, NET, ScenarioInputs(delay_days=5))
    res = run(s, 10, [], record=True)
    receipts = [e for e in res.events if e.kind == "receipt" and e.ref == "SH-1001"]
    assert [e.day for e in receipts] == [7]
    assert res.frames[6]["locations"]["SC-PRR"]["parts"]["KIT-DR"]["inbound"] == 5
    assert res.frames[6]["shipments"][0]["delayed"] is True


def test_route_disruption_delays_in_transit_shipment_mid_run():
    s = SimState(NET)
    s.shipments.append(Shipment("S1", "R-TRN-PRR-STD", "DC-TRN", "SC-PRR", NET.routes[0].mode, "KIT-DR", 4, 0, 3, 0, "x", 3))
    s.route_disruptions.append(RouteDisruption("R-TRN-PRR-STD", start_day=2, end_day=6, extra_days=4))
    res = run(s, 10, [], record=False)
    assert [e.day for e in res.events if e.kind == "receipt"] == [7]
    assert any(e.kind == "delay" for e in res.events)
    # dispatches during the disruption carry the extra days in their quoted lead time
    opts = {o.kind: o for o in feasible_actions(s, "SC-PRR", "KIT-DR", 3)}
    assert opts["replenish"].lead_days == 3 + 4


def test_freight_charged_once_per_action():
    r = evaluate_interview(ScenarioInputs())
    for o in r["options"]:
        dispatches = [e for e in o["events"] if e["kind"] == "dispatch"]
        assert len(dispatches) == (0 if o["id"] == "wait" else 1)
    assert {o["id"]: o["metrics"]["freight"] for o in r["options"]} == {"wait": 0, "transfer": 45, "expedite": 240}


def test_transfer_beyond_donor_capacity_is_rejected():
    cfg = load_interview_config()
    s = build_state(cfg, NET, ScenarioInputs(donor_extra_job=True))
    opt = next(o for o in feasible_actions(s, "SC-PRR", "KIT-DR", 0) if o.kind == "transfer" and o.source == "SC-CDH")
    assert opt.max_qty == 2
    assert dispatch(s, Dispatch(opt, "KIT-DR", "SC-PRR", 3, "too many"), 0) is None
    assert any(e.kind == "rejected" for e in s.events)
    assert s.on_hand[("SC-CDH", "KIT-DR")] == 6 and s.freight_spent == 0


def test_donor_keeps_protected_reserve_and_serves_its_jobs():
    r = evaluate_interview(ScenarioInputs(donor_extra_job=True))
    t = next(o for o in r["options"] if o["id"] == "transfer")
    donor_jobs = [j for j in t["jobs"] if j["location"] == "SC-CDH"]
    assert all(j["ready_day"] == j["requested_day"] for j in donor_jobs)
    last = t["frames"][-1]["locations"]["SC-CDH"]["parts"]["KIT-DR"]
    assert last["on_hand"] + last["reserved"] >= 1  # protected reserve still on the shelf


def test_donor_capacity_breakdown_matches_formula():
    s = build_state(load_interview_config(), NET, ScenarioInputs())
    cap = transfer_capacity(s, "SC-CDH", "KIT-DR", 0)
    assert cap.feasible_qty == cap.unreserved_on_hand - cap.committed_qty - cap.protected_qty == 3


def test_recovery_ignores_jobs_missing_other_kit_parts():
    # two spike jobs arrive with no actuators left: sending them kits would not make them parts-ready
    r = evaluate_interview(ScenarioInputs(demand_extra_jobs=2))
    e = next(o for o in r["options"] if o["id"] == "expedite")
    assert e["action"]["qty"] == 5
    s = build_state(load_interview_config(), NET, ScenarioInputs(demand_extra_jobs=2))
    assert shortfall_until(s, "SC-PRR", "KIT-DR", 7) == 5 + 1 - 1  # five more kits for jobs with actuators


def test_same_demand_stream_for_every_option():
    r = evaluate_interview(ScenarioInputs(demand_extra_jobs=1))
    ids = [sorted(j["id"] for j in o["jobs"]) for o in r["options"]]
    assert ids[0] == ids[1] == ids[2]


def test_booking_hides_jobs_until_booked():
    est = estimate_repair_demand()
    s = SimState(NET)
    s.future_jobs = generate_jobs(est, "SC-PRR", 10, np.random.default_rng(0), {"RT-BRAKE"}, booking_lead=3)
    first_day = min(j.requested_day for _, j in s.future_jobs)
    run(s, 1, [], record=False, start_day=first_day - 4)
    assert not s.jobs  # not visible four days ahead
    run(s, 1, [], record=False, start_day=first_day - 3)
    assert s.jobs
