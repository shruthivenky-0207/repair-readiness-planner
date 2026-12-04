"""Opening stock and replenishment checked against small hand-calculated cases."""

import math

import pytest

from rrp.data.fixtures import load_network
from rrp.domain.models import Network, RepairJob
from rrp.planning.demand import batching_view, estimate_repair_demand, sample_demand
from rrp.planning.feasibility import round_to_pack
from rrp.planning.minmax import MinMaxPolicy, compute_minmax, inventory_position, jobs_at_risk
from rrp.planning.opening_stock import evaluate_plan, opening_stock, part_by_part_baseline, solve_opening_plan
from rrp.planning.pooling import pooling_analysis
from rrp.simulation.state import JobState, SimState, Shipment


def tiny_network(shared: bool = False) -> Network:
    """Two repair types. R1 needs A + F, R2 needs B + 2F. F is the shared fastener."""
    return Network.model_validate({
        "locations": [{"id": "SC", "name": "SC", "kind": "service_center", "x": 0, "z": 0, "storage_capacity": 100},
                      {"id": "DC", "name": "DC", "kind": "regional_dc", "x": 1, "z": 1, "storage_capacity": 1000}],
        "routes": [{"id": "STD", "source": "DC", "destination": "SC", "mode": "standard", "lead_days": 2,
                    "freight_fixed": 10, "freight_per_unit": 1}],
        "parts": [
            {"id": "A", "name": "A", "unit_cost": 10, "pack_size": 1, "storage_per_unit": 1, "criticality": "high"},
            {"id": "B", "name": "B", "unit_cost": 20, "pack_size": 1, "storage_per_unit": 1, "criticality": "high"},
            {"id": "F", "name": "F", "unit_cost": 1, "pack_size": 4, "storage_per_unit": 0.1, "criticality": "low"},
        ],
        "vehicle_groups": [{"id": "G", "name": "G"}],
        "repair_types": [
            {"id": "R1", "name": "R1", "weight": 1.0, "vehicle_groups": ["G"],
             "slots": [{"slot": "a", "qty": 1, "compatible": {"G": ["A"]}},
                       {"slot": "f", "qty": 1, "compatible": {"G": ["F"]}}]},
            {"id": "R2", "name": "R2", "weight": 2.0, "vehicle_groups": ["G"],
             "slots": [{"slot": "b", "qty": 1, "compatible": {"G": ["B"]}},
                       {"slot": "f", "qty": 2, "compatible": {"G": ["F"]}}]},
        ],
    })


# ---- CP-SAT opening stock ---------------------------------------------------

def test_cpsat_budget_limits_complete_kits():
    # Demand: 3 R1 jobs. Each kit costs A $10 + F $1, but F comes in packs of 4 ($4).
    # Budget $25: 2 A ($20) + one pack of F ($4) = $24 covers 2 jobs; a third A would exceed $25.
    net = tiny_network()
    plan = solve_opening_plan(net, None, budget=25, storage=100, supply={"A": 10, "B": 10, "F": 40},
                              fit_samples=[{("R1", "G"): 3, ("R2", "G"): 0}])
    assert plan["coverage_status"] == "OPTIMAL"
    assert plan["units"] == {"A": 2, "B": 0, "F": 4}
    assert plan["fit_objective_weighted_jobs"] == 2.0


def test_cpsat_prefers_lower_spend_at_equal_coverage():
    # Plenty of budget. Coverage is capped by demand (1 R1 job), so the second solve
    # must not buy anything beyond one A and one pack of F.
    net = tiny_network()
    plan = solve_opening_plan(net, None, budget=1000, storage=100, supply={"A": 10, "B": 10, "F": 40},
                              fit_samples=[{("R1", "G"): 1, ("R2", "G"): 0}])
    assert plan["units"] == {"A": 1, "B": 0, "F": 4}


def test_cpsat_allocates_shared_fastener_across_repair_types():
    # Supply limits F to one pack (4 units). R1 uses 1 F, R2 uses 2 F and has weight 2.
    # Demand 2 R1 + 2 R2. Best use of 4 F: 2 R2 (weight 4, 4 F) beats 2 R1 + 1 R2 (weight 4, 4 F)
    # only on spend: 2 R2 costs 2x$20+$4 = $44, 2 R1 + 1 R2 costs $20+$20+$4 = $44. Tie on both,
    # so assert the coverage value and the fastener cap rather than one allocation.
    net = tiny_network()
    plan = solve_opening_plan(net, None, budget=1000, storage=100, supply={"A": 10, "B": 10, "F": 4},
                              fit_samples=[{("R1", "G"): 2, ("R2", "G"): 2}])
    assert plan["units"]["F"] == 4
    assert plan["fit_objective_weighted_jobs"] == 4.0
    ev = evaluate_plan(net, plan["units"], [{("R1", "G"): 2, ("R2", "G"): 2}])
    used_f = ev["by_repair_type"]["R1"] * 2 * 1 + ev["by_repair_type"]["R2"] * 2 * 2
    assert used_f <= 4


def test_cpsat_respects_storage():
    net = tiny_network()
    plan = solve_opening_plan(net, None, budget=1000, storage=2.4, supply={"A": 10, "B": 10, "F": 40},
                              fit_samples=[{("R1", "G"): 5, ("R2", "G"): 0}])
    # each kit needs 1 storage for A, F pack of 4 needs 0.4: 2 A + 4 F = 2.4
    assert plan["units"]["A"] == 2 and plan["units"]["F"] == 4


def test_evaluate_plan_counts_complete_kits_only():
    net = tiny_network()
    # 5 A but only 4 F: at most 4 R1 jobs; 0 B means no R2
    ev = evaluate_plan(net, {"A": 5, "B": 0, "F": 4}, [{("R1", "G"): 6, ("R2", "G"): 1}])
    assert ev["jobs_covered_mean"] == 4
    assert ev["by_repair_type"]["R2"] == 0


def test_baseline_uses_same_budget_and_ignores_kits():
    net = tiny_network()
    from rrp.planning.demand import DemandEstimate
    est = DemandEstimate("SC", {("R1", "G"): 0.5, ("R2", "G"): 0.0}, [])
    base = part_by_part_baseline(net, est, budget=30, storage=100, supply={"A": 10, "B": 10, "F": 40},
                                 horizon_days=10)
    spend = sum(net.part(p).unit_cost * q for p, q in base["units"].items())
    assert spend <= 30


def test_full_opening_stock_beats_baseline_on_held_out_samples():
    r = opening_stock(budget=11000, eval_samples=60)
    cp, base = r["plans"]["cpsat"], r["plans"]["baseline"]
    assert cp["spend"] <= 11000 and base["spend"] <= 11000
    assert cp["storage_used"] <= cp["storage_capacity"]
    assert cp["evaluation"]["weighted_coverage"] > base["evaluation"]["weighted_coverage"]
    assert r["inputs"]["eval_seed"] != r["inputs"]["seed"]
    for p, q in cp["units"].items():
        assert q % load_network().part(p).pack_size == 0


def test_fit_and_eval_samples_differ():
    est = estimate_repair_demand()
    assert sample_demand(est, 28, 5, 7) != sample_demand(est, 28, 5, 10_007)


# ---- min/max and inventory position -----------------------------------------

def test_minmax_formula_hand_case():
    mm = compute_minmax(mu=1.0, sigma=1.0, lead_days=4, z=1.65, pack=1)
    assert mm.min_qty == math.ceil(4 + 1.65 * 2)  # 8
    assert mm.max_qty == 8 + 7
    mm2 = compute_minmax(mu=0.2, sigma=0.5, lead_days=3, z=1.0, pack=4)
    assert mm2.min_qty == math.ceil(0.6 + 0.5 * math.sqrt(3))  # 2
    assert mm2.max_qty == 2 + 4  # pack exceeds 0.2 x 7


def test_pack_rounding_and_cap():
    assert round_to_pack(5, 4) == 8
    assert round_to_pack(5, 4, cap=6) == 4
    assert round_to_pack(0, 4) == 0


def _state_with_jobs():
    net = tiny_network()
    s = SimState(net)
    s.add_stock("SC", "A", 3)
    s.add_stock("DC", "A", 50)
    s.add_stock("SC", "F", 100)
    # one job holds a reservation: 1 A reserved
    j0 = JobState(RepairJob(id="j0", location="SC", repair_type="R1", vehicle_group="G", requested_day=0))
    s.jobs["j0"] = j0
    assert s.try_reserve(j0)
    j0.status = "ready"
    # two due jobs without kits (backorders) and one scheduled future job
    for jid in ("j1", "j2"):
        s.jobs[jid] = JobState(RepairJob(id=jid, location="SC", repair_type="R1", vehicle_group="G", requested_day=0),
                               status="open")
    s.jobs["j3"] = JobState(RepairJob(id="j3", location="SC", repair_type="R1", vehicle_group="G", requested_day=2))
    s.on_hand[("SC", "A")] = 0  # free stock exhausted
    s.shipments.append(Shipment("S1", "STD", "DC", "SC", net.routes[0].mode, "A", 5, 0, 4, 0, "policy", 4))
    return s


def test_inventory_position_counts_each_unit_once():
    s = _state_with_jobs()
    ip = inventory_position(s, "SC", "A", day=0)
    # unreserved 0 + inbound 5 - backorders 2 (j1, j2). The reserved unit and j0 appear on neither side.
    assert ip == {**ip, "unreserved_on_hand": 0, "reserved": 1, "inbound": 5, "backorder": 2, "position": 3}


def test_jobs_at_risk_before_next_receipt():
    s = _state_with_jobs()
    # The inbound 5 arrive day 4. j3 is due day 2 and free stock is already owed to j1, j2.
    risk = jobs_at_risk(s, "SC", "A", day=0, next_receipt_day=3)
    assert [r["job_id"] for r in risk] == ["j3"]


def test_minmax_policy_orders_up_to_max_in_packs():
    s = _state_with_jobs()
    pol = MinMaxPolicy("SC", "A", "fixed", planned_mu=1.0, planned_sigma=1.0, z=1.0)
    plan = pol.plan(s, 0)
    # min = ceil(1*2 + 1*1*sqrt(2)) = 4, max = 4 + 7 = 11, position 3 <= 4, order 11 - 3 = 8
    assert plan["params"]["min"] == 4 and plan["params"]["max"] == 11
    assert plan["position"]["position"] == 3
    assert plan["qty"] == 8
    assert plan["eta_day"] == 2


# ---- demand views ------------------------------------------------------------

def test_batching_shows_orders_differ_from_demand():
    b = batching_view()["summary"]
    assert b["unmet_total"] > 0
    assert b["consumption_per_week"] < b["true_demand_per_week"]
    assert b["orders_cv"] > b["demand_cv"]


def test_pooling_sends_slow_expensive_contactor_to_dc():
    rows = {r["part"]: r for r in pooling_analysis()["parts"]}
    assert rows["HV-CONT"]["decision"] == "pool at DC"
    assert rows["KIT-DR"]["decision"] == "local"
    assert rows["HV-CONT"]["pooling_safety_stock_saving"] > 0


@pytest.mark.parametrize("mult", [0.5, 2.0])
def test_vehicle_mix_scales_demand(mult):
    base = estimate_repair_demand().jobs_per_day("RT-ARM")
    scaled = estimate_repair_demand({"V-SED": mult, "V-XOV": mult, "V-TRK": mult}).jobs_per_day("RT-ARM")
    assert scaled == pytest.approx(base * mult)
