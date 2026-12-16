from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import select

from app.models import Recommendation

EVALUATE = "/api/demo/selection/evaluate"
PROPOSE = "/api/demo/selection/propose"
ITEM = {
    "name": "65W 氮化镓充电器", "category": "充电设备", "sku": "GAN-65", "supplier": "南湾电子",
    "price": 3000, "cost": 1100, "freight": 300, "ads": 250, "fee_bps": 1200,
    "units": 1800, "previous": 1200, "trend": [35, 44, 52, 60, 58, 72, 69, 83],
    "rival_price": 3200, "sellers": 18, "lead_days": 9, "moq": 50, "quality": 98,
    "sources": ["合成样例 · GAN-65"],
}


def test_trial_math_and_input_validation(client, analyst):
    assert client.post(EVALUATE, json=ITEM).status_code == 401
    plan = client.post(EVALUATE, headers=analyst, json=ITEM).json()
    assert plan["scores"] == {"margin": 33, "demand": 25, "trend": 15, "competition": 10, "supply": 14}
    assert plan["score"] == 97 and plan["blocks"] == []
    assert plan["contribution"] == 990 and plan["lot_cost"] == 55000
    assert plan["break_even"] == 1875
    for change in ({"cost": 0}, {"score": 100}, {"price": 3.5}, {"quality": True}, {"trend": [100, 101, 0, 0]}):
        assert client.post(EVALUATE, headers=analyst, json={**ITEM, **change}).status_code == 422
    case = {**ITEM, "price": 3001, "previous": 0, "trend": [100, 90, 80, 79]}
    result = client.post(EVALUATE, headers=analyst, json=case).json()
    assert result["commission"] == 361 and result["scores"]["trend"] == 0
    assert result["scores"]["demand"] == 15


@pytest.mark.parametrize(("change", "block"), [
    ({"cost": 1641}, "margin"), ({"moq": 182}, "budget"), ({"lead_days": 31}, "delivery"),
    ({"quality": 89}, "quality"), ({"units": 0, "trend": [80, 50, 30, 10]}, "score"),
])
def test_trial_blocks_even_with_valid_hash(client, analyst, change, block):
    item = {**ITEM, **change}
    plan = client.post(EVALUATE, headers=analyst, json=item).json()
    assert block in plan["blocks"]
    result = client.post(PROPOSE, headers=analyst, json={"candidate": item, "plan_hash": plan["plan_hash"]})
    assert result.json()["error"]["code"] == "trial_blocked"


def test_trial_recompute_approval_and_concurrent_replay(client, analyst, approver):
    plan = client.post(EVALUATE, headers=analyst, json=ITEM).json()
    payload = {"candidate": ITEM, "plan_hash": plan["plan_hash"]}
    changed = {**payload, "candidate": {**ITEM, "cost": 100}}
    assert client.post(PROPOSE, headers=analyst, json=changed).json()["error"]["code"] == "trial_stale"
    proposal = client.post(PROPOSE, headers=analyst, json=payload).json()
    assert client.post(PROPOSE, headers=analyst, json=payload).json()["id"] == proposal["id"]
    path = "/api/recommendations/" + proposal["id"]
    decision = {"reason": "已核价格和交付"}
    assert client.post(path + "/approve", headers=analyst, json=decision).status_code == 403
    assert client.post(path + "/execute", headers={**approver, "Idempotency-Key": "trial-unapproved"}).status_code == 409
    approved = client.post(path + "/approve", headers=approver, json=decision)
    assert approved.json()["body"]["approval"]["trial_hash"] == plan["plan_hash"]

    def execute(index):
        return client.post(path + "/execute", headers={**approver, "Idempotency-Key": f"trial-run-{index}"}).json()

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(execute, range(3)))
    assert sum(row["replayed"] for row in results) == 2
    assert len({row["result"]["trial"]["id"] for row in results}) == 1
    result = client.get(path, headers=analyst).json()["execution"]["result"]
    assert result["external_calls"] == 0 and result["trial"]["state"] == "draft"
    assert result["trial"]["total_cents"] == 55000 and result["trial"]["quantity"] == 50


@pytest.mark.parametrize("approve_first", [True, False])
def test_trial_detects_changed_terms(client, analyst, approver, approve_first):
    plan = client.post(EVALUATE, headers=analyst, json=ITEM).json()
    payload = {"candidate": ITEM, "plan_hash": plan["plan_hash"]}
    identifier = client.post(PROPOSE, headers=analyst, json=payload).json()["id"]
    path = "/api/recommendations/" + identifier
    if approve_first:
        assert client.post(path + "/approve", headers=approver, json={"reason": "已核对"}).status_code == 200
    with client.app.state.factory.begin() as session:
        row = session.scalar(select(Recommendation).where(Recommendation.id == identifier))
        edited = {**plan, "candidate": {**ITEM, "cost": 1}}
        row.body = {**row.body, "proposal": {**row.body["proposal"], "plan": edited}}
    response = (client.post(path + "/execute", headers={**approver, "Idempotency-Key": "trial-stale"})
                if approve_first else client.post(path + "/approve", headers=approver, json={"reason": "复核报价"}))
    assert response.json()["error"]["code"] == "trial_stale"
    assert client.get(path, headers=analyst).json()["execution"] is None
