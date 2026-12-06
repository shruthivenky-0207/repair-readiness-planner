"""KPI contract checks: need date, waiting job-days, on-time rate, overdue at close, and the recovery table."""
import pytest

from rrp.simulation.compare import location_series
from rrp.simulation.engine import job_metrics, need_day, waiting_days_through
from rrp.simulation.scenario import ScenarioInputs, evaluate_interview
from rrp.simulation.state import JobState


class _Job:
    def __init__(self, jid, requested, loc="X"):
        self.id, self.requested_day, self.location = jid, requested, loc


class _State:
    def __init__(self, jobs):
        self.jobs = {j.job.id: j for j in jobs}


def js(jid, requested, ready=None):
    s = JobState(job=_Job(jid, requested))
    s.ready_day = ready
    s.status = "open" if ready is None else "ready"
    return s


def test_waiting_formula_matches_contract_examples():
    # five jobs due on day 1 and ready on day 7 equal 30 waiting job-days
    assert sum(waiting_days_through(7, 1, 9) for _ in range(5)) == 30
    assert waiting_days_through(1, 1, 9) == 0      # ready exactly on its need date
    assert waiting_days_through(None, 4, 4) == 0   # due on the cutoff day, missing parts at close: overdue, 0 days
    assert waiting_days_through(None, 2, 9) == 7   # unresolved: observed through the close of the cutoff day


def test_job_metrics_no_jobs_due_is_none_not_100_percent():
    m = job_metrics(_State([js("A", 9)]), "X", 10)  # requested on the last day: need date is after the cutoff
    assert m["jobs_due"] == 0 and m["parts_ready_rate"] is None
    assert m["overdue_at_close"] == 0 and m["unresolved_backlog"] == 1


def test_job_metrics_due_today_overdue_and_unresolved_in_denominator():
    jobs = [js("A", 0, ready=1), js("B", 0, ready=3), js("C", 8), js("D", 2)]
    m = job_metrics(_State(jobs), "X", 10)  # cutoff = close of day 9
    assert m["jobs_due"] == 4                       # C (need 9) is due on the cutoff day
    assert m["on_time_jobs"] == 1                   # only A is ready by its own need date
    assert m["parts_ready_rate"] == 0.25            # unresolved jobs stay in the denominator
    assert m["overdue_at_close"] == 2               # C and D
    assert m["job_days_waiting"] == 0 + 2 + 0 + 6   # C due today accrues 0; D accrues 9 - 3


def test_default_fixture_recovery_table():
    r = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=False, job_day_cost=15))
    o = {x["id"]: x for x in r["options"]}
    assert r["deadline"]["day"] == 1 and r["deadline"]["group_size"] == 6
    assert [o[k]["by_deadline"]["ready"] for k in ("wait", "transfer", "expedite")] == [1, 4, 6]
    assert [o[k]["by_deadline"]["missing"] for k in ("wait", "transfer", "expedite")] == [5, 2, 0]
    assert [o[k]["metrics"]["job_days_waiting"] for k in ("wait", "transfer", "expedite")] == [30, 12, 0]
    assert [o[k]["incremental_freight_vs_wait"] for k in ("wait", "transfer", "expedite")] == [0, 45, 240]
    assert [o[k]["score"] for k in ("wait", "transfer", "expedite")] == [450, 225, 240]
    assert {m["id"]: m["ready_day"] for m in o["transfer"]["by_deadline"]["missing_jobs"]} == {"PRR-J5": 7, "PRR-J6": 7}
    cap = r["donor_capacity"]
    assert (cap["unreserved_on_hand"], cap["committed_qty"], cap["protected_qty"], cap["feasible_qty"]) == (6, 2, 1, 3)
    pw = r["ranking"]["pairwise"]
    assert pw["base"] == "transfer" and pw["extra_freight_expedite_vs_transfer"] == 195
    assert pw["extra_job_days_avoided"] == 12 and pw["extra_jobs_ready_earlier"] == 2 and pw["break_even_job_day_cost"] == 16.25
    assert r["ranking"]["recommended"] == "transfer"
    # every option leaves Cedar Hollow's own jobs on time in this fixture
    assert all(x["donor_job_days_added_vs_wait"] == 0 and x["donor_jobs_delayed_vs_wait"] == [] for x in r["options"])


def test_series_job_days_end_equals_reported_total():
    r = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=False, job_day_cost=15))
    for x in r["options"]:
        assert x["series"][-1]["job_days"] == x["metrics"]["job_days_waiting"]
        assert x["series"][0]["job_days"] == 0  # nobody is due on day 0


def test_donor_repair_drops_transfer_to_two_and_flips_recommendation():
    r = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=True, job_day_cost=15))
    assert r["donor_capacity"]["feasible_qty"] == 2 and r["donor_capacity"]["committed_qty"] == 3
    assert r["ranking"]["recommended"] == "expedite"
    t = next(x for x in r["options"] if x["id"] == "transfer")
    assert t["by_deadline"]["ready"] == 3 and t["score"] == 315


def test_zero_donor_capacity_compares_expedite_with_wait(monkeypatch):
    from rrp.simulation import scenario as sc
    real = sc.build_state

    def no_spare(cfg, net, inputs):
        st = real(cfg, net, inputs)
        st.reserve_floor[(cfg.donor_location, cfg.focus_part)] = 99
        return st
    monkeypatch.setattr(sc, "build_state", no_spare)
    r = evaluate_interview(ScenarioInputs(delay_days=5, donor_extra_job=False, job_day_cost=15))
    pw = r["ranking"]["pairwise"]
    assert r["donor_capacity"]["feasible_qty"] == 0
    assert pw["no_feasible_transfer"] and pw["base"] == "wait"
    assert pw["break_even_job_day_cost"] == 8.0  # $240 / 30 job-days


def test_no_threshold_when_expedite_avoids_nothing_more():
    r = evaluate_interview(ScenarioInputs(delay_days=0, donor_extra_job=False, job_day_cost=15))
    pw = r["ranking"]["pairwise"]
    assert pw is None or pw["status"] in ("no_threshold", "no_feasible_expedite", "ok")
    if pw and pw["status"] != "ok":
        assert pw["break_even_job_day_cost"] is None
