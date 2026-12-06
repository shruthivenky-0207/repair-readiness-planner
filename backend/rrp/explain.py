"""Deterministic, read-only explanations grounded in a stored run.

Every sentence is assembled from fields of the run result. If a question is
not one of the supported intents, the answer says so instead of guessing.
"""

from __future__ import annotations

import re

INTERVIEW_INTENTS = {
    "why_transfer_qty": "Why is the transfer quantity what it is?",
    "extra_freight": "What does the extra expedite freight buy?",
    "why_recommended": "Why is this option recommended?",
    "why_changed": "Why did the recommendation change after the donor edit?",
    "job_days": "How are job-days of waiting counted?",
    "delayed_shipment": "What happened to the normal kit shipment?",
}

KEYWORDS = [
    ("why_changed", r"(chang|flip|switch|differ).*(recommend|answer|choice|decision)|(recommend|decision).*(chang|flip|switch)"),
    ("why_transfer_qty", r"transfer.*(quantit|fell|drop|two|three|2|3|many|how much)|donor|reserve|commit"),
    ("extra_freight", r"freight|expedit|\$|cost|pay|buy|worth|195"),
    ("delayed_shipment", r"delay|late|slip|shipment|eta"),
    ("job_days", r"job.?day|waiting|wait.*count|backlog"),
    ("why_recommended", r"recommend|why|best|choose|rank|should"),
]


def classify(question: str) -> str | None:
    q = question.lower()
    for intent, pattern in KEYWORDS:
        if re.search(pattern, q):
            return intent
    return None


def _opt(result: dict, oid: str) -> dict | None:
    return next((o for o in result["options"] if o["id"] == oid), None)


def explain_interview(result: dict, intent: str) -> dict:
    cap = result["donor_capacity"]
    change = result.get("donor_capacity_change")
    t, e, w = _opt(result, "transfer"), _opt(result, "expedite"), _opt(result, "wait")
    pw = result["ranking"]["pairwise"]
    facts: list[str] = []
    if intent == "why_transfer_qty":
        facts.append(f"The donor has {cap['unreserved_on_hand']} unreserved kits on hand.")
        facts.append(f"{cap['committed_qty']} kits are committed to its own scheduled repairs through day {cap['window_end_day']}: "
                     + ", ".join(f"{c['job_id']} on day {c['requested_day']}" for c in cap["commitments"]) + ".")
        facts.append(f"{cap['protected_qty']} kit is a protected reserve the donor never releases.")
        facts.append(f"So {cap['formula']}.")
        if t:
            facts.append(f"The new center is short {t['action']['shortfall']} kits, so the transfer sends "
                         f"min({t['action']['shortfall']}, {cap['feasible_qty']}) = {t['action']['qty']}.")
        if change:
            facts.append(f"Adding donor repair {change['added_job']} raised commitments from {change['before_committed']} to "
                         f"{change['after_committed']}, which cut the transferable quantity from {change['before_qty']} to "
                         f"{change['after_qty']}.")
    elif intent == "extra_freight":
        if t and e and pw:
            facts.append(f"Transfer freight is ${t['metrics']['freight']:,.0f} and expedite freight is ${e['metrics']['freight']:,.0f}, "
                         f"a difference of ${pw['extra_freight_expedite_vs_transfer']:,.0f}.")
            facts.append(f"Expedite sends {e['action']['qty']} kits instead of {t['action']['qty']}, so "
                         f"{pw['extra_jobs_ready_earlier']} more jobs become parts-ready on day {e['action']['eta_day']} "
                         f"instead of waiting for the delayed shipment.")
            facts.append(f"That avoids {pw['extra_job_days_avoided']} more job-days of waiting.")
            if pw["break_even_job_day_cost"] is not None:
                facts.append(f"The extra freight pays off when a job-day is worth more than ${pw['break_even_job_day_cost']:,.2f}. "
                             f"This run values a job-day at ${result['inputs']['job_day_cost']:,.0f}.")
            facts.append(f"Expedite also leaves {e['metrics']['focus_kits_on_hand_end']} kits on the shelf at the horizon versus "
                         f"{t['metrics']['focus_kits_on_hand_end']} for transfer, because the delayed shipment still arrives.")
    elif intent == "why_recommended":
        facts.append(result["ranking"]["rule"])
        for o in result["options"]:
            facts.append(f"{o['label']}: ${o['metrics']['freight']:,.0f} freight + {o['score_breakdown']['job_days']} job-days x "
                         f"${o['score_breakdown']['job_day_cost']:,.0f} = {o['score']:,.0f}.")
        facts.append(f"Recommended: {result['ranking']['recommended']}.")
    elif intent == "why_changed":
        if not change:
            facts.append("This run has no donor edit, so there is nothing to compare against. Press Add donor repair, "
                         "then ask again.")
        else:
            cost = result["inputs"]["job_day_cost"]
            b, a = change["before"], {o["id"]: o for o in result["options"]}
            facts.append(f"Before the edit the donor could release {change['before_qty']} kits; after adding "
                         f"{change['added_job']} on day {change['added_job_day']} it can release {change['after_qty']} "
                         f"({cap['formula']}).")
            facts.append(f"Transfer before: {b['transfer']['score_arithmetic']}. Transfer after: "
                         f"{a['transfer']['score_arithmetic']}. One fewer kit leaves one more job waiting for the "
                         f"delayed shipment, adding {a['transfer']['metrics']['job_days_waiting'] - b['transfer']['job_days']} job-days.")
            facts.append(f"Expedite is unchanged: {a['expedite']['score_arithmetic']}.")
            if pw and pw["break_even_job_day_cost"] is not None:
                facts.append(f"The extra ${pw['extra_freight_expedite_vs_transfer']:,.0f} of expedite freight now avoids "
                             f"{pw['extra_job_days_avoided']} job-days instead of {b['transfer']['job_days']}, so the "
                             f"break-even falls from ${change['before_break_even']:,.2f} to ${pw['break_even_job_day_cost']:,.2f} "
                             f"per job-day. At ${cost:,.0f} the recommendation moves from {change['before_recommended']} "
                             f"to {change['after_recommended']}.")
    elif intent == "job_days":
        facts.append("A job adds one job-day for each simulated day after its requested day that ends without a complete "
                     "kit reserved. Parts-ready jobs and future jobs add nothing.")
        if w:
            facts.append(f"Waiting leaves {w['metrics']['job_days_waiting']} job-days at the new center over "
                         f"{result['inputs']['horizon_days']} days.")
        for o in (t, e):
            if o:
                facts.append(f"{o['label']} leaves {o['metrics']['job_days_waiting']} job-days, avoiding {o['job_days_avoided']}.")
    elif intent == "delayed_shipment":
        d = result["snapshot"]["delayed_shipment"]
        facts.append(f"Shipment {d['id']} carries {d['qty']} kits. It was due on day {d['original_eta_day']} and now arrives on "
                     f"day {d['eta_day']}, a {d['delay_days']}-day delay.")
        if t:
            facts.append(f"Transfer and expedite both arrive on day {t['action']['eta_day']}, before the delayed shipment.")
    else:
        return {"intent": intent, "supported": False, "answer": [
            "That question is not one this panel can answer from the run. Supported questions: "
            + "; ".join(INTERVIEW_INTENTS.values())]}
    return {"intent": intent, "supported": True, "question": INTERVIEW_INTENTS[intent], "answer": facts}
