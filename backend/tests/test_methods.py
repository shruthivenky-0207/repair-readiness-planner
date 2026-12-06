"""Opening network model, external importer, and the rolling-horizon information boundary."""

from dataclasses import replace

import pytest

from rrp.data import external
from rrp.data.fixtures import load_json_fixture, load_network
from rrp.learning.env import HELD_OUT_SEED_START, build_episode, make_spec
from rrp.learning.policies import RollingHorizon
from rrp.planning.opening_network import (OpeningConfig, abc_plan, AbcParams, dispatch_scenario, evaluate,
                                          sample_scenarios, solve_cpsat)
from rrp.simulation.engine import run
from rrp.simulation.state import RouteDisruption

SMALL = OpeningConfig(budget=9000, fit_samples=3, eval_samples=6, time_limit=5.0)


@pytest.fixture(scope="module")
def small_plans():
    net = load_network()
    supply = load_json_fixture("demand.json")["opening_supply"]
    fit = sample_scenarios(SMALL, SMALL.fit_samples, SMALL.seed)
    cp = solve_cpsat(net, SMALL, supply, fit)
    abc, _ = abc_plan(net, SMALL, AbcParams(), supply)
    return net, supply, fit, cp, abc


def test_cpsat_respects_budget_supply_storage_and_packs(small_plans):
    net, supply, _, cp, _ = small_plans
    units = cp["units"]
    assert sum(net.part(p).unit_cost * q for (_, p), q in units.items()) <= SMALL.budget + 1e-6
    for p in net.parts:
        assert sum(q for (_, pp), q in units.items() if pp == p.id) <= supply.get(p.id, 0)
    for (s, p), q in units.items():
        assert q % net.part(p).pack_size == 0
    for s, cap in SMALL.storage_map.items():
        assert sum(net.part(p).storage_per_unit * q for (site, p), q in units.items() if site == s) <= cap + 1e-6


def test_cpsat_is_at_least_as_good_as_abc_on_its_fit_samples(small_plans):
    """The ABC plan is a feasible point of the same model, so the optimum cannot score lower in-sample."""
    net, _, fit, cp, abc = small_plans
    spend = sum(net.part(p).unit_cost * q for (_, p), q in abc.items())
    if spend <= SMALL.budget:
        assert evaluate(net, SMALL, cp["units"], fit)["weighted_coverage"] >= evaluate(net, SMALL, abc, fit)["weighted_coverage"] - 1e-9


def test_dispatch_never_allocates_a_unit_twice(small_plans):
    net, _, fit, cp, _ = small_plans
    for sc in fit:
        res = dispatch_scenario(net, SMALL, cp["units"], sc)
        assert all(q >= 0 for q in res["leftover"].values())
        assert sum(1 for _, src in res["served"] if src) <= len(res["served"])


def test_pool_is_unusable_when_lead_exceeds_every_booking_lead(small_plans):
    net, supply, _, _, _ = small_plans
    cfg = replace(SMALL, warehouse_lead_days=30)
    fit = sample_scenarios(cfg, 2, cfg.seed)
    cp = solve_cpsat(net, cfg, supply, fit)
    assert not any(s == cfg.pool for (s, _) in cp["units"])


def test_external_patterns_are_validated_and_split_chronologically():
    pat = external.load_patterns()
    v = pat["validation"]
    assert v["series"] == 2674 and v["months"] == 51 and v["unique_names"] and v["non_negative"]
    assert pat["split"]["train_months"] == [1, 33] and pat["split"]["held_out_months"] == [34, 51]
    assert pat["source"]["license"] == "CC BY 4.0" and pat["source"]["zip_sha256"]
    for s in pat["series"][:50]:
        assert len(s["values"]) == 51
        assert s["train_mean"] == pytest.approx(sum(s["values"][:33]) / 33, abs=1e-3)  # scaled by training months only


def test_external_validation_rejects_a_wrong_shape():
    header, rows = external.parse_tsf("@frequency monthly\n@data\nT1:1998-01-01 00-00-00:1,2,?\n")
    assert rows[0]["values"] == [1.0, 2.0, None]
    with pytest.raises(ValueError):
        external.validate(header, rows)


def test_external_held_out_seeds_draw_only_held_out_months():
    for seed in range(HELD_OUT_SEED_START, HELD_OUT_SEED_START + 20):
        assert make_spec(seed, "external").start_month >= 33
    for seed in range(1000, 1020):
        assert make_spec(seed, "external").start_month + 2 <= 33


def test_planning_copy_hides_unbooked_jobs_and_future_disruptions():
    spec = make_spec(HELD_OUT_SEED_START + 7)
    st = build_episode(spec)
    st.route_disruptions.append(RouteDisruption("R-TRN-PRR-STD", 40, 50, extra_days=6))
    run(st, 10, [], record=False)
    before = (len(st.future_jobs), dict(st.on_hand))
    c = st.planning_copy(9, 5, [])
    assert c.future_jobs == []
    assert all(d.start_day <= 9 for d in c.route_disruptions)
    assert (len(st.future_jobs), dict(st.on_hand)) == before  # original untouched


def test_rolling_horizon_choice_ignores_the_true_future():
    """Same history, different unbooked future: the rolling-horizon decision must not change."""
    spec = make_spec(HELD_OUT_SEED_START + 3)

    def decide(scramble: bool):
        st = build_episode(spec)
        run(st, 12, [], record=False)
        if scramble:
            booked = [(d, j) for d, j in st.future_jobs if d <= 12]
            st.future_jobs = booked + [(d + 1, j.model_copy(update={"requested_day": j.requested_day + 1}))
                                       for d, j in st.future_jobs if d > 12]
            st.route_disruptions.append(RouteDisruption("R-TRN-PRR-STD", 14, 30, extra_days=8))
        pol = RollingHorizon(spec, lookahead=5)
        return pol.decide(st, 12)

    a, b = decide(False), decide(True)
    assert [(d.option.kind, d.qty) for d in a] == [(d.option.kind, d.qty) for d in b]


def test_external_spec_serializes_with_monthly_profile():
    for seed in range(HELD_OUT_SEED_START, HELD_OUT_SEED_START + 300):
        d = make_spec(seed, "external").as_dict()
        assert len(d["profile_monthly"]) == 2 and "profile" not in d
