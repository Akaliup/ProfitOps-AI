"""Screen imported 3C candidates and propose one simulated trial lot."""
from typing import Annotated, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import Field, ValidationError

from .errors import DomainError
from .metrics import resolve_query_scope
from .schemas import StrictModel

Cents = Annotated[int, Field(strict=True, ge=0, le=10_000_000)]
Text = Annotated[str, Field(min_length=1, max_length=80, pattern=r"^\S[^\r\n]*$")]
Index = Annotated[int, Field(strict=True, ge=0, le=100)]


class Candidate(StrictModel):
    sku: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$")
    name: Text
    category: Text
    supplier: Text
    price: Cents = Field(gt=0)
    cost: Cents = Field(gt=0)
    freight: Cents
    ads: Cents
    fee_bps: int = Field(strict=True, ge=0, le=8000)
    units: int = Field(strict=True, ge=0, le=100_000_000)
    previous: int = Field(strict=True, ge=0, le=100_000_000)
    trend: list[Index] = Field(min_length=4, max_length=52)
    rival_price: Cents = Field(gt=0)
    sellers: int = Field(strict=True, ge=1, le=1_000_000)
    lead_days: int = Field(strict=True, ge=1, le=365)
    moq: int = Field(strict=True, ge=1, le=100_000)
    quality: Index
    sources: list[Text] = Field(min_length=1, max_length=8)


class TrialProposal(StrictModel):
    candidate: Candidate
    plan_hash: str = Field(pattern=r"^[a-f0-9]{64}$")


class Screening(TypedDict, total=False):
    candidate: Candidate
    economics: dict
    scores: dict
    blocks: list[str]


def unit_economics(state: Screening):
    item = state["candidate"]
    commission = (item.price * item.fee_bps + 9999) // 10000
    fixed = item.cost + item.freight + item.ads
    contribution = item.price - commission - fixed
    retained = 10000 - item.fee_bps
    return {"economics": {
        "commission": commission, "contribution": contribution,
        "margin_bps": contribution * 10000 // item.price,
        "break_even": (fixed * 10000 + retained - 1) // retained,
        "lot_cost": item.moq * item.cost,
    }}


def score_market(state: Screening):
    item = state["candidate"]
    growth = 0 if not item.previous else min(10, max(0, (item.units - item.previous) * 20 // item.previous))
    trend_delta = item.trend[-1] - item.trend[0]
    price_points = 6 if item.price <= item.rival_price else 3 if item.price * 10 <= item.rival_price * 11 else 0
    return {"scores": {
        "margin": max(0, min(35, state["economics"]["margin_bps"] // 100)),
        "demand": min(15, item.units // 100) + growth,
        "trend": max(0, min(15, 5 + trend_delta // 4)),
        "competition": price_points + (4 if item.sellers <= 20 else 2 if item.sellers <= 50 else 0),
        "supply": min(10, max(0, item.quality - 89)) + (5 if item.lead_days <= 10 else 2 if item.lead_days <= 20 else 0),
    }}


def check_limits(state: Screening):
    item = state["candidate"]
    economics = state["economics"]
    checks = [
        (economics["margin_bps"] < 1500, "margin"),
        (economics["lot_cost"] > 200_000, "budget"),
        (item.quality < 90, "quality"),
        (item.lead_days > 30, "delivery"),
        (sum(state["scores"].values()) < 60, "score"),
    ]
    return {"blocks": [reason for failed, reason in checks if failed]}


def _screening_graph():
    graph = StateGraph(Screening)
    graph.add_node("unit_economics", unit_economics)
    graph.add_node("score_market", score_market)
    graph.add_node("check_limits", check_limits)
    graph.add_edge(START, "unit_economics")
    graph.add_edge("unit_economics", "score_market")
    graph.add_edge("score_market", "check_limits")
    graph.add_edge("check_limits", END)
    return graph.compile()


SCREENING = _screening_graph()


def evaluate_candidate(candidate: Candidate):
    from .services import _canonical_hash
    state = SCREENING.invoke({"candidate": candidate})
    plan = {
        "policy": "trial-v1", "candidate": candidate.model_dump(), **state["economics"],
        "scores": state["scores"], "score": sum(state["scores"].values()), "blocks": state["blocks"],
    }
    return {**plan, "plan_hash": _canonical_hash(plan)}


def _trial_action(plan, period):
    from .services import SimulationAction
    item = plan["candidate"]
    return SimulationAction(
        type="simulate_trial_purchase", product_id="trial-" + plan["plan_hash"], sku=item["sku"],
        source_period=period, replenish_quantity=item["moq"], proposed_price_cents=item["price"],
    )


def propose_trial(session, actor, request_id, payload: TrialProposal):
    from .proposals import _report, _save
    plan = evaluate_candidate(payload.candidate)
    if plan["plan_hash"] != payload.plan_hash:
        raise DomainError("trial_stale", "候选数据或规则已变化，请重新复核", 409)
    if plan["blocks"]:
        raise DomainError("trial_blocked", "未通过试采门槛，请核对测算依据", 409, {"blocks": plan["blocks"]})
    scope = resolve_query_scope(session, actor.tenant_id, None, None, None)
    report, findings = _report(session, actor.tenant_id, scope)
    item = payload.candidate
    action = _trial_action(plan, report.period.model_dump(mode="json"))
    row, replayed = _save(
        session, actor, request_id, kind="trial-" + plan["plan_hash"], report=report, findings=findings,
        action=action, title=f"新品试采 · {item.name} · {item.sku}",
        recommendation=f"选品得分 {plan['score']}，建议向 {item.supplier} 模拟试采 {item.moq} 件。",
        proposal={"kind": "trial_purchase", "plan": plan, "evidence_notes": item.sources},
        risks=["销量和趋势为候选报表输入，无法保证新品销量。"],
        missing=["未计入税费、退货、汇损和固定成本，尚需核实供应商报价。"],
    )
    if not replayed:
        row.body = {
            **row.body, "problem": f"{item.category} 新品试采可行性复核",
            "assumptions": ["按候选报表和试算报价复核，店铺账本仅用于检测审批期间的数据变化。", *item.sources],
        }
    return row, replayed


def verify_trial(recommendation, analysis, *, approved_hash=None):
    proposal = recommendation.body.get("proposal") or {}
    kind = str(analysis.request.get("kind", ""))
    if not (kind.startswith("trial-") or proposal.get("kind") == "trial_purchase"
            or recommendation.action.get("type") == "simulate_trial_purchase" or approved_hash):
        return None
    try:
        stored = proposal["plan"]
        fresh = evaluate_candidate(Candidate.model_validate(stored["candidate"]))
        digest = fresh["plan_hash"]
        expected = _trial_action(fresh, recommendation.body["period"]).model_dump(mode="json")
        if (analysis.tenant_id == "demo" and not fresh["blocks"] and stored == fresh
                and proposal["kind"] == "trial_purchase" and kind == "trial-" + digest
                and recommendation.action == expected and approved_hash in (None, digest)):
            return digest
    except (ValidationError, KeyError, TypeError):
        pass
    raise DomainError("trial_stale", "试采依据或数量已变化，请重新生成提案", 409,
                      audit_action="execution.stale" if approved_hash is not None else "recommendation.stale")
