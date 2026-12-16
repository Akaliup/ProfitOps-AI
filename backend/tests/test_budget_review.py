from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import select

from app.models import Order
from app.schemas import BudgetReview
from app.services import review_budget
from app.errors import DomainError


def test_budget_review_freezes_server_amounts_and_replays(client, analyst, approver, recommendation):
    path = f"/api/recommendations/{recommendation}"
    payload = {"reason": "复核流量风险", "budget_review": {"adjustment_pct": 13, "lost_units": 10}}
    assert client.post(path + "/approve", headers=analyst, json=payload).status_code == 403
    assert client.post(path + "/reject", headers=approver, json=payload).status_code == 422
    approved = client.post(path + "/approve", headers=approver, json=payload)
    assert approved.status_code == 200, approved.text
    snapshot = approved.json()["body"]["approval"]
    assert snapshot["original_action"]["adjustment_pct"] == 15
    action = snapshot["action"]
    assert action == approved.json()["action"]
    scenario = snapshot["budget_review"]
    before = action["baseline_daily_budget"]
    assert action["proposed_daily_budget"] == (before * 87 + 99) // 100
    assert scenario["profit_delta"] == (before - action["proposed_daily_budget"]) * 30 - scenario["lost_contribution"]
    assert scenario["lost_contribution"] > 0
    headers = {**approver, "Idempotency-Key": "review-replay"}
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(lambda _: client.post(path + "/execute", headers=headers).json(), range(3)))
    assert len({row["execution_id"] for row in results}) == 1
    assert sum(row["replayed"] for row in results) == 2
    assert results[0]["result"]["after"]["daily_budget"] == action["proposed_daily_budget"]
    logs = client.get(f"/api/audit-logs?object_id={recommendation}", headers=analyst).json()["items"]
    assert next(row for row in logs if row["action"] == "recommendation.approve")["details"]["budget_review"] == scenario


def test_unprofitable_or_invalid_review_leaves_draft_untouched(client, approver, recommendation):
    path = f"/api/recommendations/{recommendation}"
    original = client.get(path, headers=approver).json()
    def approve(**changes):
        review = {"adjustment_pct": 1, "lost_units": 100, **changes}
        return client.post(path + "/approve", headers=approver, json={"reason": "风险测试", "budget_review": review})
    for values in ({"adjustment_pct": 16}, {"lost_units": -1}, {"lost_units": 1.5},
                   {"adjustment_pct": True}, {"lost_units": 1000000}, {"profit_delta": 99}):
        assert approve(**values).status_code == 422
    blocked = approve()
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "budget_not_profitable"
    assert client.get(path, headers=approver).json() == original
    with client.app.state.factory.begin() as session:
        session.scalar(select(Order)).sales += 1
    assert approve(lost_units=0).json()["error"]["code"] == "recommendation_stale"


def test_interview_sales_threshold_on_seeded_ledger(client, approver, recommendation):
    path = f"/api/recommendations/{recommendation}/approve"
    review = {"adjustment_pct": 15, "lost_units": 87}
    payload = {"reason": "检查销量临界点", "budget_review": review}
    blocked = client.post(path, headers=approver, json=payload)
    assert blocked.status_code == 409
    assert blocked.json()["error"]["code"] == "budget_not_profitable"
    review["lost_units"] = 86
    approved = client.post(path, headers=approver, json=payload)
    assert approved.status_code == 200
    scenario = approved.json()["body"]["approval"]["budget_review"]
    assert scenario["profit_delta"] == 95
    assert scenario["break_even_units"] == 86


def test_reviewed_action_rechecks_ledger_before_execution(client, approver, recommendation):
    path = f"/api/recommendations/{recommendation}"
    payload = {"reason": "复核通过", "budget_review": {"adjustment_pct": 10, "lost_units": 0}}
    assert client.post(path + "/approve", headers=approver, json=payload).status_code == 200
    with client.app.state.factory.begin() as session:
        session.scalar(select(Order)).sales += 10
    result = client.post(path + "/execute", headers={**approver, "Idempotency-Key": "review-stale"})
    assert result.json()["error"]["code"] == "approval_stale"
    assert client.get(path, headers=approver).json()["execution"] is None


def test_review_rounds_conservatively_and_blocks_exact_break_even():
    snapshot = {
        "scope": {"period": {"start_date": "2026-10-01", "end_date": "2026-10-01"}},
        "action": {"type": "adjust_ad_budget", "baseline_daily_budget": 100, "sku": "sku", "product_id": "product"},
        "sku_breakdown": [{"sku": "sku", "product_id": "product", "ad_spend_delta": 10,
                           "current": {"units": 3, "net_profit": -90, "ad_spend": 100}}],
    }
    assert review_budget(snapshot, BudgetReview(adjustment_pct=10, lost_units=1))["lost_contribution"] == 4
    with pytest.raises(DomainError, match="预计利润没有改善"):
        review_budget(snapshot, BudgetReview(adjustment_pct=10, lost_units=3))
