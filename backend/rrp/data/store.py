"""SQLite persistence for scenario inputs, run history, and benchmark results."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from rrp.data.fixtures import FIXTURE_DIR, RESULTS_DIR

ENGINE_VERSION = "1.0.0"
DEFAULT_DB = Path(__file__).resolve().parents[2] / "var" / "rrp.sqlite"

SCHEMA = """
CREATE TABLE IF NOT EXISTS scenarios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    config_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    scenario_id TEXT,
    input_hash TEXT NOT NULL,
    params_json TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    result_json TEXT NOT NULL,
    engine_version TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS benchmarks (
    id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    results_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def input_hash(kind: str, params: dict) -> str:
    raw = json.dumps({"kind": kind, "params": params, "engine": ENGINE_VERSION}, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()[:12]


class Store:
    def __init__(self, path: str | Path | None = None):
        self.path = Path(path or os.environ.get("RRP_DB_PATH") or DEFAULT_DB)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        with self._conn() as c:
            c.executescript(SCHEMA)

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        return conn

    # Scenarios ----------------------------------------------------------
    def seed(self) -> dict:
        """Load fixtures and saved benchmark results. Safe to run repeatedly."""
        loaded = []
        with self._lock, self._conn() as c:
            for f in sorted(FIXTURE_DIR.glob("*.json")):
                data = json.loads(f.read_text())
                c.execute("INSERT OR REPLACE INTO scenarios VALUES (?,?,?,?)",
                          (f.stem, data.get("name", f.stem), json.dumps(data), _now()))
                loaded.append(f.stem)
            bench = RESULTS_DIR / "benchmark.json"
            if bench.exists():
                data = json.loads(bench.read_text())
                c.execute("INSERT OR REPLACE INTO benchmarks VALUES (?,?,?,?)",
                          ("latest", json.dumps(data.get("config", {})), json.dumps(data), _now()))
        return {"scenarios": loaded, "benchmark_loaded": bench.exists()}

    def scenario_ids(self) -> list[str]:
        with self._conn() as c:
            return [r["id"] for r in c.execute("SELECT id FROM scenarios ORDER BY id")]

    # Runs ---------------------------------------------------------------
    def save_run(self, kind: str, scenario_id: str | None, params: dict, summary: dict, result: dict) -> dict:
        h = input_hash(kind, params)
        created = _now()
        with self._lock, self._conn() as c:
            cur = c.execute(
                "INSERT INTO runs (kind, scenario_id, input_hash, params_json, summary_json, result_json,"
                " engine_version, created_at) VALUES (?,?,?,?,?,?,?,?)",
                (kind, scenario_id, h, json.dumps(params), json.dumps(summary), json.dumps(result),
                 ENGINE_VERSION, created))
            run_id = cur.lastrowid
        return {"run_id": f"run-{run_id:05d}", "input_hash": h, "engine_version": ENGINE_VERSION,
                "created_at": created, "kind": kind}

    def list_runs(self, limit: int = 25) -> list[dict]:
        with self._conn() as c:
            rows = c.execute("SELECT id, kind, scenario_id, input_hash, params_json, summary_json, engine_version,"
                             " created_at FROM runs ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [{"run_id": f"run-{r['id']:05d}", "kind": r["kind"], "scenario_id": r["scenario_id"],
                 "input_hash": r["input_hash"], "params": json.loads(r["params_json"]),
                 "summary": json.loads(r["summary_json"]), "engine_version": r["engine_version"],
                 "created_at": r["created_at"]} for r in rows]

    def get_run(self, run_id: str) -> dict | None:
        try:
            num = int(run_id.split("-")[-1])
        except ValueError:
            return None
        with self._conn() as c:
            r = c.execute("SELECT * FROM runs WHERE id = ?", (num,)).fetchone()
        if not r:
            return None
        return {"run_id": run_id, "kind": r["kind"], "input_hash": r["input_hash"],
                "params": json.loads(r["params_json"]), "result": json.loads(r["result_json"]),
                "engine_version": r["engine_version"], "created_at": r["created_at"]}

    # Benchmarks ---------------------------------------------------------
    def latest_benchmark(self) -> dict | None:
        with self._conn() as c:
            r = c.execute("SELECT results_json FROM benchmarks WHERE id = 'latest'").fetchone()
        if r:
            return json.loads(r["results_json"])
        bench = RESULTS_DIR / "benchmark.json"
        return json.loads(bench.read_text()) if bench.exists() else None
