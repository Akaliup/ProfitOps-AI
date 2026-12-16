import hashlib
import json
from dataclasses import dataclass
from datetime import date
from typing import Literal

from pydantic import Field, ValidationError
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from .audit import record
from .errors import DomainError, LeaseLost
from .inventory import replenishment_lines
from .metrics import (
    analyze_drivers, build_report, fetch_metrics, ledger_fingerprint, verify_evidence,
)
from .models import Analysis, Execution, Recommendation, lease_is_live, new_id, utcnow
from .schemas import (
    BudgetReview, DriverReport, ExecuteOutput, KnowledgeCitation, KnowledgeContext, MetricsInput,
    MetricsReport, Period, RecommendationInput, RecommendationOutput, StrictModel,
)
from .security import Actor, require_role, scoped_idempotency_key
from .selection import verify_trial


APPROVAL_SNAPSHOT_VERSION = 1
MAX_REPLENISHMENT_LINES = 500


class SimulationAction(StrictModel):
    type: Literal["adjust_ad_budget", "create_review_task", "simulate_replenishment", "simulate_price_review", "simulate_trial_purchase"]
    simulation: Literal[True] = True
    product_id: str
    sku: str
    adjustment_pct: int = Field(default=15, ge=1, le=30)
    baseline_daily_budget: int = Field(default=0, ge=0)
    proposed_daily_budget: int = Field(default=0, ge=0)
    source_period: dict
    replenish_quantity: int = Field(default=0, ge=0)
    line_count: int = Field(default=1, ge=1, le=MAX_REPLENISHMENT_LINES)
    proposed_price_cents: int = Field(default=0, ge=0)
    margin_ok: bool = True
    margin_pct: float | None = None
    margin_floor_pct: float = Field(default=28, ge=0, le=100)


@dataclass
class ActionPlan:
    action: SimulationAction
    target: dict
    days: int
    is_budget: bool
    potential: int


def _canonical_hash(value) -> str:
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _snapshot_scope(value) -> MetricsInput:
    if not isinstance(value, dict):
        raise DomainError(
            "approval_scope_invalid", "审批快照缺少可校验的数据范围", 409,
            audit_action="execution.stale",
        )
    try:
        return MetricsInput.model_validate(value)
    except ValidationError as exc:
        raise DomainError(
            "approval_scope_invalid", "审批快照的数据范围无效", 409,
            {"errors": exc.errors(include_url=False)},
            audit_action="execution.stale",
        ) from exc


def _verify_replenishment(session, recommendation, scope, tenant_id, *, executing=False):
    if recommendation.action.get("type") != "simulate_replenishment":
        return
    proposal = recommendation.body.get("proposal") or {}
    stored = proposal.get("lines")
    try:
        as_of = date.fromisoformat(proposal.get("as_of", ""))
    except (TypeError, ValueError):
        as_of = None
    frozen = (recommendation.body.get("approval") or {}).get("supply_hash")
    if proposal.get("kind") == "limited_replenishment" or frozen:
        from .supply import supply_plan
        plan = proposal.get("plan") or {}
        try:
            fresh = supply_plan(session, tenant_id, scope, plan["budget_cents"])
            lines = [dict(row, reorder_quantity=row["allocated"]) for row in fresh["rows"] if row["allocated"]]
            if (plan == fresh and lines and lines == stored and proposal.get("kind") == "limited_replenishment"
                    and recommendation.action.get("sku") == lines[0]["sku"]
                    and recommendation.action.get("product_id") == lines[0]["product_id"]
                    and recommendation.action.get("line_count") == len(lines)
                    and recommendation.action.get("replenish_quantity") == sum(row["allocated"] for row in lines)
                    and (not executing or frozen == _canonical_hash(plan))):
                return
        except (DomainError, KeyError, TypeError):
            pass
    elif as_of and isinstance(stored, list) and stored:
        current = replenishment_lines(session, tenant_id, as_of, scope.store_id)
        if sorted(map(_canonical_hash, stored)) == sorted(map(_canonical_hash, current)):
            return
    raise DomainError(
        "approval_stale" if executing else "recommendation_stale",
        "补货提案依据已变化或缺失，请重新生成并审批", 409,
        audit_action="execution.stale" if executing else "recommendation.stale",
    )


def _approval_snapshot(session: Session, recommendation: Recommendation, analysis: Analysis) -> dict:
    tenant_id = analysis.tenant_id
    body = recommendation.body if isinstance(recommendation.body, dict) else {}
    if "period" not in body:
        raise DomainError(
            "approval_scope_missing", "建议缺少审批所需的数据范围，请重新分析", 409,
            audit_action="recommendation.stale",
        )
    try:
        scope = MetricsInput.model_validate({
            "period": body["period"],
            "store_id": body.get("store_id"),
        })
    except ValidationError as exc:
        raise DomainError(
            "approval_scope_missing", "建议的数据范围无效，请重新分析", 409,
            {"errors": exc.errors(include_url=False)},
            audit_action="recommendation.stale",
        ) from exc
    report = build_report(fetch_metrics(session, scope, tenant_id))
    current_findings = analyze_drivers(report)
    stored_evidence = body.get("evidence")
    stored_primary = body.get("primary_driver")
    stored_metrics = (analysis.result or {}).get("metrics") or {}
    stored_skus = stored_metrics.get("sku_breakdown")
    if not report.data_quality.complete:
        raise DomainError(
            "recommendation_stale", "审批时账本数据已不完整，请补齐后重新分析", 409,
            {"data_quality": report.data_quality.model_dump(mode="json")},
            audit_action="recommendation.stale",
        )
    evidence_changed = stored_evidence is not None and (
        stored_evidence != current_findings.evidence
        or stored_primary != (
            current_findings.primary_driver.model_dump()
            if current_findings.primary_driver is not None else None
        )
    )
    if evidence_changed or (stored_skus is not None and stored_skus != report.sku_breakdown):
        raise DomainError(
            "recommendation_stale", "分析后账本已变化，请重新分析后再审批", 409,
            {
                "stored_period": body.get("period"),
                "current_period": report.period.model_dump(mode="json"),
                "current_data_quality": report.data_quality.model_dump(mode="json"),
            },
            audit_action="recommendation.stale",
        )
    _verify_replenishment(session, recommendation, scope, tenant_id)
    return {
        "version": APPROVAL_SNAPSHOT_VERSION,
        "snapshot_type": "ledger_and_action",
        "captured_at": utcnow().isoformat().replace("+00:00", "Z"),
        "scope": scope.model_dump(mode="json"),
        "ledger_hash": ledger_fingerprint(session, scope, tenant_id),
        "action_hash": _canonical_hash(recommendation.action),
        "action": recommendation.action,
        "current_totals": report.current.model_dump(mode="json"),
        "previous_totals": report.previous.model_dump(mode="json"),
        "data_quality": report.data_quality.model_dump(mode="json"),
        "sku_breakdown": report.sku_breakdown,
    }


def plan_action(report: MetricsReport, findings: DriverReport) -> ActionPlan:
    """Deterministically choose the simulated action; the LLM never computes amounts."""
    primary = findings.primary_driver
    if primary is None:
        raise DomainError("no_primary_driver", "没有可执行的主要贡献项", 409)
    candidates = report.sku_breakdown
    if not candidates:
        raise DomainError("no_sku_data", "缺少 SKU 明细，无法规划动作", 409)
    target = max(candidates, key=lambda row: row["ad_spend_delta"]) if primary.metric == "ad_spend" else min(candidates, key=lambda row: row["profit_delta"])
    days = report.period.days
    daily_budget = (target["current"]["ad_spend"] + days - 1) // days
    is_budget = primary.metric == "ad_spend"
    proposed = daily_budget * 85 // 100 if is_budget else daily_budget
    potential = (daily_budget - proposed) * days if is_budget else 0
    action = SimulationAction(
        type="adjust_ad_budget" if is_budget else "create_review_task", product_id=target["product_id"], sku=target["sku"],
        baseline_daily_budget=daily_budget, proposed_daily_budget=proposed,
        source_period=report.period.model_dump(mode="json"),
    )
    return ActionPlan(action=action, target=target, days=days, is_budget=is_budget, potential=potential)


def create_recommendation(
    session: Session, payload: RecommendationInput, actor: Actor, request_id: str,
    worker_id: str | None = None, expected_attempt: int | None = None,
):
    require_role(actor, "analyst", "approver")
    verify_evidence(payload.report, payload.findings)
    if not payload.findings.anomaly:
        raise DomainError("no_anomaly", "没有待处理的利润异常", 409)
    analysis = session.scalar(select(Analysis).where(
        Analysis.id == payload.analysis_id, Analysis.tenant_id == actor.tenant_id,
    ))
    if analysis is None:
        raise DomainError("analysis_not_found", "分析不存在", 404)
    if worker_id is not None:
        if expected_attempt is None:
            raise LeaseLost("analysis lease attempt missing")
        # Lock the analysis row in this same transaction before writing. A
        # worker whose lease was reclaimed, or whose lease merely ran out
        # before a takeover, fails here, so it cannot insert a recommendation
        # first and discover the lost lease afterwards. The expiry comparison
        # runs in SQL: SQLite hands back naive datetimes while ``utcnow()`` is
        # aware, so evaluating it in Python would be wrong or raise.
        owned = session.execute(
            update(Analysis)
            .where(
                Analysis.id == analysis.id,
                Analysis.status == "running",
                Analysis.worker_id == worker_id,
                Analysis.attempts == expected_attempt,
                lease_is_live(utcnow()),
            )
            .values(updated_at=utcnow())
            .execution_options(synchronize_session=False)
        )
        if owned.rowcount != 1:
            raise LeaseLost("analysis lease lost")
    existing = session.scalar(select(Recommendation).where(
        Recommendation.analysis_id == analysis.id,
        Recommendation.tenant_id == actor.tenant_id,
    ))
    if existing:
        return RecommendationOutput(recommendation_id=existing.id, status=existing.status)
    report, findings = payload.report, payload.findings
    primary = findings.primary_driver
    plan = plan_action(report, findings)
    target, action, days, is_budget, potential = plan.target, plan.action, plan.days, plan.is_budget, plan.potential
    llm_output = payload.llm.output if payload.llm and payload.llm.status == "llm_success" else None
    risks = ["降低广告预算可能减少流量和转化，实际利润可能不升反降。", "会计贡献项只解释利润变化，不能替代因果实验。"]
    missing = ["广告活动级 ROAS、边际获客成本与转化弹性", "自然流量占比与库存补货周期"]
    if llm_output:
        risks = list(dict.fromkeys([*risks, *llm_output.risks]))
        missing = list(dict.fromkeys([*missing, *llm_output.missing_information]))
    knowledge_context = None
    if payload.knowledge is not None:
        cited = set(llm_output.knowledge_references) if llm_output else set()
        knowledge_context = KnowledgeContext(
            query=payload.knowledge.query,
            hits=[
                KnowledgeCitation(**hit.model_dump(), cited=hit.chunk_id in cited)
                for hit in payload.knowledge.hits
            ],
            no_answer=payload.knowledge.no_answer,
            embedding_model=payload.knowledge.embedding_model,
            retrieval_ms=payload.knowledge.retrieval_ms,
        ).model_dump(mode="json")
    body = {
        "problem": llm_output.summary if llm_output else findings.conclusion,
        "period": report.period.model_dump(mode="json"),
        "previous_period": report.previous_period.model_dump(mode="json"),
        "store_id": report.store_id, "currency": "USD",
        "engine": "deepseek-llm-v1" if llm_output else "deterministic-rules-v1",
        "llm": payload.llm.model_dump(mode="json") if payload.llm else None,
        "knowledge": knowledge_context,
        "evidence": findings.evidence, "primary_driver": primary.model_dump(),
        "recommendation": f"针对 {target['sku']} 将参考日广告预算下调 15%，先进行受控模拟并在 7 天后复核。" if is_budget else f"为 {target['sku']} 创建成本核查任务，核对 {primary.label} 原始账单。",
        "expected_impact": {
            "kind": "conditional_scenario", "horizon_days": days,
            "profit_improvement_min": potential // 2, "profit_improvement_max": potential,
            "explanation": "假设未来日均广告花费等于本周期均值、预算完全用尽且收入与其他成本不变，节省额兑现 50%–100%。这是情景测算，未证明广告弹性，也不是已实现利润。" if is_budget else "核查任务不直接承诺利润改善。",
        },
        "risks": risks,
        "missing_information": missing,
        "assumptions": ["USD 单币种；日期按 UTC 业务日统计", "参考日预算来自周期广告花费均值，并非平台已配置预算"],
        "source": report.source,
    }
    recommendation = Recommendation(
        id=new_id(), tenant_id=actor.tenant_id, analysis_id=analysis.id, status="proposed",
        title=f"{target['sku']} · 广告预算优化模拟" if is_budget else f"{target['sku']} · 成本核查模拟",
        body=body, action=action.model_dump(mode="json"),
    )
    session.add(recommendation)
    session.flush()
    record(session, actor, "recommendation.proposed", "recommendation", recommendation.id, request_id)
    recommendation.status = "pending_approval"
    record(session, actor, "recommendation.pending_approval", "recommendation", recommendation.id, request_id)
    return RecommendationOutput(recommendation_id=recommendation.id, status=recommendation.status)


def assert_margin_allows(action: dict, *, stage: str) -> None:
    """Server-side gross-margin floor. A missing flag is not a failure.

    Older ad-budget actions have no margin fields. Only an explicit
    ``margin_ok: false`` blocks approval and simulation.
    """
    if not isinstance(action, dict) or action.get("margin_ok") is not False:
        return
    raise DomainError(
        "margin_redline",
        "毛利硬校验未通过，提案不可批准或模拟执行",
        409,
        {
            "stage": stage,
            "margin_pct": action.get("margin_pct"),
            "margin_floor_pct": action.get("margin_floor_pct", 28),
            "sku": action.get("sku"),
            "simulation": True,
        },
        audit_action="recommendation.margin_blocked",
    )


def assert_simulation_only(action: dict) -> None:
    if not isinstance(action, dict) or action.get("simulation") is False:
        raise DomainError(
            "simulation_required",
            "只允许 simulation=true 的模拟动作，不会改价、改预算或采购",
            409,
            audit_action="execution.simulation_required",
        )


def review_budget(snapshot: dict, review: BudgetReview) -> dict:
    original = snapshot["action"]
    if original["type"] != "adjust_ad_budget":
        raise DomainError("not_budget_action", "只有广告预算建议支持压力测试", 409)
    target = max(snapshot["sku_breakdown"], key=lambda row: row["ad_spend_delta"])
    totals = target["current"]
    days = Period.model_validate(snapshot["scope"]["period"]).days
    baseline = (totals["ad_spend"] + days - 1) // days
    if (target["product_id"] != original["product_id"] or target["sku"] != original["sku"]
            or not baseline or baseline != original["baseline_daily_budget"]):
        raise DomainError("budget_basis_changed", "预算依据已变化，请重新分析", 409)
    units = totals["units"]
    contribution = totals["net_profit"] + totals["ad_spend"]
    if not units or contribution <= 0 or review.lost_units > units:
        raise DomainError("invalid_budget_basis", "请核对销量与扣除广告费前的贡献利润", 422)
    proposed = (baseline * (100 - review.adjustment_pct) + 99) // 100
    saving = (baseline - proposed) * days
    loss = (contribution * review.lost_units + units - 1) // units
    impact = saving - loss
    result = {
        **review.model_dump(), "days": days, "baseline_daily_budget": baseline,
        "proposed_daily_budget": proposed, "saving": saving, "lost_contribution": loss,
        "profit_delta": impact, "break_even_units": min(units, saving * units // contribution),
    }
    if impact <= 0:
        raise DomainError("budget_not_profitable", "预计利润没有改善，请调整假设或驳回", 409,
                          result, audit_action="recommendation.budget_blocked")
    return result


def decide(session: Session, recommendation_id: str, decision: str, reason: str, actor: Actor,
           request_id: str, review: BudgetReview | None = None):
    require_role(actor, "approver")
    status = "approved" if decision == "approve" else "rejected"
    recommendation = session.scalar(select(Recommendation).where(
        Recommendation.id == recommendation_id,
        Recommendation.tenant_id == actor.tenant_id,
    ))
    if recommendation is None:
        raise DomainError("recommendation_not_found", "建议不存在", 404)
    if recommendation.status != "pending_approval":
        raise DomainError("invalid_transition", "只有待审批建议可以批准或拒绝", 409)
    analysis = session.scalar(select(Analysis).where(
        Analysis.id == recommendation.analysis_id, Analysis.tenant_id == actor.tenant_id,
    ))
    if analysis is None:
        raise DomainError("analysis_not_found", "分析不存在", 404)
    if decision == "approve":
        assert_margin_allows(recommendation.action, stage="approve")
        assert_simulation_only(recommendation.action)
    body = recommendation.body if isinstance(recommendation.body, dict) else {}
    snapshot = _approval_snapshot(session, recommendation, analysis) if status == "approved" else None
    action = recommendation.action
    proposal = body.get("proposal") or {}
    if snapshot is not None:
        trial_hash = verify_trial(recommendation, analysis)
        if trial_hash:
            snapshot["trial_hash"] = trial_hash
    if snapshot is not None and proposal.get("kind") == "limited_replenishment":
        snapshot["supply_hash"] = _canonical_hash(proposal["plan"])
    if review is not None and snapshot is not None:
        if body.get("proposal") or (body.get("primary_driver") or {}).get("metric") != "ad_spend":
            raise DomainError("not_budget_action", "仅支持经营调查生成的广告预算建议", 409)
        scenario = review_budget(snapshot, review)
        action = {**action, "adjustment_pct": review.adjustment_pct,
                  "proposed_daily_budget": scenario["proposed_daily_budget"]}
        snapshot.update(original_action=snapshot["action"], action=action,
                        action_hash=_canonical_hash(action), budget_review=scenario)
        body = {
            **body,
            "recommendation": f"将 {action['sku']} 参考日预算下调 {review.adjustment_pct}%，仅模拟执行。",
            "expected_impact": {
                "kind": "conditional_scenario", "horizon_days": scenario["days"],
                "profit_improvement_min": scenario["profit_delta"], "profit_improvement_max": scenario["saving"],
                "explanation": f"假设日预算用尽、单位贡献不变，销量少 {review.lost_units} 件至不变的情景区间。",
            },
        }
    if snapshot is not None:
        body = {**body, "approval": snapshot}
    changed = session.execute(update(Recommendation).where(
        Recommendation.id == recommendation_id, Recommendation.status == "pending_approval",
        Recommendation.tenant_id == actor.tenant_id,
    ).values(
        status=status,
        approved_by=actor.id if status == "approved" else None,
        approval_reason=reason,
        body=body,
        action=action,
    ))
    if changed.rowcount != 1:
        raise DomainError("invalid_transition", "只有待审批建议可以批准或拒绝", 409)
    recommendation = session.get(Recommendation, recommendation_id)
    session.refresh(recommendation)
    analysis.status = "approved" if status == "approved" else "rejected"
    details = {"reason": reason, "status": status}
    if snapshot and "budget_review" in snapshot:
        details["budget_review"] = snapshot["budget_review"]
    if snapshot and "trial_hash" in snapshot:
        details["trial_hash"] = snapshot["trial_hash"]
    if snapshot is not None:
        details.update({
            "snapshot_version": snapshot["version"],
            "ledger_hash": snapshot["ledger_hash"],
            "action_hash": snapshot["action_hash"],
        })
    record(session, actor, f"recommendation.{decision}", "recommendation", recommendation_id, request_id, details=details)
    return recommendation


def simulate_action(action: SimulationAction) -> dict:
    if action.simulation is not True:
        raise ValueError("simulation 必须为 true")
    if action.margin_ok is False:
        raise ValueError("毛利红线未通过，拒绝模拟执行")
    if action.type == "adjust_ad_budget":
        if action.proposed_daily_budget > action.baseline_daily_budget:
            raise ValueError("模拟预算不能高于参考预算")
        return {
            "simulation": True, "message": "模拟执行完成：已生成预算变更预览。真实广告平台未发生变更。",
            "action_type": action.type, "sku": action.sku,
            "before": {"daily_budget": action.baseline_daily_budget},
            "after": {"daily_budget": action.proposed_daily_budget}, "currency": "USD",
            "side_effect_count": 1, "external_calls": 0,
        }
    if action.type == "simulate_trial_purchase":
        return {
            "simulation": True, "message": "新品试采草稿已保存，未向供应商下单。",
            "action_type": action.type, "sku": action.sku, "currency": "USD",
            "side_effect_count": 1, "external_calls": 0,
        }
    if action.type == "simulate_replenishment":
        return {
            "simulation": True,
            "message": f"模拟执行完成：已生成 {action.sku} 等 {action.line_count} 个 SKU 的补货预览，数量 {action.replenish_quantity}。未向供应商下单。",
            "action_type": action.type, "sku": action.sku,
            "replenish_quantity": action.replenish_quantity, "line_count": action.line_count,
            "side_effect_count": 1, "external_calls": 0,
        }
    if action.type == "simulate_price_review":
        return {
            "simulation": True,
            "message": "模拟执行完成：仅保存调价复核预览，售价未改变，未连接店铺。",
            "action_type": action.type, "sku": action.sku,
            "proposed_price_cents": action.proposed_price_cents,
            "margin_pct": action.margin_pct, "currency": "USD",
            "side_effect_count": 1, "external_calls": 0,
        }
    return {"simulation": True, "message": "模拟执行完成：已生成成本核查任务预览。", "sku": action.sku, "action_type": action.type, "side_effect_count": 1, "external_calls": 0}


def execution_output(execution: Execution, replayed=False):
    return ExecuteOutput(
        execution_id=execution.id, recommendation_id=execution.recommendation_id,
        status=execution.status, simulation=execution.simulation,
        result=execution.result, error=execution.error, replayed=replayed,
    )


def execute_once(session: Session, recommendation_id: str, key: str, actor: Actor, request_id: str) -> ExecuteOutput:
    require_role(actor, "approver")
    key = scoped_idempotency_key(actor.tenant_id, key)
    guarded = session.scalar(select(Recommendation).where(
        Recommendation.id == recommendation_id,
        Recommendation.tenant_id == actor.tenant_id,
    ))
    if guarded is None:
        raise DomainError("recommendation_not_found", "建议不存在", 404)
    assert_simulation_only(guarded.action)
    assert_margin_allows(guarded.action, stage="execute")
    # First write serializes competing transactions on SQLite and locks the row on PostgreSQL.
    claimed = session.execute(update(Recommendation).where(
        Recommendation.id == recommendation_id, Recommendation.status == "approved",
        Recommendation.tenant_id == actor.tenant_id,
    ).values(status="executing"))
    occupied = session.scalar(select(Execution).where(
        Execution.idempotency_key == key, Execution.tenant_id == actor.tenant_id,
    ))
    if occupied and occupied.recommendation_id != recommendation_id:
        raise DomainError("idempotency_conflict", "该执行请求键已用于其他建议", 409)
    if claimed.rowcount != 1:
        existing = session.scalar(select(Execution).where(
            Execution.recommendation_id == recommendation_id,
            Execution.tenant_id == actor.tenant_id,
        ))
        if existing:
            record(session, actor, "execution.replayed", "recommendation", recommendation_id, request_id, "replayed", {"execution_id": existing.id})
            return execution_output(existing, replayed=True)
        recommendation = session.scalar(select(Recommendation).where(
            Recommendation.id == recommendation_id, Recommendation.tenant_id == actor.tenant_id,
        ))
        if recommendation is None:
            raise DomainError("recommendation_not_found", "建议不存在", 404)
        raise DomainError("not_approved", "只有已批准的建议可以模拟执行", 409, {"status": recommendation.status})
    recommendation = session.get(Recommendation, recommendation_id)
    session.refresh(recommendation)
    body = recommendation.body if isinstance(recommendation.body, dict) else {}
    snapshot = body.get("approval")
    if not isinstance(snapshot, dict) or snapshot.get("version") != APPROVAL_SNAPSHOT_VERSION:
        raise DomainError(
            "approval_snapshot_missing", "审批快照缺失，请重新分析并审批", 409,
            {"status": recommendation.status},
            audit_action="execution.stale",
        )
    actual_action_hash = _canonical_hash(recommendation.action)
    if actual_action_hash != snapshot.get("action_hash"):
        raise DomainError(
            "action_changed", "审批后动作参数已变化，拒绝执行", 409,
            {
                "approved_action_hash": snapshot.get("action_hash"),
                "current_action_hash": actual_action_hash,
            },
            audit_action="execution.action_changed",
        )
    scope = _snapshot_scope(snapshot.get("scope"))
    current_ledger_hash = ledger_fingerprint(session, scope, actor.tenant_id)
    if current_ledger_hash != snapshot.get("ledger_hash"):
        raise DomainError(
            "approval_stale", "审批后账本已变化，请重新分析并审批", 409,
            {
                "approved_ledger_hash": snapshot.get("ledger_hash"),
                "current_ledger_hash": current_ledger_hash,
                "captured_at": snapshot.get("captured_at"),
            },
            audit_action="execution.stale",
        )
    _verify_replenishment(session, recommendation, scope, actor.tenant_id, executing=True)
    analysis = session.scalar(select(Analysis).where(
        Analysis.id == recommendation.analysis_id, Analysis.tenant_id == actor.tenant_id,
    ))
    if analysis is None:
        raise DomainError("analysis_not_found", "分析不存在", 404)
    trial_hash = verify_trial(recommendation, analysis, approved_hash=snapshot.get("trial_hash", ""))
    execution = Execution(
        id=new_id(), tenant_id=actor.tenant_id, recommendation_id=recommendation_id, idempotency_key=key,
        status="executing", actor=actor.id, request_id=request_id, simulation=True,
    )
    session.add(execution)
    session.flush()
    record(session, actor, "execution.started", "recommendation", recommendation_id, request_id, details={"simulation": True, "execution_id": execution.id})
    try:
        action = SimulationAction.model_validate(recommendation.action)
        execution.result = simulate_action(action)
        if trial_hash:
            plan = body["proposal"]["plan"]
            item = plan["candidate"]
            execution.result["trial"] = {
                "id": "TR-" + execution.id, "state": "draft", "simulation": True,
                "plan_hash": trial_hash, "sku": item["sku"], "supplier": item["supplier"],
                "quantity": item["moq"], "unit_cents": item["cost"], "total_cents": plan["lot_cost"],
            }
        if snapshot.get("supply_hash"):
            proposal = body["proposal"]
            execution.result = {
                **execution.result,
                "requisition": {
                    "id": "MR-" + execution.id, "state": "draft", "simulation": True,
                    "total_cents": proposal["plan"]["spent"], "currency": "USD",
                    "lines": proposal["lines"], "plan_hash": snapshot["supply_hash"],
                },
            }
        execution.status = recommendation.status = "executed"
        record(session, actor, "execution.executed", "recommendation", recommendation_id, request_id, details=execution.result)
    except Exception as exc:
        execution.status = recommendation.status = "execution_failed"
        execution.error = {"code": "simulation_failed", "message": str(exc), "exception_type": type(exc).__name__}
        record(session, actor, "execution.failed", "recommendation", recommendation_id, request_id, "failure", execution.error)
    analysis.status = execution.status
    session.flush()
    return execution_output(execution)
