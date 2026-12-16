from concurrent.futures import ThreadPoolExecutor

from sqlalchemy import select

from app.models import DailyOperation, Recommendation

PREVIEW = "/api/demo/supply/preview"
PROPOSE = "/api/demo/supply/propose"


def test_constrained_replenishment_and_idempotent_readback(client, analyst, approver):
    payload = {"budget_cents": 200000}
    plan = client.post(PREVIEW, headers=analyst, json=payload).json()
    assert len(plan["rows"]) == 6
    assert plan["spent"] == sum(row["subtotal"] for row in plan["rows"]) <= 200000
    assert plan["spent"] + plan["remaining"] == 200000
    assert any(row["late"] and not row["timely_inbound"] for row in plan["rows"])
    assert any(row["timely_inbound"] and not row["at_risk"] for row in plan["rows"])
    for row in plan["rows"]:
        assert row["allocated"] <= row["reorder_quantity"]
        assert row["allocated"] % row["case_pack"] == 0
        if row["allocated"]:
            assert row["at_risk"] and row["allocated"] >= row["moq"]
    payload["plan_hash"] = plan["plan_hash"]
    assert client.post(PROPOSE, headers=analyst, json={**payload, "spent": 1}).status_code == 422
    assert client.post(PROPOSE, headers=analyst, json={**payload, "budget_cents": 500000}).status_code == 409
    proposal = client.post(PROPOSE, headers=analyst, json=payload).json()
    assert client.post(PROPOSE, headers=analyst, json=payload).json()["id"] == proposal["id"]
    path = "/api/recommendations/" + proposal["id"]
    assert client.post(path + "/approve", headers=analyst, json={"reason": "无权限"}).status_code == 403
    assert client.post(path + "/approve", headers=approver, json={"reason": "批准演示"}).status_code == 200
    def execute(index):
        return client.post(path + "/execute", headers={**approver, "Idempotency-Key": f"mock-retry-{index}"}).json()
    with ThreadPoolExecutor(max_workers=3) as pool:
        receipts = list(pool.map(execute, range(3)))
    assert sum(not item["replayed"] for item in receipts) == 1
    stored = client.get(path, headers=analyst).json()["execution"]["result"]["requisition"]
    assert stored["state"] == "draft" and stored["simulation"]
    assert stored["total_cents"] == plan["spent"] == sum(line["subtotal"] for line in stored["lines"])
    assert all(row["result"]["requisition"] == stored for row in receipts)


def test_supply_stale_stock_and_tiny_budget(client, analyst, approver):
    payload = {"budget_cents": 1, "store_id": "us-store"}
    small = client.post(PREVIEW, headers=analyst, json=payload).json()
    assert not small["spent"] and len(small["rows"]) == 3
    payload["plan_hash"] = small["plan_hash"]
    assert client.post(PROPOSE, headers=analyst, json=payload).json()["error"]["code"] == "no_allocation"
    payload = {"budget_cents": 75000, "store_id": "us-store"}
    preview = client.post(PREVIEW, headers=analyst, json=payload).json()
    payload["plan_hash"] = preview["plan_hash"]
    proposal = client.post(PROPOSE, headers=analyst, json=payload).json()
    path = "/api/recommendations/" + proposal["id"]
    assert client.post(path + "/approve", headers=approver, json={"reason": "原计划"}).status_code == 200
    with client.app.state.factory.begin() as session:
        session.get(DailyOperation, preview["rows"][0]["evidence_id"]).inventory += 1
    assert client.post(PROPOSE, headers=analyst, json=payload).json()["error"]["code"] == "supply_stale"
    result = client.post(path + "/execute", headers={**approver, "Idempotency-Key": "supply-stale"})
    assert result.json()["error"]["code"] == "approval_stale"
    assert client.get(path, headers=analyst).json()["execution"] is None


def test_supply_cannot_approve_altered_allocation(client, analyst, approver):
    payload = {"budget_cents": 500000}
    payload["plan_hash"] = client.post(PREVIEW, headers=analyst, json=payload).json()["plan_hash"]
    proposal = client.post(PROPOSE, headers=analyst, json=payload).json()
    with client.app.state.factory.begin() as session:
        row = session.scalar(select(Recommendation).where(Recommendation.id == proposal["id"]))
        row.body = {**row.body, "proposal": {**row.body["proposal"], "lines": []}}
    result = client.post("/api/recommendations/" + proposal["id"] + "/approve", headers=approver, json={"reason": "测试"})
    assert result.json()["error"]["code"] == "recommendation_stale"
