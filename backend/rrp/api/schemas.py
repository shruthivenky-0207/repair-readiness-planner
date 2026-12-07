"""Request and response contracts. Routes validate here and delegate to planning/simulation layers."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class RunMeta(BaseModel):
    run_id: str
    input_hash: str
    engine_version: str
    created_at: str
    kind: str


class InterviewRunRequest(BaseModel):
    delay_days: int = Field(default=5, ge=0, le=20)
    donor_extra_job: bool = False
    job_day_cost: float | None = Field(default=None, ge=0, le=500)
    demand_extra_jobs: int = Field(default=0, ge=0, le=10)
    transfer_lead_days: int | None = Field(default=None, ge=1, le=10)
    expedite_lead_days: int | None = Field(default=None, ge=1, le=10)


class RunEnvelope(BaseModel):
    run: RunMeta
    result: dict[str, Any]


class OpeningStockRequest(BaseModel):
    budget: float = Field(default=11000, ge=500, le=100000)
    vehicle_mix: dict[str, float] = Field(
        default_factory=lambda: {"V-SED": 1.0, "V-XOV": 1.0, "V-TRK": 1.0},
        description="Multiplier on the synthetic vehicle population by group",
    )
    horizon_days: int = Field(default=28, ge=7, le=90)
    fit_samples: int = Field(default=24, ge=4, le=60)
    eval_samples: int = Field(default=200, ge=20, le=1000)
    seed: int = 7


class ReplenishmentRequest(BaseModel):
    location: str = "SC-PRR"
    part: str = "KIT-DR"
    demand_multiplier: float = Field(default=1.0, ge=0.2, le=4.0)
    lead_time_days: int | None = Field(default=None, ge=0, le=30)
    policy: str = Field(default="adaptive", pattern="^(fixed|adaptive)$")
    horizon_days: int = Field(default=28, ge=7, le=90)
    seed: int = 3


class OpeningNetworkRequest(BaseModel):
    budget: float = Field(default=18000, ge=4000, le=60000)
    warehouse_lead_days: int = Field(default=3, ge=0, le=14)
    critical_target: float | None = Field(default=None, ge=0, le=1)


class ReplenishmentCompareRequest(BaseModel):
    location: str = "SC-PRR"
    part: str = "KIT-DR"
    demand_multiplier: float = Field(default=1.0, ge=0.2, le=4.0)
    lead_time_days: int | None = Field(default=None, ge=0, le=30)
    horizon_days: int = Field(default=28, ge=7, le=90)
    seed: int = 3


class ExplainRequest(BaseModel):
    run_id: str
    intent: str = Field(description="A supported intent id, or auto to classify the question text")
    question: str | None = None
