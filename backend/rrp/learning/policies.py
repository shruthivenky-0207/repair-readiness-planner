"""Policies compared in the benchmark.

All three receive the same Observation and the same action menu, built from
the shared feasibility layer with the same quantity rules:

  replenish  order up to the adaptive max (standard route), whole packs
  transfer   min(kits needed before the next receipt, donor transferable qty)
  expedite   kits needed before the next receipt (expedite route)

How each policy picks from the menu:

  fixed_minmax      replenish when position <= min from the planning estimate; never recovers
  adaptive_rule     replenish when position <= adaptive min; if kits are needed before a receipt
                    that is two or more days away, transfer when the donor covers at least half
                    the need, otherwise expedite
  rolling_horizon   for each feasible action, simulate the next few days on a copy of the state that
                    holds only what is known today (unbooked jobs replaced by a forecast from observed
                    bookings, future disruptions removed, today's route conditions assumed to persist),
                    with the adaptive rule playing the later days; take the action with the lowest
                    modeled cost and replan tomorrow
  q_learning        greedy action from the frozen Q-table for the discretized state
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

import time

from rrp.domain.models import RepairJob
from rrp.learning.env import DONOR, FOCUS, PART, Observation, RewardWeights, ScenarioSpec, observe
from rrp.planning.feasibility import ActionOption, feasible_actions, round_to_pack
from rrp.planning.minmax import Z_BY_CRITICALITY, MinMaxPolicy, compute_minmax
from rrp.simulation.engine import Dispatch, dispatch, run
from rrp.simulation.state import SimState

ACTIONS = ["wait", "replenish", "transfer", "expedite", "replenish+transfer", "replenish+expedite"]
Z = Z_BY_CRITICALITY["high"]


@dataclass
class MenuItem:
    action: str
    feasible: bool
    parts: list[tuple[ActionOption, int]]
    freight: float
    note: str


def adaptive_params(obs: Observation, planned_rate: float):
    window = obs.recent_demand[-14:]
    if obs.day >= 7:
        mu = float(np.mean(window[-min(14, obs.day + 1):]))
        sigma = max(float(np.std(window[-min(14, obs.day + 1):], ddof=1)), math.sqrt(max(mu, 1e-6)))
    else:
        mu, sigma = planned_rate, math.sqrt(planned_rate)
    return compute_minmax(mu, sigma, obs.quoted_lead, Z, 1)


def build_menu(st: SimState, day: int, obs: Observation, planned_rate: float) -> list[MenuItem]:
    opts = feasible_actions(st, FOCUS, PART, day)
    rep = next(o for o in opts if o.kind == "replenish")
    exp = next(o for o in opts if o.kind == "expedite")
    xfr = next((o for o in opts if o.kind == "transfer" and o.source == DONOR), None)
    mm = adaptive_params(obs, planned_rate)
    rq = round_to_pack(mm.max_qty - obs.position, rep.pack_size, rep.max_qty) if mm.max_qty > obs.position else 0
    need = obs.need_before_receipt
    tq = min(need, xfr.max_qty) if xfr and xfr.available else 0
    eq = min(need, exp.max_qty) if exp.available else 0
    rep_i = (rep, rq) if rq > 0 and rep.available else None
    xfr_i = (xfr, tq) if tq > 0 else None
    exp_i = (exp, eq) if eq > 0 else None
    items = {
        "wait": [],
        "replenish": [rep_i],
        "transfer": [xfr_i],
        "expedite": [exp_i],
        "replenish+transfer": [rep_i, xfr_i],
        "replenish+expedite": [rep_i, exp_i],
    }
    menu = []
    for a in ACTIONS:
        parts = items[a]
        ok = all(p is not None for p in parts)
        parts = [p for p in parts if p is not None]
        menu.append(MenuItem(a, ok, parts if ok else [], sum(o.freight(q) for o, q in parts) if ok else 0.0,
                             ", ".join(f"{o.kind} {q}" for o, q in parts) if ok else "infeasible"))
    return menu


@dataclass
class BenchPolicy:
    spec: ScenarioSpec
    weights: RewardWeights = field(default_factory=RewardWeights)
    name: str = "base"
    trace: bool = False
    records: list[dict] = field(default_factory=list)
    freight: float = 0.0  # freight of this policy's own dispatches
    kit_days: int = 0
    last_cost: float = 0.0
    _sys_freight_seen: float = 0.0

    def system_freight_delta(self, st: SimState) -> float:
        """Freight spent anywhere in the network since the last decision, including donor reorders."""
        d = st.freight_spent - self._sys_freight_seen
        self._sys_freight_seen = st.freight_spent
        return d

    def day_cost(self, st: SimState, day: int, obs: Observation) -> float:
        held = st.on_hand[(FOCUS, PART)] + st.reserved[(FOCUS, PART)]
        self.kit_days += held
        donor_overdue = sum(1 for js in st.jobs.values()
                            if js.job.location == DONOR and js.status == "open" and day > js.job.requested_day)
        w = self.weights
        return w.job_day * obs.overdue_jobs + w.holding_per_kit_day * held + w.donor_job_day * donor_overdue

    def choose(self, obs: Observation, menu: list[MenuItem]) -> tuple[str, str]:
        raise NotImplementedError

    latency_ms: list = field(default_factory=list)

    def decide(self, st: SimState, day: int) -> list[Dispatch]:
        t0 = time.perf_counter()
        out = self._decide(st, day)
        self.latency_ms.append((time.perf_counter() - t0) * 1000)
        return out

    def _decide(self, st: SimState, day: int) -> list[Dispatch]:
        obs = observe(st, day, self.spec)
        cost = self.day_cost(st, day, obs)
        menu = build_menu(st, day, obs, self.spec.focus_rate)
        self.on_cost(st, day, obs, cost, [m.feasible for m in menu])
        action, why = self.choose(obs, menu)
        item = next(m for m in menu if m.action == action)
        if not item.feasible:
            action, item, why = "wait", menu[0], why + " (infeasible, waited)"
        self.freight += item.freight
        self.after_choice(obs, action, item)
        if self.trace:
            self.records.append({"day": day, "obs": {k: v for k, v in obs.__dict__.items() if k != "recent_demand"},
                                 "menu": [{"action": m.action, "feasible": m.feasible, "detail": m.note,
                                           "freight": m.freight} for m in menu],
                                 "chosen": action, "detail": item.note, "reason": why, "day_cost": round(cost, 2),
                                 **self.extra_trace(obs)})
        return [Dispatch(o, PART, FOCUS, q, f"{self.name}: {action}") for o, q in item.parts]

    def on_cost(self, st, day, obs, cost, feasible=None):
        self.last_cost = cost

    def after_choice(self, obs, action, item):
        pass

    def extra_trace(self, obs) -> dict:
        return {}


class FixedMinMax(BenchPolicy):
    def __init__(self, spec: ScenarioSpec, **kw):
        super().__init__(spec, name="fixed_minmax", **kw)
        self.mm = compute_minmax(spec.focus_rate, math.sqrt(spec.focus_rate), 3, Z, 1)

    def choose(self, obs, menu):
        if obs.position <= self.mm.min_qty:
            return "replenish", f"position {obs.position} <= fixed min {self.mm.min_qty}"
        return "wait", f"position {obs.position} > fixed min {self.mm.min_qty}"

    def _decide(self, st, day):
        # fixed policy orders up to its own fixed max, not the adaptive max
        obs = observe(st, day, self.spec)
        self.on_cost(st, day, obs, self.day_cost(st, day, obs))
        rep = next(o for o in feasible_actions(st, FOCUS, PART, day) if o.kind == "replenish")
        qty = 0
        if obs.position <= self.mm.min_qty and rep.available:
            qty = round_to_pack(self.mm.max_qty - obs.position, rep.pack_size, rep.max_qty)
        self.freight += rep.freight(qty)
        if self.trace:
            menu = build_menu(st, day, obs, self.spec.focus_rate)
            for m in menu:  # the fixed rule orders up to its own max, so show that quantity
                if m.action == "replenish":
                    m.feasible, m.note, m.freight = rep.available and qty > 0, f"replenish {qty}" if qty else "infeasible", rep.freight(qty)
            self.records.append({"day": day, "obs": {k: v for k, v in obs.__dict__.items() if k != "recent_demand"},
                                 "menu": [{"action": m.action, "feasible": m.feasible, "detail": m.note, "freight": m.freight}
                                          for m in menu],
                                 "chosen": "replenish" if qty else "wait", "detail": f"replenish {qty}" if qty else "",
                                 "reason": (f"position {obs.position} <= fixed min {self.mm.min_qty}, order up to max {self.mm.max_qty}"
                                            if qty else f"position {obs.position} > fixed min {self.mm.min_qty}"),
                                 "day_cost": round(self.last_cost, 2)})
        return [Dispatch(rep, PART, FOCUS, qty, "fixed min/max")] if qty else []


class AdaptiveRule(BenchPolicy):
    def __init__(self, spec: ScenarioSpec, **kw):
        super().__init__(spec, name="adaptive_rule", **kw)

    def choose(self, obs, menu):
        mm = adaptive_params(obs, self.spec.focus_rate)
        replenish = obs.position <= mm.min_qty
        need = obs.need_before_receipt
        far = obs.days_to_next_receipt is None or obs.days_to_next_receipt >= 2
        recover = None
        if need > 0 and far:
            recover = "transfer" if obs.donor_feasible * 2 >= need and obs.donor_feasible > 0 else "expedite"
        if replenish and recover:
            return f"replenish+{recover}", f"position {obs.position} <= min {mm.min_qty}; {need} kits needed before receipt"
        if recover:
            return recover, f"{need} kits needed before next receipt in {obs.days_to_next_receipt} days"
        if replenish:
            return "replenish", f"position {obs.position} <= adaptive min {mm.min_qty}"
        return "wait", f"position {obs.position} > adaptive min {mm.min_qty}"


FOCUS_BOOKING_LEAD = 2  # focus jobs are booked two days ahead, donor jobs four (see env.build_episode)
DONOR_BOOKING_LEAD = 4


class RollingHorizon(BenchPolicy):
    def __init__(self, spec: ScenarioSpec, lookahead: int = 5, **kw):
        super().__init__(spec, name="rolling_horizon", **kw)
        self.lookahead = lookahead
        self._st: SimState | None = None
        self._day = 0
        self._scores: dict[str, float] = {}

    def _decide(self, st, day):
        self._st, self._day = st, day
        return super()._decide(st, day)

    def forecast(self, obs: Observation, day: int) -> list[tuple[int, RepairJob]]:
        """Expected jobs not yet booked, spread evenly by cumulative rounding. Built only from observed
        bookings (focus) and the planning rate (donor)."""
        mu = adaptive_params(obs, self.spec.focus_rate).mu
        out = []
        for loc, rate, lead, tag in ((FOCUS, mu, FOCUS_BOOKING_LEAD, "F"), (DONOR, self.spec.donor_rate, DONOR_BOOKING_LEAD, "G")):
            acc, made = 0.0, 0
            for t in range(day + lead + 1, day + self.lookahead + 1):
                acc += rate
                while made + 1 <= acc + 1e-9:
                    made += 1
                    out.append((max(day + 1, t - lead), RepairJob(id=f"{tag}{day}-{made}", location=loc, repair_type="RT-DOOR",
                                                                 vehicle_group="V-SED", requested_day=t, label="forecast")))
        return out

    def rollout_cost(self, st: SimState, day: int, item: MenuItem, obs: Observation) -> float:
        """Modeled cost of taking `item` today, then following the adaptive rule for the lookahead.
        Same weights as the benchmark: network freight, job-days at both centers, kits held."""
        w = self.weights
        sim = st.planning_copy(day, self.lookahead, self.forecast(obs, day))
        for o, q in item.parts:
            dispatch(sim, Dispatch(o, PART, FOCUS, q, "lookahead"), day)
        base = AdaptiveRule(self.spec, weights=w)
        donor = donor_background(self.spec)
        waits0 = {k: js.waiting_days for k, js in sim.jobs.items()}
        kit_days = 0
        for t in range(day + 1, day + self.lookahead + 1):
            run(sim, 1, [donor, base], record=False, start_day=t)
            kit_days += sim.on_hand[(FOCUS, PART)] + sim.reserved[(FOCUS, PART)]
        focus_wait = sum(js.waiting_days - waits0.get(k, 0) for k, js in sim.jobs.items() if js.job.location == FOCUS)
        donor_wait = sum(js.waiting_days - waits0.get(k, 0) for k, js in sim.jobs.items() if js.job.location == DONOR)
        return (w.freight * sim.freight_spent + w.job_day * focus_wait + w.donor_job_day * donor_wait
                + w.holding_per_kit_day * kit_days)

    def choose(self, obs, menu):
        st, day = self._st, self._day
        scores = {}
        for m in menu:
            if m.feasible:
                scores[m.action] = round(self.rollout_cost(st, day, m, obs), 2)
        self._scores = scores
        best = min(scores, key=lambda a: (scores[a], next(m.freight for m in menu if m.action == a), ACTIONS.index(a)))
        return best, (f"lowest modeled cost over the next {self.lookahead} days: {scores[best]:,.0f} "
                      f"(forecast {adaptive_params(obs, self.spec.focus_rate).mu:.2f} jobs a day)")

    def extra_trace(self, obs):
        return {"lookahead_costs": dict(self._scores)}


def discretize(obs: Observation, planned_rate: float) -> tuple:
    mm = adaptive_params(obs, planned_rate)
    gap = obs.position - mm.min_qty
    gap_b = 0 if gap <= -3 else 1 if gap <= -1 else 2 if gap == 0 else 3 if gap <= 2 else 4
    need = obs.need_before_receipt
    need_b = 0 if need == 0 else 1 if need <= 2 else 2
    od = min(obs.overdue_jobs, 2)
    eta = obs.days_to_next_receipt
    eta_b = 0 if eta is None else 1 if eta <= 1 else 2 if eta <= 4 else 3
    reg = 1 if obs.regime == "spike" else 0
    donor = 0 if obs.donor_feasible == 0 else 1 if obs.donor_feasible <= 2 else 2
    return (gap_b, need_b, od, eta_b, reg, donor)


STATE_DOC = {
    "position_vs_min": "inventory position minus adaptive min: <=-3, -2 to -1, 0, 1 to 2, >=3",
    "need_before_receipt": "kits needed by jobs before the next receipt: 0, 1-2, 3+",
    "overdue_jobs": "jobs past requested day without a kit: 0, 1, 2+",
    "receipt_eta": "days to next receipt: none, 0-1, 2-4, 5+",
    "regime": "demand regime: normal, spike",
    "donor": "donor transferable kits: 0, 1-2, 3+",
}


class QLearner(BenchPolicy):
    def __init__(self, spec: ScenarioSpec, q: dict, epsilon: float = 0.0, alpha: float = 0.1, gamma: float = 0.95,
                 rng: np.random.Generator | None = None, learning: bool = False, **kw):
        super().__init__(spec, name="q_learning", **kw)
        self.q, self.eps, self.alpha, self.gamma = q, epsilon, alpha, gamma
        self.rng = rng or np.random.default_rng(0)
        self.learning = learning
        self.prev: tuple | None = None  # (state, action index, freight of action)
        self.total_reward = 0.0

    def values(self, s: tuple) -> list[float]:
        return self.q.setdefault(str(s), [0.0] * len(ACTIONS))

    def on_cost(self, st, day, obs, cost, feasible=None):
        self.last_cost = cost
        s = discretize(obs, self.spec.focus_rate)
        freight = self.system_freight_delta(st)
        if self.prev is not None:
            ps, pa, _ = self.prev
            r = -(freight * self.weights.freight + cost)
            self.total_reward += r
            if self.learning:
                qv = self.values(ps)
                nxt = self.values(s)
                # bootstrap only over actions feasible in the next state; infeasible entries are never updated
                target = r + self.gamma * max(v for v, ok in zip(nxt, feasible or [True] * len(nxt)) if ok)
                qv[pa] += self.alpha * (target - qv[pa])
        self._state = s

    def choose(self, obs, menu):
        s = self._state
        qv = self.values(s)
        feasible = [i for i, m in enumerate(menu) if m.feasible]
        if self.learning and self.rng.random() < self.eps:
            i = int(self.rng.choice(feasible))
            return ACTIONS[i], "exploration"
        i = max(feasible, key=lambda k: (qv[k], -k))
        return ACTIONS[i], f"highest Q value {qv[i]:.1f} among feasible actions in state {s}"

    def after_choice(self, obs, action, item):
        self.prev = (self._state, ACTIONS.index(action), item.freight)

    def finish(self, st: SimState):
        if self.prev is not None and self.learning:
            ps, pa, _ = self.prev
            qv = self.values(ps)
            qv[pa] += self.alpha * (-(self.system_freight_delta(st) * self.weights.freight) - qv[pa])

    def extra_trace(self, obs):
        s = self._state
        return {"state": list(s), "q_values": {a: round(v, 2) for a, v in zip(ACTIONS, self.values(s))}}


def donor_background(spec: ScenarioSpec) -> MinMaxPolicy:
    """The donor replenishes itself with the same fixed min/max under every focus policy."""
    return MinMaxPolicy(DONOR, PART, "fixed", spec.donor_rate, math.sqrt(spec.donor_rate), Z, name="donor_minmax")
