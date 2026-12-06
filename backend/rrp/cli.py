"""Command line entry points: seed, import-external, train, benchmark."""

from __future__ import annotations

import argparse
import json


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m rrp.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("seed", help="Load fixtures and saved results into SQLite")
    ie = sub.add_parser("import-external", help="Download, validate, and derive the external car parts demand patterns")
    ie.add_argument("--force-download", action="store_true")
    tr = sub.add_parser("train", help="Train the Q-learning policy and save rrp/data/results/q_policy.json")
    tr.add_argument("--episodes", type=int, default=None)
    tr.add_argument("--scenarios", type=int, default=None, help="number of training scenario seeds")
    tr.add_argument("--seed", type=int, default=None, help="RNG seed for exploration and seed sampling")
    op = sub.add_parser("opening", help="Experiment 1: ABC versus CP-SAT opening stock over a budget and lead time grid")
    op.add_argument("--quick", action="store_true", help="default budget and lead time only")
    bm = sub.add_parser("benchmark", help="Experiments 2 and 3: operating policies on held-out scenarios")
    bm.add_argument("--scenarios", type=int, default=None)
    bm.add_argument("--workers", type=int, default=None)
    args = parser.parse_args(argv)
    if args.cmd == "seed":
        from rrp.data.store import Store

        store = Store()
        print(json.dumps({"db": str(store.path), **store.seed()}, indent=2))
    elif args.cmd == "import-external":
        from rrp.data.external import build

        out = build(args.force_download)
        print(json.dumps({k: out[k] for k in ("validation", "date_range", "split", "selection")}, indent=2))
        print(f"sha256 {out['source']['zip_sha256']}")
    elif args.cmd == "train":
        _train(args)
    elif args.cmd == "opening":
        _opening(args)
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


OPENING_BUDGETS = (12_000, 15_000, 18_000, 21_000)
OPENING_LEADS = (1, 3, 5, 8)


def _opening(args) -> None:
    import time
    from dataclasses import replace

    from rrp.learning.benchmark import save
    from rrp.planning.opening_network import OpeningConfig, opening_comparison
    from rrp.planning.opening_stock import opening_stock

    base = OpeningConfig()
    grid = [(base.budget, base.warehouse_lead_days)] if args.quick else [(b, l) for b in OPENING_BUDGETS for l in OPENING_LEADS]
    entries = {}
    for b, l in grid:
        t0 = time.perf_counter()
        r = opening_comparison(replace(base, budget=float(b), warehouse_lead_days=l))
        entries[f"{int(b)}|{l}"] = r
        d = r["difference_cpsat_minus_abc_pp"] or {}
        print(f"budget {b} lead {l}: ABC {r['plans']['abc']['evaluation']['weighted_coverage']:.3f} "
              f"CP-SAT {r['plans']['cpsat'].get('evaluation', {}).get('weighted_coverage', float('nan')):.3f} "
              f"(+{d.get('weighted_coverage')} pp) {time.perf_counter() - t0:.0f}s")
    hist = opening_stock(budget=11000)
    historical = {
        "label": "Earlier single-center check (Prairie Ridge only, no pool)",
        "metric": "Weighted complete-kit coverage of 28-day Poisson repair demand at Prairie Ridge, over "
                  f"{hist['inputs']['eval_samples']} held-out samples; denominator = weighted jobs demanded.",
        "budget": 11000,
        "cpsat": {"spend": hist["plans"]["cpsat"]["spend"], "weighted_coverage": hist["plans"]["cpsat"]["evaluation"]["weighted_coverage"]},
        "part_by_part": {"spend": hist["plans"]["baseline"]["spend"], "weighted_coverage": hist["plans"]["baseline"]["evaluation"]["weighted_coverage"]},
        "jobs_demanded_mean": hist["plans"]["cpsat"]["evaluation"]["jobs_demanded_mean"],
    }
    print(f"historical single-center: CP-SAT {historical['cpsat']}, part by part {historical['part_by_part']}")
    out = {"default_key": f"{int(base.budget)}|{base.warehouse_lead_days}", "budgets": sorted({int(b) for b, _ in grid}),
           "leads": sorted({l for _, l in grid}), "entries": entries, "historical_single_center": historical}
    print(f"saved {save('opening_grid.json', out)}")


def _benchmark(args) -> None:
    from rrp.data.fixtures import RESULTS_DIR
    from rrp.data.store import Store
    from rrp.learning.benchmark import EvalConfig, benchmark, save

    q = json.loads((RESULTS_DIR / "q_policy.json").read_text())
    cfg = EvalConfig()
    if args.scenarios:
        cfg.scenarios = args.scenarios
    if args.workers:
        cfg.workers = args.workers
    grid_path = RESULTS_DIR / "opening_grid.json"
    kits = None
    if grid_path.exists():
        grid = json.loads(grid_path.read_text())
        entry = grid["entries"][grid["default_key"]]
        kits = {k: entry["plans"][k]["units"].get("SC-PRR", {}).get("KIT-DR", 0)
                for k in ("abc", "cpsat") if not entry["plans"][k].get("infeasible")}
        print(f"lifecycle starting kits at Prairie Ridge from the {grid['default_key']} opening plans: {kits}")
    out = benchmark(q, cfg, lifecycle_start_kits=kits)
    out["q_policy"] = {k: v for k, v in q.items() if k != "q_table"}
    v1 = RESULTS_DIR / "benchmark_v1.json"
    if v1.exists():
        old = json.loads(v1.read_text())
        out["historical_v1"] = {"benchmark_id": old["benchmark_id"], "q_table_hash": old["q_table_hash"],
                                "scenario_count": old["scenario_count"],
                                "mean_total_cost": {p: v["total_cost"]["mean"] for p, v in old["summary"].items()},
                                "note": "First benchmark: three policies, demand regime read from the generator. "
                                        "Reproduced exactly before this revision; kept for reference only."}
    print(f"saved {save('benchmark.json', out)} in {out['eval_seconds']}s")
    Store().seed()


if __name__ == "__main__":
    main()
