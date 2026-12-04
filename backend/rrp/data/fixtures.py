"""Load and validate synthetic fixtures."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel, Field

from rrp.domain.models import InventoryRecord, Network, RepairJob, ReservePolicy, ShipmentRecord

FIXTURE_DIR = Path(__file__).parent / "fixtures"
RESULTS_DIR = Path(__file__).parent / "results"


def _load(name: str) -> dict:
    data = json.loads((FIXTURE_DIR / name).read_text())
    data.pop("_note", None)
    return data


@lru_cache(maxsize=1)
def load_network() -> Network:
    return Network.model_validate(_load("network.json"))


class DisruptionConfig(BaseModel):
    shipment_id: str
    delay_days: int = Field(ge=0, le=30)


class OptionConfig(BaseModel):
    id: str
    label: str
    route: str | None = None


class InterviewScenarioConfig(BaseModel):
    id: str
    name: str
    horizon_days: int = Field(ge=2, le=60)
    focus_location: str
    focus_part: str
    donor_location: str
    job_day_cost: float = Field(ge=0)
    inventory: list[InventoryRecord]
    reserves: list[ReservePolicy]
    shipments: list[ShipmentRecord]
    jobs: list[RepairJob]
    donor_extra_job: RepairJob
    disruption: DisruptionConfig
    options: list[OptionConfig]


@lru_cache(maxsize=1)
def load_interview_config() -> InterviewScenarioConfig:
    return InterviewScenarioConfig.model_validate(_load("interview_scenario.json"))


def load_json_fixture(name: str) -> dict:
    return _load(name)
