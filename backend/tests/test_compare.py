"""Side-by-side comparison: alignment, first difference, and the decision before waiting splits."""

import json

from rrp.data.fixtures import RESULTS_DIR
from rrp.explain import explain_interview
from rrp.learning.benchmark import evaluate_one
from rrp.learning.env import FOCUS, PART, RewardWeights
from rrp.simulation.compare import compare_runs, difference_days, location_series, window_outcome
from rrp.simulation.scenario import ScenarioInputs, evaluate_interview


def _q():
    return json.loads((RESULTS_DIR / "q_policy.json").read_text())["q_table"]


def test_series_job_days_match_simulator_totals():
    r = evaluate_interview(ScenarioInputs())
    for o in r["options"]:
        assert o["series"][-1]["job_days"] == o["metrics"]["job_days_waiting"]
        assert o["series"][-1]["freight"] == o["metrics"]["freight"]


def test_interview_score_arithmetic_is_shown_and_consistent():
    r = evaluate_interview(ScenarioInputs())
    by = {o["id"]: o for o in r["options"]}
    assert by["transfer"]["score_arithmetic"] == "45 + 15 x 12 = 225"
    assert by["expedite"]["score_arithmetic"] == "240 + 15 x 0 = 240"
    assert by["wait"]["score_arithmetic"] == "0 + 15 x 30 = 450"
    assert by["expedite"]["incremental_freight_vs_wait"] == 240
    assert by["transfer"]["donor_kits_after_day0"] == 3  # 6 on hand, 3 sent


def test_interview_options_first_differ_on_day_zero():
    r = evaluate_interview(ScenarioInputs())
    by = {o["id"]: o for o in r["options"]}
    assert difference_days(by["transfer"]["decisions"], by["expedite"]["decisions"]) == [0]
    out = window_outcome(by["transfer"]["series"], 0, 7)
    # PRR-J1 on day 0, three transferred kits on day 1, and the last two when SH-1001 lands on day 7
    assert out["parts_ready_added"] == 6
    assert window_outcome(by["transfer"]["series"], 0, 1)["parts_ready_added"] == 4
    assert out["freight_added"] == 45


def test_donor_edit_records_what_changed():
    r = evaluate_interview(ScenarioInputs(donor_extra_job=True))
    ch = r["donor_capacity_change"]
    assert (ch["before_qty"], ch["after_qty"]) == (3, 2)
    assert (ch["before_recommended"], ch["after_recommended"]) == ("transfer", "expedite")
    assert ch["before"]["transfer"]["score_arithmetic"] == "45 + 15 x 12 = 225"
    ans = explain_interview(r, "why_changed")
    text = " ".join(ans["answer"])
    assert "45 + 15 x 18 = 315" in text and "$16.25 to $10.83" in text


def test_benchmark_compare_aligns_and_finds_the_split():
    q = _q()
    a = evaluate_one(50120, "adaptive_rule", q, RewardWeights(), trace=True)
    b = evaluate_one(50120, "q_learning", q, RewardWeights(), trace=True)
    assert [f["day"] for f in a["frames"]] == [f["day"] for f in b["frames"]]
    c = compare_runs(a, b, FOCUS, PART)
    assert c["series"]["a"][-1]["job_days"] == a["job_days"]
    assert c["series"]["b"][-1]["job_days"] == b["job_days"]
    assert c["first_difference"]["day"] == c["difference_days"][0]
    d = c["decisive_difference"]
    assert d["day"] <= c["waiting_divergence_day"]
    assert c["series"]["a"][d["day"] - 1]["job_days"] == c["series"]["b"][d["day"] - 1]["job_days"]
    # every side records what it saw and the menu it chose from
    for side in ("a", "b"):
        assert d[side]["menu"] and "position" in d[side]["obs"]
        assert any(m["action"] == d[side]["chosen"] and m["feasible"] for m in d[side]["menu"])
