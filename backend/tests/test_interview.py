"""The deterministic interview walkthrough, asserted from simulator outputs."""

import pytest

from rrp.simulation.scenario import ScenarioInputs, evaluate_interview


@pytest.fixture(scope="module")
def base():
    return evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=False))


@pytest.fixture(scope="module")
def with_donor_job():
    return evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=True))


def opt(result, oid):
    return next(o for o in result["options"] if o["id"] == oid)


def test_opening_snapshot(base):
    snap = base["snapshot"]
    assert snap["actuators_on_hand"] == 6
    assert snap["kits_on_hand"] == 1
    assert snap["focus_jobs"] == 6
    assert snap["jobs_parts_ready_day0"] == 1
    assert snap["delayed_shipment"]["original_eta_day"] == 2
    assert snap["delayed_shipment"]["eta_day"] == 7


def test_transfer_and_expedite_arrive_together_before_delayed_shipment(base):
    t, e = opt(base, "transfer"), opt(base, "expedite")
    assert t["action"]["eta_day"] == e["action"]["eta_day"]
    assert t["action"]["eta_day"] < base["snapshot"]["delayed_shipment"]["eta_day"]


def test_jobs_unblocked_earlier(base):
    assert opt(base, "wait")["jobs_ready_earlier_count"] == 0
    assert opt(base, "transfer")["jobs_ready_earlier_count"] == 3
    assert opt(base, "expedite")["jobs_ready_earlier_count"] == 5


def test_freight_difference(base):
    t, e = opt(base, "transfer"), opt(base, "expedite")
    assert t["metrics"]["freight"] == 45
    assert e["metrics"]["freight"] == 240
    assert base["ranking"]["pairwise"]["extra_freight_expedite_vs_transfer"] == 195


def test_job_days_avoided(base):
    assert opt(base, "wait")["metrics"]["job_days_waiting"] == 30
    assert opt(base, "transfer")["job_days_avoided"] == 18
    assert opt(base, "expedite")["job_days_avoided"] == 30


def test_donor_capacity_three_then_two(base, with_donor_job):
    before, after = base["donor_capacity"], with_donor_job["donor_capacity"]
    assert (before["unreserved_on_hand"], before["committed_qty"], before["protected_qty"]) == (6, 2, 1)
    assert before["feasible_qty"] == 3
    assert (after["unreserved_on_hand"], after["committed_qty"], after["protected_qty"]) == (6, 3, 1)
    assert after["feasible_qty"] == 2
    assert opt(with_donor_job, "transfer")["action"]["qty"] == 2
    assert opt(with_donor_job, "transfer")["jobs_ready_earlier_count"] == 2
    assert opt(with_donor_job, "transfer")["metrics"]["donor_shortage_job_days"] == 0


def test_recommendation_flips_after_donor_job(base, with_donor_job):
    assert base["ranking"]["recommended"] == "transfer"
    assert with_donor_job["ranking"]["recommended"] == "expedite"


def test_no_unresolved_backlog_at_horizon(base):
    for o in base["options"]:
        assert o["metrics"]["unresolved_backlog"] == 0


@pytest.mark.parametrize("donor", [False, True])
def test_break_even_cost_is_an_explicit_tie(donor):
    base = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=donor, job_day_cost=15))
    pw = base["ranking"]["pairwise"]
    assert pw["break_even_job_day_cost"] == (10.83 if donor else 16.25)
    at = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=donor, job_day_cost=pw["break_even_exact"]))
    assert at["ranking"]["tied"] == ["transfer", "expedite"]
    assert at["ranking"]["recommended"] == "transfer"  # ties go to lower freight
    assert "tie at a modeled decision cost of $240" in at["ranking"]["reason"]
    t = next(o for o in at["options"] if o["id"] == "transfer")
    assert t["score"] == 240 and t["score_arithmetic"].endswith("= 240")
    above = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=donor, job_day_cost=pw["break_even_exact"] + 0.01))
    assert above["ranking"]["recommended"] == "expedite" and above["ranking"]["tied"] == []


def test_slower_transfer_lead_time_moves_the_transfer_arrival(base):
    slow = evaluate_interview(ScenarioInputs(delay_days=5, transfer_lead_days=3))
    assert opt(base, "transfer")["action"]["eta_day"] == 1
    assert opt(slow, "transfer")["action"]["eta_day"] == 3
    assert slow["inputs"]["transfer_lead_days"] == 3 and base["inputs"]["transfer_lead_days"] == 1
    # the same 3 kits, two days later: the three helped jobs wait two more days each
    assert opt(slow, "transfer")["action"]["qty"] == 3
    assert opt(slow, "transfer")["metrics"]["job_days_waiting"] == opt(base, "transfer")["metrics"]["job_days_waiting"] + 6


def test_lead_time_faster_than_the_route_is_rejected():
    with pytest.raises(ValueError):
        evaluate_interview(ScenarioInputs(delay_days=5, expedite_lead_days=0))
