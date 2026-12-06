"""Train the Q-learning policy and benchmark it against min/max policies on held-out scenarios.

    python -m rrp.cli train       # writes rrp/data/results/q_policy.json
    python -m rrp.cli benchmark   # writes rrp/data/results/benchmark.json using the frozen policy
"""

from __future__ import annotations

import hashlib
import json
import math
import time
from datetime import datetime, timezone
from dataclasses import asdict, dataclass

import numpy as np

from rrp.data.fixtures import RESULTS_DIR
from rrp.learning.env import DONOR, FOCUS, HORIZON, PART, RewardWeights, build_episode, make_spec
from rrp.learning.policies import (ACTIONS, STATE_DOC, AdaptiveRule, FixedMinMax, QLearner, donor_background)
from rrp.simulation.engine import job_metrics, run

POLICIES = ["fixed_minmax", "adaptive_rule", "q_learning"]
LABELS = {"fixed_minmax": "Fixed min/max", "adaptive_rule": "Adaptive min/max + recovery rule",
          "q_learning": "Q-learning"}


@dataclass
class TrainConfig:
    train_seed_start: int = 1000
    train_scenarios: int = 400
    episodes: int = 15000
    alpha: float = 0.1
    gamma: float = 0.95
    epsilon_start: float = 1.0
    epsilon_end: float = 0.05
    rng_seed: int = 42


@dataclass
class EvalConfig:
    held_out_seed_start: int = 50_000
    scenarios: int = 300


def train(cfg: TrainConfig | None = None, weights: RewardWeights | None = None, progress: bool = True) -> dict:
    cfg = cfg or TrainConfig()
    weights = weights or RewardWeights()
    rng = np.random.default_rng(cfg.rng_seed)
    q: dict[str, list[float]] = {}
    t0 = time.perf_counter()
    curve = []
    window = []
    for ep in range(cfg.episodes):
        frac = ep / max(1, cfg.episodes - 1)
        eps = cfg.epsilon_start + (cfg.epsilon_end - cfg.epsilon_start) * min(1.0, frac / 0.8)
        seed = cfg.train_seed_start + int(rng.integers(0, cfg.train_scenarios))
        spec = make_spec(seed)
        st = build_episode(spec)
        agent = QLearner(spec, q, epsilon=eps, alpha=cfg.alpha, gamma=cfg.gamma, rng=rng, learning=True, weights=weights)
        run(st, spec.horizon, [donor_background(spec), agent], record=False)
        agent.finish(st)
        window.append(agent.total_reward)
        if (ep + 1) % 250 == 0:
            curve.append({"episode": ep + 1, "epsilon": round(eps, 3), "mean_reward": round(float(np.mean(window)), 1)})
            window = []
            if progress:
                print(f"episode {ep + 1}/{cfg.episodes} eps={eps:.2f} mean reward {curve[-1]['mean_reward']}")
    out = {
        "algorithm": "tabular Q-learning, epsilon-greedy, frozen after training",
        "train_config": asdict(cfg),
        "reward_weights": asdict(weights),
        "reward": "r = -(network freight + 15 x job-days at the new center + 0.25 x kits held "
                  "+ 15 x donor job-days), accrued between consecutive daily decisions. Network freight includes "
                  "the donor's own reorders, so transfers are not free.",
        "state": STATE_DOC,
        "actions": ACTIONS,
        "states_visited": len(q),
        "train_seconds": round(time.perf_counter() - t0, 1),
        "learning_curve": curve,
        "q_table": {k: [round(v, 3) for v in vals] for k, vals in sorted(q.items())},
    }
    return out


def make_policy(name: str, spec, q_table: dict | None, weights: RewardWeights, trace: bool = False):
    if name == "fixed_minmax":
        return FixedMinMax(spec, weights=weights, trace=trace)
    if name == "adaptive_rule":
        return AdaptiveRule(spec, weights=weights, trace=trace)
    if name == "q_learning":
        frozen = {k: list(v) for k, v in (q_table or {}).items()}
        return QLearner(spec, frozen, epsilon=0.0, learning=False, weights=weights, trace=trace)
    raise ValueError(name)


def evaluate_one(seed: int, policy: str, q_table: dict | None, weights: RewardWeights, trace: bool = False) -> dict:
    spec = make_spec(seed)
    st = build_episode(spec)
    pol = make_policy(policy, spec, q_table, weights, trace)
    sim = run(st, spec.horizon, [donor_background(spec), pol], record=trace, parts_of_interest={PART})
    focus = job_metrics(st, FOCUS, spec.horizon)
    donor = job_metrics(st, DONOR, spec.horizon)
    w = weights
    system_freight = st.freight_spent  # includes the donor's own reorders after transfers
    total = (w.job_day * focus["job_days_waiting"] + w.freight * system_freight + w.holding_per_kit_day * pol.kit_days
             + w.donor_job_day * donor["job_days_waiting"])
    row = {
        "seed": seed, "policy": policy, "conditions": spec.conditions,
        "job_days": focus["job_days_waiting"], "parts_ready_rate": focus["parts_ready_rate"],
        "freight": round(system_freight, 2), "focus_freight": round(pol.freight, 2), "avg_inventory_value": round(pol.kit_days / spec.horizon * 18.0, 2),
        "avg_kits_on_hand": round(pol.kit_days / spec.horizon, 2),
        "donor_shortage_job_days": donor["job_days_waiting"], "unresolved_backlog": focus["unresolved_backlog"],
        "jobs": focus["jobs"], "total_cost": round(total, 2),
    }
    if trace:
        row["frames"] = [_slim(f) for f in sim.frames]
        row["decisions"] = pol.records
        row["events"] = [{"day": e.day, "kind": e.kind, "location": e.location, "text": e.text, "qty": e.qty,
                          "part": e.part} for e in sim.events
                         if e.kind in ("delay", "dispatch", "receipt", "ready", "rejected")
                         and e.location in (FOCUS, DONOR, "DC-TRN") and (e.part in (PART, "") or e.kind == "ready")]
        row["spec"] = spec.as_dict()
    return row


def _slim(frame: dict) -> dict:
    keep = (FOCUS, DONOR, "DC-TRN")
    return {"day": frame["day"], "freight_to_date": frame.get("freight_to_date", 0.0),
            "locations": {k: {**v, "parts": {p: x for p, x in v["parts"].items() if p == PART}}
                          for k, v in frame["locations"].items() if k in keep},
            "shipments": [s for s in frame["shipments"] if s["part"] == PART]}


def _stats(values: list[float]) -> dict:
    a = np.array(values, dtype=float)
    n = len(a)
    sd = float(a.std(ddof=1)) if n > 1 else 0.0
    return {"mean": round(float(a.mean()), 3), "sd": round(sd, 3), "ci95": round(1.96 * sd / math.sqrt(n), 3) if n else 0,
            "median": round(float(np.median(a)), 3), "p90": round(float(np.percentile(a, 90)), 3)}


METRICS = ["total_cost", "job_days", "parts_ready_rate", "freight", "avg_inventory_value", "donor_shortage_job_days",
           "unresolved_backlog"]


def benchmark(q_policy: dict, cfg: EvalConfig | None = None, progress: bool = True) -> dict:
    cfg = cfg or EvalConfig()
    weights = RewardWeights(**q_policy["reward_weights"])
    q_table = q_policy["q_table"]
    seeds = [cfg.held_out_seed_start + i for i in range(cfg.scenarios)]
    train_lo = q_policy["train_config"]["train_seed_start"]
    train_hi = train_lo + q_policy["train_config"]["train_scenarios"]
    assert not any(train_lo <= s < train_hi for s in seeds), "held-out seeds overlap training seeds"
    t0 = time.perf_counter()
    rows = []
    for i, seed in enumerate(seeds):
        for p in POLICIES:
            rows.append(evaluate_one(seed, p, q_table, weights))
        if progress and (i + 1) % 50 == 0:
            print(f"evaluated {i + 1}/{len(seeds)} scenarios")
    by = {p: {r["seed"]: r for r in rows if r["policy"] == p} for p in POLICIES}
    summary = {p: {m: _stats([by[p][s][m] for s in seeds]) for m in METRICS} for p in POLICIES}
    pairs = [("q_learning", "adaptive_rule"), ("q_learning", "fixed_minmax"), ("adaptive_rule", "fixed_minmax")]
    paired = {}
    for a, b in pairs:
        paired[f"{a} - {b}"] = {m: _stats([by[a][s][m] - by[b][s][m] for s in seeds]) for m in METRICS}
        paired[f"{a} - {b}"]["a_better_cost_share"] = round(
            float(np.mean([by[a][s]["total_cost"] < by[b][s]["total_cost"] for s in seeds])), 3)
    conditions = sorted({c for r in rows for c in r["conditions"]})
    by_condition = {}
    for c in conditions:
        cs = [s for s in seeds if c in by["fixed_minmax"][s]["conditions"]]
        by_condition[c] = {"scenarios": len(cs), **{p: {m: round(float(np.mean([by[p][s][m] for s in cs])), 3)
                                                         for m in ("total_cost", "job_days", "freight", "parts_ready_rate",
                                                                   "donor_shortage_job_days")} for p in POLICIES}}
    # observed failure case: where Q-learning does worst against the rule-based policy
    worst = max(seeds, key=lambda s: by["q_learning"][s]["total_cost"] - by["adaptive_rule"][s]["total_cost"])
    best = min(seeds, key=lambda s: by["q_learning"][s]["total_cost"] - by["adaptive_rule"][s]["total_cost"])
    ranking = sorted(POLICIES, key=lambda p: summary[p]["total_cost"]["mean"])
    q_hash = hashlib.sha256(json.dumps(q_table, sort_keys=True).encode()).hexdigest()[:12]
    bench_id = hashlib.sha256(json.dumps([asdict(cfg), q_hash], sort_keys=True).encode()).hexdigest()[:12]
    return {
        "benchmark_id": f"bench-{bench_id}",
        "q_table_hash": q_hash,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "config": {"eval": asdict(cfg), "train": q_policy["train_config"], "reward_weights": q_policy["reward_weights"],
                   "horizon_days": HORIZON, "held_out_seeds": [seeds[0], seeds[-1]],
                   "training_seeds": [train_lo, train_hi - 1]},
        "policies": {p: LABELS[p] for p in POLICIES},
        "scenario_count": len(seeds),
        "summary": summary,
        "paired_differences": paired,
        "by_condition": by_condition,
        "ranking_by_mean_cost": ranking,
        "rows": [{k: v for k, v in r.items()} for r in rows],
        "featured_seeds": {"q_worst_vs_rule": worst, "q_best_vs_rule": best},
        "replays": {str(s): {p: evaluate_one(s, p, q_table, weights, trace=True) for p in POLICIES} for s in (worst, best)},
        "eval_seconds": round(time.perf_counter() - t0, 1),
        "notes": [
            "All policies see the same observation and the same feasible action menu each day.",
            "Q-learning was trained on scenario seeds disjoint from the held-out evaluation seeds and frozen before evaluation.",
            "Total cost uses the reward weights: $15 per job-day, network freight dollars (including donor "
            "reorders), $0.25 per kit held per day, $15 per donor shortage job-day.",
        ],
    }


def save(name: str, data: dict) -> str:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    path = RESULTS_DIR / name
    path.write_text(json.dumps(data, separators=(",", ":")) + "\n")
    return str(path)
