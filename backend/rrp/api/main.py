"""FastAPI routes. Validation and serialization only; logic lives in planning and simulation."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from rrp.api.schemas import (ExplainRequest, InterviewRunRequest, OpeningStockRequest, ReplenishmentRequest,
                             RunEnvelope)
from rrp.planning.demand import batching_view, estimate_repair_demand
from rrp.planning.opening_stock import opening_stock
from rrp.planning.pooling import pooling_analysis
from rrp.simulation.replenishment import replenishment_run
from rrp.explain import INTERVIEW_INTENTS, classify, explain_interview
from rrp.data.fixtures import load_interview_config, load_network
from rrp.data.store import ENGINE_VERSION, Store
from rrp.simulation.scenario import ScenarioInputs, evaluate_interview

store: Store | None = None


def get_store() -> Store:
    global store
    if store is None:
        store = Store()
        store.seed()
    return store


@asynccontextmanager
async def lifespan(_app: FastAPI):
    get_store()
    yield


app = FastAPI(title="Repair Readiness Planner API", version=ENGINE_VERSION, lifespan=lifespan,
              description="Synthetic data. Independent portfolio project, not affiliated with any company.")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])


@app.get("/api/health")
def health() -> dict:
    s = get_store()
    return {"status": "ok", "engine_version": ENGINE_VERSION, "scenarios": s.scenario_ids(),
            "benchmark_available": s.latest_benchmark() is not None}


@app.get("/api/network")
def network() -> dict:
    net = load_network()
    cfg = load_interview_config()
    return {"network": net.model_dump(mode="json"), "interview": {
        "focus_location": cfg.focus_location, "focus_part": cfg.focus_part, "donor_location": cfg.donor_location}}


@app.post("/api/scenarios/interview/run", response_model=RunEnvelope)
def run_interview(req: InterviewRunRequest) -> RunEnvelope:
    params = req.model_dump()
    result = evaluate_interview(ScenarioInputs(**params))
    summary = {
        "recommended": result["ranking"]["recommended"],
        "donor_feasible_qty": result["donor_capacity"]["feasible_qty"],
        "options": {o["id"]: {"freight": o["metrics"]["freight"], "job_days": o["metrics"]["job_days_waiting"],
                              "earlier": o["jobs_ready_earlier_count"]} for o in result["options"]},
    }
    meta = get_store().save_run("interview", "interview_scenario", params, summary, result)
    return RunEnvelope(run=meta, result=result)


@app.get("/api/demand")
def demand() -> dict:
    est = estimate_repair_demand()
    return {"center": est.center, "rate_table": est.rate_table,
            "jobs_per_28d": {rt: round(est.jobs_per_day(rt) * 28, 2) for rt in sorted({k[0] for k in est.daily_rate})},
            "batching": batching_view()}


@app.post("/api/opening-stock", response_model=RunEnvelope)
def run_opening_stock(req: OpeningStockRequest) -> RunEnvelope:
    params = req.model_dump()
    result = opening_stock(**params)
    result["pooling"] = pooling_analysis(req.vehicle_mix)
    summary = {k: {"spend": v.get("spend"), "coverage": v.get("evaluation", {}).get("weighted_coverage")}
               for k, v in result["plans"].items()}
    meta = get_store().save_run("opening_stock", "demand", params, summary, result)
    return RunEnvelope(run=meta, result=result)


@app.post("/api/replenishment", response_model=RunEnvelope)
def run_replenishment(req: ReplenishmentRequest) -> RunEnvelope:
    net = load_network()
    if req.part not in {p.id for p in net.parts}:
        raise HTTPException(422, f"Unknown part {req.part}")
    if req.location not in {loc.id for loc in net.locations if loc.kind.value == "service_center"}:
        raise HTTPException(422, f"{req.location} is not a service center")
    params = req.model_dump()
    result = replenishment_run(**params)
    meta = get_store().save_run("replenishment", None, params, {"metrics": result["metrics"]}, result)
    return RunEnvelope(run=meta, result=result)


@app.get("/api/benchmarks/latest")
def latest_benchmark(include_rows: bool = False) -> dict:
    data = get_store().latest_benchmark()
    if data is None:
        raise HTTPException(404, "No saved benchmark. Run: cd backend && uv run python -m rrp.cli benchmark")
    out = {k: v for k, v in data.items() if k not in ("replays",) and (include_rows or k != "rows")}
    out["replay_seeds"] = sorted(int(s) for s in data.get("replays", {}))
    out["held_out_seed_list"] = sorted({r["seed"] for r in data.get("rows", [])})
    return out


@app.get("/api/benchmarks/replay/{seed}")
def benchmark_replay(seed: int) -> dict:
    """Replay one held-out seed for all three policies with the frozen Q-table, with full decision traces."""
    from rrp.data.fixtures import RESULTS_DIR
    from rrp.learning.benchmark import POLICIES, evaluate_one
    from rrp.learning.env import RewardWeights, make_spec
    import json as _json

    data = get_store().latest_benchmark()
    if data is None:
        raise HTTPException(404, "No saved benchmark")
    lo, hi = data["config"]["held_out_seeds"]
    if not lo <= seed <= hi:
        raise HTTPException(422, f"Seed must be a held-out seed between {lo} and {hi}")
    cached = data.get("replays", {}).get(str(seed))
    if cached is None:
        q = _json.loads((RESULTS_DIR / "q_policy.json").read_text())
        w = RewardWeights(**q["reward_weights"])
        cached = {p: evaluate_one(seed, p, q["q_table"], w, trace=True) for p in POLICIES}
    return {"seed": seed, "spec": make_spec(seed).as_dict(), "policies": cached,
            "benchmark_created": data.get("created_at"), "config": data["config"]}


_q_cache: dict | None = None


def _q_policy() -> dict:
    global _q_cache
    if _q_cache is None:
        import json as _json
        from rrp.data.fixtures import RESULTS_DIR
        _q_cache = _json.loads((RESULTS_DIR / "q_policy.json").read_text())
    return _q_cache


@app.get("/api/benchmarks/compare")
def benchmark_compare(seed: int, a: str, b: str, window: int = 7) -> dict:
    """Two policies on one held-out seed, aligned by day, with the first decision difference."""
    from rrp.learning.benchmark import POLICIES, evaluate_one
    from rrp.learning.env import FOCUS, PART, RewardWeights, make_spec
    from rrp.simulation.compare import compare_runs

    data = get_store().latest_benchmark()
    if data is None:
        raise HTTPException(404, "No saved benchmark. Run: make benchmark")
    for p in (a, b):
        if p not in POLICIES:
            raise HTTPException(422, f"Unknown policy {p}. Choose from {', '.join(POLICIES)}")
    lo, hi = data["config"]["held_out_seeds"]
    if not lo <= seed <= hi:
        raise HTTPException(422, f"Seed must be a held-out seed between {lo} and {hi}")
    q = _q_policy()
    w = RewardWeights(**q["reward_weights"])
    runs = {p: evaluate_one(seed, p, q["q_table"], w, trace=True) for p in (a, b)}
    cmp = compare_runs(runs[a], runs[b], FOCUS, PART, window, w.job_day)
    return {"seed": seed, "spec": make_spec(seed).as_dict(), "a": a, "b": b,
            "labels": {a: data["policies"].get(a, a), b: data["policies"].get(b, b)},
            "runs": runs, **cmp, "benchmark_id": data.get("benchmark_id")}


@app.get("/api/runs")
def list_runs(limit: int = 25) -> list[dict]:
    return get_store().list_runs(min(max(limit, 1), 200))


@app.get("/api/runs/{run_id}")
def get_run(run_id: str) -> dict:
    run = get_store().get_run(run_id)
    if run is None:
        raise HTTPException(404, f"Run {run_id} not found")
    return run


_explain_cache: dict[tuple[str, str, str, str], dict] = {}


@app.get("/api/explain/intents")
def explain_intents() -> dict:
    return {"interview": INTERVIEW_INTENTS}


@app.post("/api/explain")
def explain(req: ExplainRequest) -> dict:
    """Answer from a stored run. Cache keys include run id, input hash, engine version, and intent,
    so a changed scenario (which always creates a new run) can never reuse an old answer."""
    run = get_store().get_run(req.run_id)
    if run is None:
        raise HTTPException(404, f"Run {req.run_id} not found")
    if run["kind"] != "interview":
        raise HTTPException(400, "Explanations are available for interview scenario runs")
    intent = req.intent
    if intent == "auto":
        intent = classify(req.question or "") or "unsupported"
    key = (req.run_id, run["input_hash"], run["engine_version"], intent)
    cached = key in _explain_cache
    if not cached:
        _explain_cache[key] = explain_interview(run["result"], intent)
    return {**_explain_cache[key], "run_id": req.run_id, "input_hash": run["input_hash"], "cached": cached}
