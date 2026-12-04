"""Q-learning and the benchmark harness."""

import copy
import json

import pytest

from rrp.data.fixtures import RESULTS_DIR
from rrp.learning.benchmark import EvalConfig, POLICIES, TrainConfig, benchmark, evaluate_one, train
from rrp.learning.env import RewardWeights, build_episode, make_spec
from rrp.learning.policies import ACTIONS, discretize
from rrp.learning.env import observe


@pytest.fixture(scope="module")
def small_policy():
    return train(TrainConfig(episodes=150, train_scenarios=20, rng_seed=3), progress=False)


def test_training_is_reproducible(small_policy):
    again = train(TrainConfig(episodes=150, train_scenarios=20, rng_seed=3), progress=False)
    assert again["q_table"] == small_policy["q_table"]


def test_policy_is_frozen_during_evaluation(small_policy):
    table = copy.deepcopy(small_policy["q_table"])
    evaluate_one(50_001, "q_learning", small_policy["q_table"], RewardWeights())
    assert small_policy["q_table"] == table


def test_all_policies_face_the_same_scenario():
    spec = make_spec(50_010)
    a, b = build_episode(spec), build_episode(spec)
    assert [j.id for _, j in a.future_jobs] == [j.id for _, j in b.future_jobs]
    rows = [evaluate_one(50_010, p, {}, RewardWeights(), trace=True) for p in POLICIES]
    assert len({r["jobs"] for r in rows}) == 1
    assert len({tuple(r["conditions"]) for r in rows}) == 1


def test_policies_only_take_feasible_actions(small_policy):
    for p in POLICIES:
        r = evaluate_one(50_020, p, small_policy["q_table"], RewardWeights(), trace=True)
        for d in r["decisions"]:
            if d.get("menu"):
                chosen = next(m for m in d["menu"] if m["action"] == d["chosen"])
                assert chosen["feasible"]


def test_total_cost_matches_reward_weights():
    r = evaluate_one(50_030, "adaptive_rule", {}, RewardWeights())
    w = RewardWeights()
    holding = r["avg_kits_on_hand"] * 60 * w.holding_per_kit_day
    expected = w.job_day * r["job_days"] + r["freight"] + holding + w.donor_job_day * r["donor_shortage_job_days"]
    assert r["total_cost"] == pytest.approx(expected, abs=0.5)


def test_held_out_seeds_are_disjoint_from_training(small_policy):
    out = benchmark(small_policy, EvalConfig(held_out_seed_start=50_000, scenarios=6), progress=False)
    lo, hi = out["config"]["training_seeds"]
    assert all(not lo <= r["seed"] <= hi for r in out["rows"])
    assert out["scenario_count"] == 6
    assert set(out["summary"]) == set(POLICIES)
    with pytest.raises(AssertionError):
        benchmark(small_policy, EvalConfig(held_out_seed_start=1000, scenarios=2), progress=False)


def test_state_discretization_is_bounded():
    spec = make_spec(50_040)
    st = build_episode(spec)
    s = discretize(observe(st, 0, spec), spec.focus_rate)
    assert len(s) == 6 and all(isinstance(x, int) for x in s)
    assert len(ACTIONS) == 6


def test_saved_results_load_without_retraining():
    bench = json.loads((RESULTS_DIR / "benchmark.json").read_text())
    q = json.loads((RESULTS_DIR / "q_policy.json").read_text())
    assert bench["scenario_count"] >= 100
    assert bench["config"]["train"] == q["train_config"]
    assert "q_learning" in bench["summary"]
