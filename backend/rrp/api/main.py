"""FastAPI routes. Validation and serialization only; logic lives in planning and simulation."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from rrp.api.schemas import ExplainRequest, InterviewRunRequest, RunEnvelope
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
