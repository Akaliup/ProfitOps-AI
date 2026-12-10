"""Deterministic inventory policy; Decimal throughout and no external effects."""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_CEILING

from pydantic import Field
from sqlalchemy import select

from .models import Order, Product, SourceRecord, Store
from .schemas import StrictModel
from .errors import DomainError


class InventoryPolicy(StrictModel):
    lookback_days: int = Field(28, ge=1, le=365)
    min_observed_days: int = Field(7, ge=1, le=365)
    max_snapshot_age_days: int = Field(7, ge=0, le=365)
    review_days: int = Field(7, ge=0, le=365)
    high_buffer_days: int = Field(3, ge=0, le=365)
    medium_buffer_days: int = Field(7, ge=0, le=365)


def calculate_inventory(payload, units, days, observed_days, as_of, snapshot_date, policy):
    available = payload['on_hand'] - payload['reserved']
    rate = Decimal(units) / days
    coverage = Decimal(available) / rate if rate else None
    lead, safety = payload['lead_time_days'], payload['safety_stock_days']
    eta = date.fromisoformat(payload['inbound_eta']) if payload.get('inbound_eta') else None
    eta_days = (eta - as_of).days if eta else None
    timely = payload['inbound_quantity'] if eta_days is not None and 0 <= eta_days <= lead and (coverage is None or Decimal(eta_days) <= coverage) else 0
    insufficient = observed_days < policy.min_observed_days or (as_of - snapshot_date).days > policy.max_snapshot_age_days
    target = rate * (lead + safety + policy.review_days)
    needed = max(Decimal(0), target - available - timely)
    quantity = int(needed.to_integral_value(rounding=ROUND_CEILING))
    if quantity:
        quantity = max(quantity, payload['moq'])
        quantity = ((quantity + payload['case_pack'] - 1) // payload['case_pack']) * payload['case_pack']
    effective = (Decimal(available + timely) / rate) if rate else None
    risk = 'INSUFFICIENT_DATA' if insufficient else 'LOW'
    if not insufficient and effective is not None:
        risk = 'CRITICAL' if effective < lead else 'HIGH' if effective <= lead + policy.high_buffer_days else 'MEDIUM' if effective <= lead + safety + policy.medium_buffer_days else 'LOW'
    return {**payload, 'available': available, 'daily_sales': str(rate.quantize(Decimal('.0001'))), 'coverage_days': str(coverage.quantize(Decimal('.01'))) if coverage is not None else None, 'safety_stock': str(rate * safety), 'reorder_point': str(rate * (lead + safety)), 'timely_inbound': timely, 'risk': risk, 'reorder_quantity': None if insufficient else quantity, 'observed_days': observed_days, 'status': 'insufficient_data' if insufficient else 'no_demand' if not units else 'ok'}


def inventory_report(session, tenant_id, as_of, store_id=None, policy=None):
    policy = policy or InventoryPolicy()
    if as_of.toordinal() < policy.lookback_days:
        raise DomainError("invalid_period", "库存回看周期超出支持的日期范围", 422)
    start = as_of - timedelta(days=policy.lookback_days - 1)
    if store_id and session.scalar(select(Store.id).where(Store.tenant_id == tenant_id, Store.id == store_id)) is None:
        raise DomainError('store_not_found', '店铺不存在', 404)
    query = select(SourceRecord, Product.sku).join(Product, Product.id == SourceRecord.product_id).where(
        SourceRecord.tenant_id == tenant_id, Product.tenant_id == tenant_id,
        SourceRecord.kind == 'inventory', SourceRecord.date <= as_of,
    )
    if store_id:
        query = query.where(SourceRecord.store_id == store_id)
    snapshots = {}
    for row, sku in session.execute(query.order_by(SourceRecord.date.desc())):
        snapshots.setdefault((row.store_id, row.product_id), (row, sku))
    items = []
    if snapshots:
        orders = select(Order.store_id, Order.product_id, Order.id, Order.date, Order.quantity).where(
            Order.tenant_id == tenant_id, Order.date.between(start, as_of),
        )
        if store_id:
            orders = orders.where(Order.store_id == store_id)
        demand = defaultdict(list)
        for store, product, order_id, day, quantity in session.execute(orders):
            key = store, product
            if key in snapshots:
                demand[key].append((order_id, day, quantity))
        for (store, product), (snapshot, sku) in snapshots.items():
            matching = demand.get((store, product), ())
            # Without a feed coverage manifest, only dates with orders are confirmed.
            observed = len({day for _, day, _ in matching})
            units = sum(quantity for _, _, quantity in matching)
            result = calculate_inventory(snapshot.payload, units, policy.lookback_days, observed, as_of, snapshot.date, policy)
            items.append(dict(result, store_id=store, sku=sku, product_id=product, snapshot_date=str(snapshot.date), evidence_id='inventory-' + snapshot.id, source_id=snapshot.id, import_batch_id=snapshot.batch_id, order_ids=[order_id for order_id, _, _ in matching]))
    return {'as_of': str(as_of), 'period': {'start_date': str(start), 'end_date': str(as_of)}, 'policy': policy.model_dump(), 'items': items, 'missing_inventory': not bool(items), 'coverage_note': '没有订单覆盖声明时仅将有订单的日期视为已观察日期 零销量与缺失数据不混同'}


REORDER_RISKS = {'CRITICAL', 'HIGH', 'MEDIUM'}


def replenishment_lines(session, tenant_id, as_of: date, store_id: str | None) -> list[dict]:
    report = inventory_report(session, tenant_id, as_of, store_id)
    lines = []
    for item in report["items"]:
        quantity = item.get("reorder_quantity") or 0
        if item.get("risk") not in REORDER_RISKS or not quantity:
            continue
        if item.get("status") in {"insufficient_data", "no_demand"}:
            continue
        lines.append({
            "store_id": item["store_id"], "sku": item["sku"], "product_id": item["product_id"],
            "on_hand": item.get("on_hand"), "available": item.get("available"),
            "reorder_quantity": quantity, "risk": item["risk"],
            "coverage_days": item.get("coverage_days"),
            "evidence_id": item.get("evidence_id"),
            "daily_sales": item.get("daily_sales"),
        })
    lines.sort(key=lambda row: (-row["reorder_quantity"], row["sku"]))
    return lines
