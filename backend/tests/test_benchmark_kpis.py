"""Benchmark aggregation regressions: pooled service, no-jobs scenarios, ties, orientation, and reconciliation."""
import json

import pytest

from rrp.data.fixtures import RESULTS_DIR
from rrp.learning.benchmark import evaluate_one, pair_examples, summarize
from rrp.learning.env import RewardWeights


def _row(seed, policy, cost, jobs_due, on_time, overdue=0, parts=None):
    parts = parts or {"waiting": 0.0, "freight": cost, "holding": 0.0, "donor": 0.0}
    return {"seed": seed, "policy": policy, "conditions": [], "total_cost": cost, "cost_parts": parts,
            "job_days": 0, "parts_ready_rate": (on_time / jobs_due) if jobs_due else None, "freight": parts["freight"],
            "holding_cost": parts["holding"], "avg_inventory_value": 0.0, "donor_shortage_job_days": 0,
            "unresolved_backlog": overdue, "overdue_at_close": overdue, "ended_with_overdue": int(overdue > 0),
            "jobs": jobs_due, "jobs_due": jobs_due, "on_time_jobs": on_time, "latency_ms_mean": 0.1, "latency_ms_p95": 0.1}


def test_pooled_on_time_rate_weights_by_jobs_and_skips_no_job_scenarios():
    # scenario 1: 0 jobs due; scenario 2: 1 of 1; scenario 3: 0 of 9. Averaging scenario rates would give 50%
    # (or 67% if the no-job scenario counted as 100%); pooling jobs gives 1 of 10.
    rows = [_row(1, "a", 10, 0, 0), _row(2, "a", 10, 1, 1), _row(3, "a", 10, 9, 0, overdue=2),
            _row(1, "b", 10, 0, 0), _row(2, "b", 10, 1, 1), _row(3, "b", 10, 9, 9)]
    out = summarize(rows, ["a", "b"], [1, 2, 3])
    assert out["service"]["a"]["pooled_on_time_rate"] == 0.1
    assert out["service"]["a"]["scenarios_with_jobs_due"] == 2
    assert out["service"]["a"]["scenarios_ending_overdue"] == 1
    assert out["summary"]["a"]["parts_ready_rate"]["n"] == 2  # the no-job scenario is left out, not scored 100%


def test_no_jobs_anywhere_reports_no_rate():
    rows = [_row(1, "a", 5, 0, 0), _row(1, "b", 5, 0, 0)]
    out = summarize(rows, ["a", "b"], [1])
    assert out["service"]["a"]["pooled_on_time_rate"] is None
    assert out["summary"]["a"]["parts_ready_rate"]["mean"] is None


def test_ties_are_counted_separately_and_keys_follow_ranking():
    # b is cheaper on average, so the key is "b - a"; one exact tie, one b win, one a win
    rows = [_row(1, "a", 100, 1, 1), _row(1, "b", 100, 1, 1),
            _row(2, "a", 100, 1, 1), _row(2, "b", 50, 1, 1),
            _row(3, "a", 100, 1, 1), _row(3, "b", 120, 1, 1)]
    out = summarize(rows, ["a", "b"], [1, 2, 3])
    assert out["ranking_by_mean_cost"] == ["b", "a"]
    o = out["paired_differences"]["b - a"]["outcomes"]
    assert (o["a_lower"], o["tie"], o["b_lower"]) == (1, 1, 1)
    assert out["paired_differences"]["b - a"]["total_cost"]["mean"] == pytest.approx(-10.0)
    ex = pair_examples(rows, [1, 2, 3], ["a", "b"])
    assert ex["b|a"]["largest_win"] == {"seed": 2, "gap": -50}
    assert ex["b|a"]["largest_loss"] == {"seed": 3, "gap": 20}


def test_saved_benchmark_cost_parts_reconcile_before_rounding():
    data = json.loads((RESULTS_DIR / "benchmark.json").read_text())
    for ds, block in data["datasets"].items():
        for p, parts in block["cost_parts_mean"].items():
            assert sum(parts.values()) == pytest.approx(block["summary"][p]["total_cost"]["mean"], abs=0.005), (ds, p)


def test_seed_50008_external_story():
    """Adaptive orders 4 on day 0 and Rolling horizon waits: $385 vs $300, freight $268 vs $240.
    The $85 is $28 Prairie Ridge freight plus $57 holding (468 vs 240 kit-days at $0.25). No jobs are requested."""
    w = RewardWeights(**json.loads((RESULTS_DIR / "q_policy.json").read_text())["reward_weights"])
    a = evaluate_one(50008, "adaptive_rule", None, w, dataset="external")
    r = evaluate_one(50008, "rolling_horizon", None, w, dataset="external", lookahead=5)
    assert (a["total_cost"], r["total_cost"]) == (385.0, 300.0)
    assert (a["freight"], r["freight"]) == (268.0, 240.0)
    assert (a["focus_freight"], r["focus_freight"]) == (28.0, 0.0)
    assert (a["kit_days"], r["kit_days"]) == (468, 240)
    assert a["cost_parts"]["holding"] - r["cost_parts"]["holding"] == 57.0
    assert a["jobs"] == r["jobs"] == 0 and a["parts_ready_rate"] is None
