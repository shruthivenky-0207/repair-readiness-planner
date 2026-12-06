"""Train the Q-learning policy and benchmark four operating policies on held-out scenarios.

    python -m rrp.cli train       # writes rrp/data/results/q_policy.json
    python -m rrp.cli benchmark   # writes rrp/data/results/benchmark.json from the frozen policy

Experiments (opening stock, experiment 1, lives in rrp.planning.opening_network):
  2. daily operations: all four policies from identical inventory and open orders, per dataset
  3. lifecycle: each opening allocation's mounting kits at Prairie Ridge as the starting stock,
     crossed with all four policies, on the same seeds and horizon

Every run of a seed sees the same exogenous stream (job arrivals, route delays, demand level,
donor schedule changes), generated from the seed alone.
"""

from __future__ import annotations

import hashlib
import itertools
import json
import math
import time
from datetime import datetime, timezone
import os
from concurrent.futures import ProcessPoolExecutor
from dataclasses import asdict, dataclass, field, replace

import numpy as np

from rrp.data.fixtures import RESULTS_DIR
from rrp.learning.env import DATASETS, DONOR, FOCUS, HORIZON, PART, RewardWeights, build_episode, make_spec
from rrp.learning.policies import (ACTIONS, STATE_DOC, AdaptiveRule, FixedMinMax, QLearner, RollingHorizon,
                                   donor_background)
from rrp.simulation.engine import job_metrics, run

POLICIES = ["fixed_minmax", "adaptive_rule", "rolling_horizon", "q_learning"]
LABELS = {"fixed_minmax": "Fixed min/max", "adaptive_rule": "Adaptive min/max + recovery rule",
          "rolling_horizon": "Rolling horizon", "q_learning": "Q-learning"}
JOB_DAY_SENSITIVITY = [5, 10, 15, 20, 30, 45]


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


@dataclass
class EvalConfig:
    held_out_seed_start: int = 50_000
    scenarios: int = 300
    datasets: tuple[str, ...] = DATASETS
    lookahead_candidates: tuple[int, ...] = (3, 5, 7)
    tune_seeds: int = 40  # training seeds used to pick the rolling-horizon lookahead
    lifecycle_dataset: str = "synthetic"
    workers: int = field(default_factory=lambda: min(8, os.cpu_count() or 1))


def make_policy(name: str, spec, q_table: dict | None, weights: RewardWeights, trace: bool = False, lookahead: int = 5):
    if name == "fixed_minmax":
        return FixedMinMax(spec, weights=weights, trace=trace)
    if name == "adaptive_rule":
        return AdaptiveRule(spec, weights=weights, trace=trace)
    if name == "rolling_horizon":
        return RollingHorizon(spec, lookahead=lookahead, weights=weights, trace=trace)
    if name == "q_learning":
        frozen = {k: list(v) for k, v in (q_table or {}).items()}
        return QLearner(spec, frozen, epsilon=0.0, learning=False, weights=weights, trace=trace)
    raise ValueError(name)


def evaluate_one(seed: int, policy: str, q_table: dict | None, weights: RewardWeights, trace: bool = False,
                 dataset: str = "synthetic", start_kits: int | None = None, lookahead: int = 5) -> dict:
    spec = make_spec(seed, dataset)
    if start_kits is not None:
        spec = replace(spec, start_kits=start_kits)
    st = build_episode(spec)
    pol = make_policy(policy, spec, q_table, weights, trace, lookahead)
    sim = run(st, spec.horizon, [donor_background(spec), pol], record=trace, parts_of_interest={PART})
    focus = job_metrics(st, FOCUS, spec.horizon)
    donor = job_metrics(st, DONOR, spec.horizon)
    w = weights
    system_freight = st.freight_spent  # includes the donor's own reorders after transfers
    parts = {"waiting": w.job_day * focus["job_days_waiting"], "freight": w.freight * system_freight,
             "holding": w.holding_per_kit_day * pol.kit_days, "donor": w.donor_job_day * donor["job_days_waiting"]}
    lat = sorted(pol.latency_ms)
    row = {
        "seed": seed, "policy": policy, "dataset": dataset, "start_kits": spec.start_kits, "conditions": spec.conditions,
        "job_days": focus["job_days_waiting"], "parts_ready_rate": focus["parts_ready_rate"],
        "freight": round(system_freight, 2), "focus_freight": round(pol.freight, 2),
        "avg_inventory_value": round(pol.kit_days / spec.horizon * 18.0, 2),
        "avg_kits_on_hand": round(pol.kit_days / spec.horizon, 2), "kit_days": pol.kit_days,
        "holding_cost": round(parts["holding"], 2),
        "donor_shortage_job_days": donor["job_days_waiting"], "unresolved_backlog": focus["unresolved_backlog"],
        "jobs": focus["jobs"], "jobs_due": focus["jobs_due"], "on_time_jobs": focus["on_time_jobs"],
        "overdue_at_close": focus["overdue_at_close"], "ended_with_overdue": 1 if focus["overdue_at_close"] else 0,
        "donor_jobs": donor["jobs"], "kit_days_note": "kits on hand plus reserved at Prairie Ridge, counted at each day's planning step",
        "total_cost": round(sum(parts.values()), 2),
        "cost_parts": {k: round(v, 2) for k, v in parts.items()},
        "latency_ms_mean": round(sum(lat) / len(lat), 3) if lat else 0.0,
        "latency_ms_p95": round(lat[int(0.95 * (len(lat) - 1))], 3) if lat else 0.0,
    }
    if trace:
        row["frames"] = [_slim(f) for f in sim.frames]
        row["decisions"] = pol.records
        row["spec"] = spec.as_dict()
        row["events"] = [{"day": e.day, "kind": e.kind, "location": e.location, "text": e.text, "qty": e.qty,
                          "part": e.part} for e in sim.events
                         if e.kind in ("delay", "dispatch", "receipt", "ready", "rejected")
                         and e.location in (FOCUS, DONOR, "DC-TRN") and (e.part in (PART, "") or e.kind == "ready")]
    return row


def _slim(frame: dict) -> dict:
    keep = (FOCUS, DONOR, "DC-TRN")
    return {"day": frame["day"], "freight_to_date": frame.get("freight_to_date", 0.0),
            "locations": {k: {**v, "parts": {p: x for p, x in v["parts"].items() if p == PART}}
                          for k, v in frame["locations"].items() if k in keep},
            "shipments": [s for s in frame["shipments"] if s["part"] == PART]}


def _mean_or_none(values: list) -> float | None:
    v = [x for x in values if x is not None]
    return round(float(np.mean(v)), 3) if v else None


def _stats(values: list[float | None]) -> dict:
    """Mean, sample sd, normal-approximation 95% half-width (1.96 sd / sqrt n), median, p90.
    None values (for example an on-time rate with no jobs due) are left out and `n` says how many were used."""
    a = np.array([v for v in values if v is not None], dtype=float)
    n = len(a)
    if n == 0:
        return {"mean": None, "sd": 0.0, "ci95": 0.0, "median": None, "p90": None, "n": 0, "lo": None, "hi": None}
    sd = float(a.std(ddof=1)) if n > 1 else 0.0
    mean, half = float(a.mean()), (1.96 * sd / math.sqrt(n) if n else 0.0)
    # interval ends come from unrounded values, so a displayed bound never depends on rounding the mean and half-width first
    return {"mean": round(mean, 3), "sd": round(sd, 3), "ci95": round(half, 3),
            "median": round(float(np.median(a)), 3), "p90": round(float(np.percentile(a, 90)), 3), "n": n,
            "lo": round(mean - half, 4), "hi": round(mean + half, 4)}


METRICS = ["total_cost", "job_days", "parts_ready_rate", "freight", "holding_cost", "avg_inventory_value",
           "donor_shortage_job_days", "unresolved_backlog", "overdue_at_close", "ended_with_overdue"]
TIE_CENTS = 0.005  # two scenario costs within half a cent are a tie

_worker_q: dict | None = None


def _init_worker(q_table: dict) -> None:
    global _worker_q
    _worker_q = q_table


def _task(args: tuple) -> dict:
    seed, policy, weights, dataset, start_kits, lookahead = args
    return evaluate_one(seed, policy, _worker_q, RewardWeights(**weights), dataset=dataset, start_kits=start_kits,
                        lookahead=lookahead)


def run_tasks(tasks: list[tuple], q_table: dict, workers: int) -> list[dict]:
    """Evaluate in parallel. Results do not depend on worker count: each task is seeded by its own seed."""
    if workers <= 1:
        _init_worker(q_table)
        return [_task(t) for t in tasks]
    with ProcessPoolExecutor(max_workers=workers, initializer=_init_worker, initargs=(q_table,)) as ex:
        return list(ex.map(_task, tasks, chunksize=8))


def tune_lookahead(q_table: dict, weights: RewardWeights, cfg: EvalConfig, train_lo: int) -> dict:
    """Pick the rolling-horizon lookahead on training seeds only, then freeze it."""
    seeds = [train_lo + i for i in range(cfg.tune_seeds)]
    tasks = [(s, "rolling_horizon", asdict(weights), "synthetic", None, h) for h in cfg.lookahead_candidates for s in seeds]
    rows = run_tasks(tasks, q_table, cfg.workers)
    means = {h: round(float(np.mean([r["total_cost"] for r in rows[i * len(seeds):(i + 1) * len(seeds)]])), 2)
             for i, h in enumerate(cfg.lookahead_candidates)}
    best = min(means, key=lambda h: (means[h], h))
    return {"lookahead_days": best, "mean_cost_by_lookahead": means, "tuning_seeds": [seeds[0], seeds[-1]]}


def summarize(rows: list[dict], policies: list[str], seeds: list[int], key=lambda r: r["policy"]) -> dict:
    by = {p: {r["seed"]: r for r in rows if key(r) == p} for p in policies}
    summary = {p: {m: _stats([by[p][s][m] for s in seeds]) for m in METRICS} for p in policies}
    summary_parts = {p: {k: round(float(np.mean([by[p][s]["cost_parts"][k] for s in seeds])), 4)
                         for k in ("waiting", "freight", "holding", "donor")} for p in policies}
    service = {p: {"jobs": int(sum(by[p][s]["jobs"] for s in seeds)),
                   "jobs_due": int(sum(by[p][s]["jobs_due"] for s in seeds)),
                   "on_time_jobs": int(sum(by[p][s]["on_time_jobs"] for s in seeds)),
                   "scenarios_with_jobs_due": int(sum(1 for s in seeds if by[p][s]["jobs_due"] > 0)),
                   "scenarios_ending_overdue": int(sum(by[p][s]["ended_with_overdue"] for s in seeds))}
               for p in policies}
    for p in policies:
        sv = service[p]
        sv["pooled_on_time_rate"] = round(sv["on_time_jobs"] / sv["jobs_due"], 4) if sv["jobs_due"] else None
    ranking = sorted(policies, key=lambda p: summary[p]["total_cost"]["mean"])
    paired = {}
    for a, b in itertools.combinations(ranking, 2):
        diff = lambda m, s: None if by[a][s][m] is None or by[b][s][m] is None else by[a][s][m] - by[b][s][m]  # noqa: E731
        d = {m: _stats([diff(m, s) for s in seeds]) for m in METRICS}
        gaps = [by[a][s]["total_cost"] - by[b][s]["total_cost"] for s in seeds]
        d["a_better_cost_share"] = round(float(np.mean([g < -TIE_CENTS for g in gaps])), 3)
        d["outcomes"] = {"a_lower": sum(1 for g in gaps if g < -TIE_CENTS), "tie": sum(1 for g in gaps if abs(g) <= TIE_CENTS),
                         "b_lower": sum(1 for g in gaps if g > TIE_CENTS), "scenarios": len(gaps),
                         "tie_rule": "costs within $0.005 (equal to the cent) are a tie"}
        paired[f"{a} - {b}"] = d
    conditions = sorted({c for r in rows for c in r["conditions"]})
    by_condition = {}
    for c in conditions:
        cs = [s for s in seeds if c in by[policies[0]][s]["conditions"]]
        by_condition[c] = {"scenarios": len(cs), **{p: {m: _mean_or_none([by[p][s][m] for s in cs])
                                                         for m in ("total_cost", "job_days", "freight", "parts_ready_rate",
                                                                   "donor_shortage_job_days")} for p in policies}}
    any_disruption = [s for s in seeds if "route delay" in by[policies[0]][s]["conditions"] or "donor change" in by[policies[0]][s]["conditions"]]
    normal = [s for s in seeds if s not in set(any_disruption)]
    split = {}
    for name, ss in (("no route delay or donor change", normal), ("route delay or donor change", any_disruption)):
        split[name] = {"scenarios": len(ss), **{p: round(float(np.mean([by[p][s]["total_cost"] for s in ss])), 2) if ss else None
                                                for p in policies}}
    sensitivity = []
    for v in JOB_DAY_SENSITIVITY:
        costs = {p: round(float(np.mean([by[p][s]["cost_parts"]["freight"] + by[p][s]["cost_parts"]["holding"]
                                          + v * (by[p][s]["job_days"] + by[p][s]["donor_shortage_job_days"])
                                          for s in seeds])), 2) for p in policies}
        sensitivity.append({"job_day_cost": v, "mean_cost": costs, "ranking": sorted(policies, key=lambda p: costs[p])})
    latency = {p: {"mean_ms": round(float(np.mean([by[p][s]["latency_ms_mean"] for s in seeds])), 3),
                   "p95_ms": round(float(np.percentile([by[p][s]["latency_ms_p95"] for s in seeds], 95)), 3)} for p in policies}
    return {"scenario_count": len(seeds), "summary": summary, "service": service, "cost_parts_mean": summary_parts,
            "ci_method": "paired difference per scenario; mean plus or minus 1.96 x sample sd / sqrt(n), normal approximation",
            "ranking_by_mean_cost": ranking,
            "paired_differences": paired, "by_condition": by_condition, "normal_vs_disrupted": split,
            "job_day_sensitivity": sensitivity, "decision_latency": latency}


def pair_examples(rows: list[dict], seeds: list[int], policies: list[str]) -> dict:
    """For each policy against each baseline: the scenario where it loses most and where it wins most,
    by full-run modeled operating cost (policy minus baseline). Ties break to the lower seed."""
    by = {p: {r["seed"]: r for r in rows if r["policy"] == p} for p in policies}
    out = {}
    for p in policies:
        for b in policies:
            if p == b:
                continue
            gaps = [(round(by[p][s]["total_cost"] - by[b][s]["total_cost"], 2), s) for s in seeds]
            loss = max(gaps, key=lambda g: (g[0], -g[1]))
            win = min(gaps, key=lambda g: (g[0], g[1]))
            out[f"{p}|{b}"] = {"largest_loss": {"seed": loss[1], "gap": loss[0]} if loss[0] > 0.005 else None,
                               "largest_win": {"seed": win[1], "gap": win[0]} if win[0] < -0.005 else None}
    return out


def featured(rows: list[dict], seeds: list[int], ranking: list[str]) -> dict:
    by = {p: {r["seed"]: r for r in rows if r["policy"] == p} for p in POLICIES}
    gap = lambda a, b, s: by[a][s]["total_cost"] - by[b][s]["total_cost"]  # noqa: E731
    out = {"q_worst_vs_rule": max(seeds, key=lambda s: gap("q_learning", "adaptive_rule", s)),
           "q_best_vs_rule": min(seeds, key=lambda s: gap("q_learning", "adaptive_rule", s))}
    top, second = ranking[0], ranking[1]
    out["top_policy_worst"] = {"seed": max(seeds, key=lambda s: gap(top, second, s)), "policy": top, "versus": second}
    out["top_policy_worst"]["cost_gap"] = round(gap(top, second, out["top_policy_worst"]["seed"]), 2)
    out["q_worst_vs_rule_gap"] = round(gap("q_learning", "adaptive_rule", out["q_worst_vs_rule"]), 2)
    return out


def benchmark(q_policy: dict, cfg: EvalConfig | None = None, progress: bool = True,
              lifecycle_start_kits: dict[str, int] | None = None) -> dict:
    cfg = cfg or EvalConfig()
    weights = RewardWeights(**q_policy["reward_weights"])
    q_table = q_policy["q_table"]
    seeds = [cfg.held_out_seed_start + i for i in range(cfg.scenarios)]
    train_lo = q_policy["train_config"]["train_seed_start"]
    train_hi = train_lo + q_policy["train_config"]["train_scenarios"]
    assert not any(train_lo <= s < train_hi for s in seeds), "held-out seeds overlap training seeds"
    t0 = time.perf_counter()
    tuned = tune_lookahead(q_table, weights, cfg, train_lo)
    h = tuned["lookahead_days"]
    if progress:
        print(f"rolling horizon lookahead {h} days (training seeds), costs {tuned['mean_cost_by_lookahead']}")
    w = asdict(weights)
    datasets = {}
    for ds in cfg.datasets:
        rows = run_tasks([(s, p, w, ds, None, h) for s in seeds for p in POLICIES], q_table, cfg.workers)
        block = summarize(rows, POLICIES, seeds)
        block["featured_seeds"] = featured(rows, seeds, block["ranking_by_mean_cost"])
        block["pair_examples"] = pair_examples(rows, seeds, POLICIES)
        block["held_out_seed_list"] = seeds
        block["rows"] = [{k: v for k, v in r.items() if k not in ("cost_parts",)} | {"cost_parts": r["cost_parts"]} for r in rows]
        datasets[ds] = block
        if progress:
            print(f"{ds}: " + ", ".join(f"{p} {block['summary'][p]['total_cost']['mean']:.1f}" for p in block["ranking_by_mean_cost"]))
    lifecycle = None
    if lifecycle_start_kits:
        combos = [(plan, kits, p) for plan, kits in lifecycle_start_kits.items() for p in POLICIES]
        rows = run_tasks([(s, p, w, cfg.lifecycle_dataset, kits, h) for plan, kits, p in combos for s in seeds], q_table, cfg.workers)
        for r in rows:
            r["combo"] = next(f"{plan}|{r['policy']}" for plan, kits, p in combos if p == r["policy"] and kits == r["start_kits"])
        keys = [f"{plan}|{p}" for plan, _, p in combos]
        lc = summarize(rows, keys, seeds, key=lambda r: r["combo"])
        lifecycle = {"dataset": cfg.lifecycle_dataset, "start_kits": lifecycle_start_kits, "combos": keys,
                     "scenario_count": len(seeds), "summary": {k: {m: lc["summary"][k][m] for m in ("total_cost", "job_days", "freight", "holding_cost", "parts_ready_rate")} for k in keys},
                     "ranking_by_mean_cost": lc["ranking_by_mean_cost"],
                     "paired_opening_effect": {p: {m: _stats([next(r for r in rows if r["seed"] == s and r["combo"] == f"cpsat|{p}")[m]
                                                               - next(r for r in rows if r["seed"] == s and r["combo"] == f"abc|{p}")[m]
                                                               for s in seeds]) for m in ("total_cost", "job_days")}
                                               for p in POLICIES} if {"abc", "cpsat"} <= set(lifecycle_start_kits) else None}
        if progress:
            print("lifecycle: " + ", ".join(f"{k} {lc['summary'][k]['total_cost']['mean']:.1f}" for k in lc["ranking_by_mean_cost"]))
    q_hash = hashlib.sha256(json.dumps(q_table, sort_keys=True).encode()).hexdigest()[:12]
    cfg_d = {k: v for k, v in asdict(cfg).items() if k != "workers"}
    bench_id = hashlib.sha256(json.dumps([cfg_d, q_hash, lifecycle_start_kits], sort_keys=True).encode()).hexdigest()[:12]
    return {
        "benchmark_id": f"bench-{bench_id}",
        "q_table_hash": q_hash,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "config": {"eval": cfg_d, "train": q_policy["train_config"], "reward_weights": q_policy["reward_weights"],
                   "horizon_days": HORIZON, "held_out_seeds": [seeds[0], seeds[-1]],
                   "training_seeds": [train_lo, train_hi - 1], "rolling_horizon": tuned,
                   "setup": f"Python, {cfg.workers} worker processes; latency is wall time per daily decision"},
        "policies": dict(LABELS),
        "datasets": datasets,
        "lifecycle": lifecycle,
        "eval_seconds": round(time.perf_counter() - t0, 1),
        "notes": [
            "All policies see the same observation and the same feasible action menu each day, built by rrp.planning.feasibility.",
            "Q-learning trained on synthetic seeds 1000 to 1399 and was frozen before evaluation. On the external dataset it is "
            "evaluated without retraining.",
            "The rolling-horizon lookahead was picked on training seeds and frozen. Its lookahead sees booked jobs and a forecast "
            "from observed bookings, never unbooked jobs or disruptions that have not started.",
            "Modeled operating cost: $15 per waiting job-day at Prairie Ridge, network freight dollars including donor reorders, "
            "$0.25 per kit held per day, and $15 per donor shortage job-day. Opening stock spend is reported separately.",
            "Only the mounting kit is simulated. Actuators are held ample so the experiment isolates the kit decision; "
            "every policy gets the same treatment of parts outside that scope.",
        ],
    }


def save(name: str, data: dict) -> str:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    path = RESULTS_DIR / name
    path.write_text(json.dumps(data, separators=(",", ":")) + "\n")
    return str(path)
