"""Local supplier quotes and a constrained purchase requisition for the demo ledger."""
from datetime import timedelta
from decimal import Decimal

from pydantic import Field
from sqlalchemy import select

from .errors import DomainError
from .inventory import InventoryPolicy, calculate_inventory
from .metrics import resolve_query_scope
from .models import DailyOperation, Order, Product
from .schemas import StrictModel


class SupplyRequest(StrictModel):
    budget_cents: int = Field(strict=True, ge=1, le=10_000_000)
    store_id: str | None = Field(default=None, min_length=1, max_length=40)


class SupplyProposal(SupplyRequest):
    plan_hash: str = Field(pattern=r"^[0-9a-f]{64}$")


QUOTES = {
    "TRAVEL-BAG-01": ("远山箱包", 1600, 12, 24, 6, 72, 18),
    "THERMO-02": ("澄海器具", 1000, 10, 20, 10, 108, 16),
    "USB-HUB-03": ("新港电子", 1400, 7, 12, 6, 140, 3),
}


def supply_plan(session, tenant_id, scope, budget_cents):
    if tenant_id != "demo" or scope.period.days != 30:
        raise DomainError("demo_scope_only", "合成报价仅适用于演示租户的 30 天账本", 403)
    end = scope.period.end_date
    policy = InventoryPolicy(lookback_days=30, min_observed_days=30)
    operations = select(DailyOperation, Product.sku, Product.name).join(
        Product, Product.id == DailyOperation.product_id
    ).where(DailyOperation.tenant_id == tenant_id, Product.tenant_id == tenant_id, DailyOperation.date == end)
    orders = select(Order.store_id, Order.product_id, Order.date, Order.quantity).where(
        Order.tenant_id == tenant_id, Order.date.between(scope.period.start_date, end),
    )
    if scope.store_id:
        operations = operations.where(DailyOperation.store_id == scope.store_id)
        orders = orders.where(Order.store_id == scope.store_id)
    demand = {}
    for store, product, day, quantity in session.execute(orders):
        daily = demand.setdefault((store, product), {})
        daily[day] = daily.get(day, 0) + quantity
    rows = []
    for operation, sku, name in session.execute(operations):
        if sku not in QUOTES or not operation.complete:
            raise DomainError("missing_quote", "商品缺少演示报价或当日库存不完整", 409)
        supplier, price, lead, moq, pack, reserved, eta = QUOTES[sku]
        daily = demand.get((operation.store_id, operation.product_id), {})
        units = sum(daily.values())
        if operation.inventory < reserved or len(daily) < 30:
            raise DomainError("insufficient_data", "库存低于预留量或缺少连续 30 天销量", 409)
        payload = {
            "on_hand": operation.inventory, "reserved": reserved, "inbound_quantity": operation.inbound_inventory,
            "inbound_eta": str(end + timedelta(days=eta)), "lead_time_days": lead,
            "safety_stock_days": 5, "moq": moq, "case_pack": pack,
        }
        line = calculate_inventory(payload, units, 30, len(daily), end, end, policy)
        effective = line["available"] + line["timely_inbound"]
        cover = Decimal(effective * 30) / units
        rows.append({
            **line, "store_id": operation.store_id, "product_id": operation.product_id,
            "sku": sku, "name": name, "supplier": supplier, "unit_cents": price, "units": units,
            "effective_days": float(cover.quantize(Decimal("0.01"))), "at_risk": cover <= 14,
            "late": cover < lead, "evidence_id": operation.id,
        })
    if not rows or len(rows) != len(demand) or len(rows) != (3 if scope.store_id else 6):
        raise DomainError("incomplete_supply", "无法匹配库存与销量，请检查演示账本", 409)
    rows.sort(key=lambda row: (row["effective_days"], row["sku"], row["store_id"]))
    remaining = budget_cents
    for row in rows:
        affordable = remaining // row["unit_cents"] // row["case_pack"] * row["case_pack"]
        quantity = min(row["reorder_quantity"], affordable) if row["at_risk"] else 0
        if quantity < row["moq"]:
            quantity = 0
        row["allocated"] = quantity
        row["subtotal"] = quantity * row["unit_cents"]
        remaining -= row["subtotal"]
    return {
        "as_of": str(end), "budget_cents": budget_cents, "spent": budget_cents - remaining,
        "remaining": remaining, "rows": rows, "currency": "USD", "simulation": True,
    }


def preview_supply(session, actor, payload):
    from .services import _canonical_hash
    scope = resolve_query_scope(session, actor.tenant_id, None, None, payload.store_id)
    plan = supply_plan(session, actor.tenant_id, scope, payload.budget_cents)
    return {**plan, "plan_hash": _canonical_hash(plan)}


def propose_supply(session, actor, request_id, payload):
    from .proposals import _report, _save
    from .services import SimulationAction, _canonical_hash
    scope = resolve_query_scope(session, actor.tenant_id, None, None, payload.store_id)
    report, findings = _report(session, actor.tenant_id, scope)
    plan = supply_plan(session, actor.tenant_id, scope, payload.budget_cents)
    if _canonical_hash(plan) != payload.plan_hash:
        raise DomainError("supply_stale", "预览依据已变化，请刷新后重新测算", 409)
    lines = [dict(row, reorder_quantity=row["allocated"]) for row in plan["rows"] if row["allocated"]]
    if not lines:
        raise DomainError("no_allocation", "预算不足起订量或没有 14 天内的断货风险", 409)
    first = lines[0]
    action = SimulationAction(
        type="simulate_replenishment", sku=first["sku"], product_id=first["product_id"],
        source_period=report.period.model_dump(mode="json"), line_count=len(lines),
        replenish_quantity=sum(row["allocated"] for row in lines),
    )
    return _save(
        session, actor, request_id, kind="supply-" + payload.plan_hash, report=report, findings=findings,
        action=action, title=f"限额补货 · {len(lines)} 条模拟采购明细",
        recommendation=f"按有效库存天数从低到高分配预算，共 {plan['spent']} 美分。",
        proposal={"kind": "limited_replenishment", "plan": plan, "as_of": plan["as_of"], "lines": lines},
        risks=["交期晚于库存耗尽日时仍需人工协调加急。"],
        missing=["合成报价不包含运费、税费及折扣。"],
    )
