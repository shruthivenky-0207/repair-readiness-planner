"""Domain models for the synthetic service parts network.

These are validated configuration objects. Mutable simulation state lives in
rrp.simulation.state so the configuration stays immutable during a run.
"""

from __future__ import annotations

from enum import Enum

from pydantic import BaseModel, Field, model_validator


class LocationKind(str, Enum):
    SERVICE_CENTER = "service_center"
    REGIONAL_DC = "regional_dc"
    UPSTREAM_DC = "upstream_dc"


class Location(BaseModel):
    id: str
    name: str
    kind: LocationKind
    x: float
    z: float
    storage_capacity: float = Field(description="Storage units available for parts")
    description: str = ""


class RouteMode(str, Enum):
    STANDARD = "standard"
    EXPEDITE = "expedite"
    TRANSFER = "transfer"


class Route(BaseModel):
    id: str
    source: str
    destination: str
    mode: RouteMode
    lead_days: int = Field(ge=0)
    freight_fixed: float = Field(ge=0, description="Charged once per shipment")
    freight_per_unit: float = Field(ge=0)

    def freight(self, qty: int) -> float:
        return self.freight_fixed + self.freight_per_unit * qty


class Criticality(str, Enum):
    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"


class Part(BaseModel):
    id: str
    name: str
    unit_cost: float = Field(gt=0)
    pack_size: int = Field(ge=1)
    storage_per_unit: float = Field(gt=0)
    criticality: Criticality
    color: str = "#888888"


class VehicleGroup(BaseModel):
    id: str
    name: str
    description: str = ""


class RequirementSlot(BaseModel):
    """One line of a repair kit. Any compatible part for the vehicle group fills it."""

    slot: str
    qty: int = Field(ge=1)
    compatible: dict[str, list[str]] = Field(
        description="vehicle group id -> ordered list of compatible part ids"
    )


class RepairType(BaseModel):
    id: str
    name: str
    weight: float = Field(gt=0, description="Coverage weight, e.g. safety or customer impact")
    vehicle_groups: list[str]
    slots: list[RequirementSlot]

    @model_validator(mode="after")
    def _groups_covered(self) -> "RepairType":
        for slot in self.slots:
            missing = set(self.vehicle_groups) - set(slot.compatible)
            if missing:
                raise ValueError(f"{self.id}/{slot.slot} lacks compatible parts for {missing}")
        return self

    def parts_used(self) -> set[str]:
        return {p for s in self.slots for parts in s.compatible.values() for p in parts}


class Network(BaseModel):
    locations: list[Location]
    routes: list[Route]
    parts: list[Part]
    vehicle_groups: list[VehicleGroup]
    repair_types: list[RepairType]

    @model_validator(mode="after")
    def _references(self) -> "Network":
        loc_ids = {loc.id for loc in self.locations}
        part_ids = {p.id for p in self.parts}
        group_ids = {g.id for g in self.vehicle_groups}
        for r in self.routes:
            if r.source not in loc_ids or r.destination not in loc_ids:
                raise ValueError(f"route {r.id} references an unknown location")
        for rt in self.repair_types:
            for g in rt.vehicle_groups:
                if g not in group_ids:
                    raise ValueError(f"{rt.id} references unknown vehicle group {g}")
            unknown = rt.parts_used() - part_ids
            if unknown:
                raise ValueError(f"{rt.id} references unknown parts {unknown}")
        return self

    # Lookups -------------------------------------------------------------
    def location(self, loc_id: str) -> Location:
        return next(loc for loc in self.locations if loc.id == loc_id)

    def part(self, part_id: str) -> Part:
        return next(p for p in self.parts if p.id == part_id)

    def repair_type(self, rt_id: str) -> RepairType:
        return next(rt for rt in self.repair_types if rt.id == rt_id)

    def route(self, source: str, destination: str, mode: RouteMode) -> Route | None:
        for r in self.routes:
            if r.source == source and r.destination == destination and r.mode == mode:
                return r
        return None


class RepairJob(BaseModel):
    """A customer repair request at a service center. Not a parts order."""

    id: str
    location: str
    repair_type: str
    vehicle_group: str
    requested_day: int
    service_days: int = Field(default=1, ge=1)
    label: str = ""


class InventoryRecord(BaseModel):
    location: str
    part: str
    on_hand: int = Field(ge=0)


class ShipmentRecord(BaseModel):
    """A field parts order already in motion at the snapshot."""

    id: str
    route: str
    part: str
    qty: int = Field(ge=1)
    dispatch_day: int
    eta_day: int
    note: str = ""


class ReservePolicy(BaseModel):
    location: str
    part: str
    protected_qty: int = Field(ge=0)
