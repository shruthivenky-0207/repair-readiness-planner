"""Command line entry points: seed, train, benchmark."""

from __future__ import annotations

import argparse
import json


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m rrp.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("seed", help="Load fixtures and saved results into SQLite")
    tr = sub.add_parser("train", help="Train the Q-learning policy and save rrp/data/results/q_policy.json")
    tr.add_argument("--episodes", type=int, default=None)
    tr.add_argument("--scenarios", type=int, default=None, help="number of training scenario seeds")
    tr.add_argument("--seed", type=int, default=None, help="RNG seed for exploration and seed sampling")
    bm = sub.add_parser("benchmark", help="Evaluate frozen policies on held-out scenarios and save benchmark.json")
    bm.add_argument("--scenarios", type=int, default=None)
    args = parser.parse_args(argv)
    if args.cmd == "seed":
        from rrp.data.store import Store

        store = Store()
        print(json.dumps({"db": str(store.path), **store.seed()}, indent=2))
    elif args.cmd == "train":
        _train(args)
    elif args.cmd == "benchmark":
        _benchmark(args)



def _train(args) -> None:
    from rrp.learning.benchmark import TrainConfig, save, train

    cfg = TrainConfig()
    if args.episodes:
        cfg.episodes = args.episodes
    if args.scenarios:
        cfg.train_scenarios = args.scenarios
    if args.seed is not None:
        cfg.rng_seed = args.seed
    out = train(cfg)
    print(f"saved {save('q_policy.json', out)}: {out['states_visited']} states, {out['train_seconds']}s")


def _benchmark(args) -> None:
    from rrp.data.fixtures import RESULTS_DIR
    from rrp.data.store import Store
    from rrp.learning.benchmark import EvalConfig, benchmark, save

    q = json.loads((RESULTS_DIR / "q_policy.json").read_text())
    cfg = EvalConfig()
    if args.scenarios:
        cfg.scenarios = args.scenarios
    out = benchmark(q, cfg)
    out["q_policy"] = {k: v for k, v in q.items() if k != "q_table"}
    print(f"saved {save('benchmark.json', out)}")
    for p, s in out["summary"].items():
        print(f"  {p:14s} cost {s['total_cost']['mean']:8.1f}  job-days {s['job_days']['mean']:6.2f}  "
              f"freight {s['freight']['mean']:7.1f}")
    Store().seed()


if __name__ == "__main__":
    main()
