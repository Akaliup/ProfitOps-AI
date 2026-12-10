import hashlib
import json
from collections import Counter
from datetime import timedelta
from decimal import Decimal, ROUND_HALF_UP
from itertools import islice

from sqlalchemy import func, literal, select
from sqlalchemy.exc import OperationalError

from .errors import DomainError
from .models import DailyOperation, Order, Product, Store
from .schemas import (
    AnalysisRequest, Change, DataQuality, Driver, DriverReport, MetricsInput,
    MetricsReport, Period, RawMetrics, Totals,
)

MONEY_FIELDS = ("sales", "discounts", "refunds", "cogs", "ad_spend", "fulfillment", "platform_fees", "other_costs")
ORDER_FIELDS = tuple(field for field in MONEY_FIELDS if field != "ad_spend")
LABELS = {
    "sales": "销售额", "discounts": "折扣", "refunds": "退款", "cogs": "采购成本",
    "ad_spend": "广告支出", "fulfillment": "物流履约", "platform_fees": "平台手续费", "other_costs": "其他可变成本",
}


def rounded_ratio(numerator: int, denominator: int) -> float | None:
    if denominator == 0:
        return None
    return float((Decimal(numerator) / Decimal(denominator) * 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def calculate_totals(totals: Totals) -> Totals:
    net_sales = totals.sales - totals.discounts - totals.refunds
    profit = net_sales - sum(getattr(totals, field) for field in ("cogs", "ad_spend", "fulfillment", "platform_fees", "other_costs"))
    return totals.model_copy(update={"net_sales": net_sales, "net_profit": profit, "margin_pct": rounded_ratio(profit, net_sales)})


def resolve_query_scope(session, tenant_id, start_date, end_date, store_id) -> MetricsInput:
    try:
        request = AnalysisRequest(start_date=start_date, end_date=end_date, store_id=store_id)
    except ValueError as exc:
        raise DomainError("invalid_period", str(exc), 422) from exc
    return resolve_scope(session, request, tenant_id)


def resolve_scope(session, request: AnalysisRequest, tenant_id: str = "demo") -> MetricsInput:
    if request.store_id and session.scalar(_scoped_stores(tenant_id, request.store_id)) is None:
        raise DomainError("store_not_found", "店铺不存在", 404)
    if request.start_date is not None:
        period = Period(start_date=request.start_date, end_date=request.end_date)
    else:
        last_day = session.scalar(
            select(func.max(DailyOperation.date)).where(DailyOperation.tenant_id == tenant_id)
        )
        if last_day is None:
            raise DomainError("no_data", "尚无经营数据，请初始化演示数据", 409)
        if last_day.toordinal() < 60:
            raise DomainError("invalid_period", "账本日期无法覆盖默认报告与上一周期", 422)
        period = Period(start_date=last_day - timedelta(days=29), end_date=last_day)
    return MetricsInput(period=period, store_id=request.store_id)


def _scoped_stores(tenant_id, store_id):
    query = select(Store.id).where(Store.tenant_id == tenant_id)
    return query.where(Store.id == store_id) if store_id else query


def _ledger_rows(model, tenant_id, scope, previous):
    return select(model).where(
        model.tenant_id == tenant_id, model.date.between(previous.start_date, scope.period.end_date),
        model.store_id.in_(_scoped_stores(tenant_id, scope.store_id)),
    )


def _order_amounts(session, query):
    amounts = [getattr(Order, field) for field in ORDER_FIELDS]
    keys = (Order.date, Order.product_id)
    grouped = query.with_only_columns(
        *keys, *(func.sum(column) for column in amounts), func.count(), func.sum(Order.quantity),
    ).group_by(*keys)
    try:
        # Materialize grouped results before updating totals so overflow can retry safely.
        return session.execute(grouped).all()
    except OperationalError as exc:
        if session.get_bind().dialect.name != "sqlite" or str(exc.orig) != "integer overflow":
            raise
        # SQLite SUM uses signed 64-bit integers. Python preserves exact cents beyond that range.
        return session.execute(query.with_only_columns(*keys, *amounts, literal(1), Order.quantity))


def fetch_metrics(session, scope: MetricsInput, tenant_id: str = "demo") -> RawMetrics:
    days = scope.period.days
    previous = scope.period.previous()
    stores = session.scalars(_scoped_stores(tenant_id, scope.store_id).order_by(Store.id)).all()
    if scope.store_id and not stores:
        raise DomainError("store_not_found", "店铺不存在", 404)
    products = session.scalars(select(Product).where(Product.tenant_id == tenant_id).order_by(Product.sku)).all()
    daily = {previous.start_date + timedelta(days=i): Counter() for i in range(days * 2)}
    sku = {product.id: (Counter(), Counter()) for product in products}
    inventory, inbound = Counter(), Counter()
    totals = Counter(), Counter()
    orders = _ledger_rows(Order, tenant_id, scope, previous)
    for business_date, product_id, *values in _order_amounts(session, orders):
        if product_id not in sku:
            raise DomainError("invalid_ledger_product", "订单引用了当前租户之外的商品", 409)
        side = int(business_date >= scope.period.start_date)
        amounts = dict(zip((*ORDER_FIELDS, "orders", "units"), values))
        for target in (daily[business_date], totals[side], sku[product_id][side]):
            target.update(amounts)
    operations = _ledger_rows(DailyOperation, tenant_id, scope, previous).with_only_columns(
        DailyOperation.store_id, DailyOperation.product_id, DailyOperation.date, DailyOperation.ad_spend,
        DailyOperation.inventory, DailyOperation.inbound_inventory, DailyOperation.complete,
    )
    observed = set()
    incomplete = 0
    for store_id, product_id, business_date, spend, stock, incoming, complete in session.execute(operations):
        if product_id not in sku:
            raise DomainError("invalid_ledger_product", "经营记录引用了当前租户之外的商品", 409)
        observed.add((store_id, product_id, business_date))
        incomplete += not complete
        side = int(business_date >= scope.period.start_date)
        for target in (daily[business_date], totals[side], sku[product_id][side]):
            target["ad_spend"] += spend
        if business_date == scope.period.end_date:
            inventory[product_id] += stock
            inbound[product_id] += incoming
    expected = len(stores) * len(products) * days * 2
    missing_count = expected - len(observed)
    missing_examples = list(islice((
        f"{day}/{store_id}/{product.sku}"
        for day in daily for store_id in stores for product in products
        if (store_id, product.id, day) not in observed
    ), min(10, missing_count)))
    issues = []
    if not stores or not products:
        issues.append("缺少店铺或 SKU 主数据")
    if missing_count:
        issues.append(f"当前与上一周期缺少 {missing_count} 条每日经营记录；不将缺失值当成经营零值")
    if incomplete:
        issues.append(f"{incomplete} 条每日经营记录被标记为不完整")
    breakdown = []
    for product in products:
        old_amounts, new_amounts = sku[product.id]
        now, before = calculate_totals(Totals(**new_amounts)), calculate_totals(Totals(**old_amounts))
        breakdown.append({
            "product_id": product.id, "sku": product.sku, "name": product.name,
            "current": now.model_dump(), "previous": before.model_dump(),
            "profit_delta": now.net_profit - before.net_profit,
            "ad_spend_delta": now.ad_spend - before.ad_spend,
            "inventory": inventory[product.id], "inbound_inventory": inbound[product.id],
        })
    return RawMetrics(
        period=scope.period, previous_period=previous, store_id=scope.store_id,
        current=Totals(**totals[1]), previous=Totals(**totals[0]),
        trend=[{"date": str(day), **calculate_totals(Totals(**value)).model_dump()} for day, value in daily.items()],
        sku_breakdown=breakdown,
        data_quality=DataQuality(
            complete=not issues, expected_records=expected, observed_records=len(observed),
            missing_records=missing_count, incomplete_records=incomplete, missing_examples=missing_examples, issues=issues,
        ),
    )


def _fingerprint_rows(session, model, tenant_id, scope, previous, fields):
    query = _ledger_rows(model, tenant_id, scope, previous).with_only_columns(
        model.id, model.store_id, model.product_id, model.date,
        *(getattr(model, field) for field in fields),
    ).order_by(model.id)
    return [
        {**row, "date": row["date"].isoformat()}
        for row in session.execute(query).mappings()
    ]


def ledger_fingerprint(session, scope: MetricsInput, tenant_id: str = "demo") -> str:
    """Hash every order and daily-operation row that can affect the scoped report.

    The fingerprint covers the current and adjacent previous period, matching
    ``fetch_metrics``. A totals-only hash would miss compensating edits across
    SKUs, so the raw row values are included and sorted by primary key.
    """
    previous = scope.period.previous()
    if scope.store_id and session.scalar(_scoped_stores(tenant_id, scope.store_id)) is None:
        raise DomainError("store_not_found", "店铺不存在", 404)
    payload = {
        "version": 1,
        "tenant_id": tenant_id,
        "scope": scope.model_dump(mode="json"),
        "previous_period": previous.model_dump(mode="json"),
        "orders": _fingerprint_rows(session, Order, tenant_id, scope, previous, ("quantity", *ORDER_FIELDS)),
        "operations": _fingerprint_rows(
            session, DailyOperation, tenant_id, scope, previous,
            ("ad_spend", "inventory", "inbound_inventory", "complete"),
        ),
    }
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def aggregate_campaigns(records, *, engagement=False):
    fields = ("ad_spend", "attributed_sales", "attributed_orders")
    if engagement:
        fields += ("clicks", "impressions")
    campaigns = {}
    for record in records:
        payload = record.payload
        campaign_id = payload.get("campaign_id") or "default"
        key = record.store_id, campaign_id
        campaign = campaigns.get(key)
        if campaign is None:
            campaign = campaigns[key] = {
                "store_id": record.store_id, "campaign_id": campaign_id,
                "campaign_name": payload.get("campaign_name") or campaign_id,
                "evidence_id": f"{record.store_id}:campaign:{campaign_id}",
                **dict.fromkeys(fields, 0),
            }
        for field in fields:
            campaign[field] += int(payload.get(field) or 0)
    return list(campaigns.values())


def build_report(raw: RawMetrics) -> MetricsReport:
    now, before = calculate_totals(raw.current), calculate_totals(raw.previous)
    changes = {}
    for field in (*MONEY_FIELDS, "net_sales", "net_profit", "orders", "units"):
        delta = getattr(now, field) - getattr(before, field)
        changes[field] = Change(absolute=delta, pct=rounded_ratio(delta, abs(getattr(before, field))))
    changes["margin_pct"] = Change(
        absolute=round(now.margin_pct - before.margin_pct, 2) if now.margin_pct is not None and before.margin_pct is not None else 0,
        pct=None,
    )
    drivers = []
    for field in MONEY_FIELDS:
        delta = getattr(now, field) - getattr(before, field)
        drivers.append(Driver(
            metric=field, label=LABELS[field], previous=getattr(before, field), current=getattr(now, field),
            contribution=delta if field == "sales" else -delta,
            source="daily_operations.ad_spend" if field == "ad_spend" else f"orders.{field}",
        ))
    decomposition = decompose_profit(raw)
    return MetricsReport(
        **raw.model_dump(exclude={"current", "previous"}), current=now, previous=before,
        changes=changes, drivers=sorted(drivers, key=lambda d: d.contribution),
        decomposition=decomposition,
        anomaly=now.sales > before.sales and now.net_profit < before.net_profit,
        bridge_verified=sum(d.contribution for d in drivers) == now.net_profit - before.net_profit,
    )


def _cents(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


_DECOMPOSITION_FORMULA = "sales change = volume effect + price effect + mix effect + residual"
_SKU_MOVEMENT_RULE = (
    "New or discontinued SKUs have no comparable ASP. Their full sales change stays in the "
    "SKU volume term before mix is separated from the portfolio volume effect. No ASP is imputed."
)


def _sku_amounts(side: dict | None) -> tuple[int, int]:
    side = side or {}
    return int(side.get("units") or 0), int(side.get("sales") or 0)


def decompose_profit(raw: RawMetrics) -> dict:
    """Explain the deterministic *sales* change using units, ASP and mix.

    This is deliberately separate from the eight-term net-profit bridge. It
    answers "did sales move because of volume or price?" without pretending
    the result is a second profit formula. Every contribution is integer cents
    and ``volume + price + mix + residual`` equals the gross-sales delta.

    A SKU with units in only one period is not dropped. There is no previous
    or current ASP to compare, so its entire sales change stays in the SKU
    volume term and the gap versus the portfolio volume effect becomes mix.
    Missing ASPs are never imputed.
    """
    current, previous = raw.current, raw.previous
    if current.units == 0 or previous.units == 0:
        return {
            "status": "INSUFFICIENT_DATA",
            "unit": "USD cents",
            "current": {"sales": current.sales, "units": current.units, "asp": None},
            "previous": {"sales": previous.sales, "units": previous.units, "asp": None},
            "contributions": {"volume": None, "price": None, "mix": None, "residual": None},
            "formula": _DECOMPOSITION_FORMULA,
            "sales_change": None,
        }
    cur_asp = Decimal(current.sales) / Decimal(current.units)
    prev_asp = Decimal(previous.sales) / Decimal(previous.units)
    sku_volume = Decimal(0)
    sku_price = Decimal(0)
    new_sales = 0
    discontinued_sales = 0
    active_rows = False
    for row in raw.sku_breakdown:
        cur_units, cur_sales = _sku_amounts(row.get("current"))
        old_units, old_sales = _sku_amounts(row.get("previous"))
        if cur_units == 0 and old_units == 0 and cur_sales == 0 and old_sales == 0:
            continue
        active_rows = True
        if cur_units > 0 and old_units > 0:
            old_asp = Decimal(old_sales) / Decimal(old_units)
            new_asp = Decimal(cur_sales) / Decimal(cur_units)
            sku_volume += Decimal(cur_units - old_units) * old_asp
            sku_price += (new_asp - old_asp) * Decimal(cur_units)
        else:
            # No comparable ASP on at least one side. Keep the sales change in
            # the volume term instead of letting it vanish into an unexplained residual.
            sku_volume += Decimal(cur_sales - old_sales)
            if old_units == 0 and cur_units > 0:
                new_sales += cur_sales
            elif cur_units == 0 and old_units > 0:
                discontinued_sales += old_sales
    if not active_rows:
        volume = Decimal(current.units - previous.units) * prev_asp
        price = (cur_asp - prev_asp) * Decimal(current.units)
        mix = Decimal(0)
    else:
        volume_total = Decimal(current.units - previous.units) * prev_asp
        mix = sku_volume - volume_total
        volume = volume_total
        price = sku_price
    sales_delta = Decimal(current.sales - previous.sales)
    volume_i, price_i, mix_i = _cents(volume), _cents(price), _cents(mix)
    residual = int(sales_delta) - volume_i - price_i - mix_i
    return {
        "status": "OK",
        "unit": "USD cents",
        "current": {"sales": current.sales, "units": current.units, "asp": _cents(cur_asp)},
        "previous": {"sales": previous.sales, "units": previous.units, "asp": _cents(prev_asp)},
        "contributions": {"volume": volume_i, "price": price_i, "mix": mix_i, "residual": residual},
        "formula": _DECOMPOSITION_FORMULA,
        "sales_change": int(sales_delta),
        "sku_movement": {
            "new_sales": new_sales,
            "discontinued_sales": discontinued_sales,
            "rule": _SKU_MOVEMENT_RULE,
        },
    }


def analyze_drivers(report: MetricsReport) -> DriverReport:
    negatives = [driver for driver in report.drivers if driver.contribution < 0]
    primary = negatives[0] if negatives else None
    if not report.data_quality.complete:
        conclusion = "数据覆盖不足，暂停经营建议。请补齐每日经营记录后重新分析。"
    elif report.anomaly and primary:
        conclusion = f"销售额上涨、净利润下降。{primary.label}增加是最大负向会计贡献项；这是利润桥归因，不代表已证明业务因果。"
    else:
        conclusion = "未检测到销售额上涨且利润下降的组合异常，暂不创建动作建议。"
    evidence = [
        {
            "id": f"ev-{driver.metric}", "metric": driver.metric, "label": driver.label,
            "current": driver.current, "previous": driver.previous, "contribution": driver.contribution,
            "period": report.period.model_dump(mode="json"),
            "previous_period": report.previous_period.model_dump(mode="json"),
            "store_id": report.store_id, "currency": "USD", "source": driver.source,
            "formula": "current - previous" if driver.metric == "sales" else "-(current - previous)",
        } for driver in report.drivers
    ]
    decomposition = report.decomposition
    if decomposition.get("status") == "OK":
        for key, label in (("volume", "Volume effect"), ("price", "Price effect"), ("mix", "Mix effect"), ("residual", "Residual")):
            movement = decomposition.get("sku_movement") or {}
            evidence.append({
                "id": f"ev-{key}", "metric": key, "label": label,
                "current": decomposition["current"], "previous": decomposition["previous"],
                "contribution": decomposition["contributions"][key],
                "sales_change": decomposition.get("sales_change"),
                "new_sales": movement.get("new_sales"),
                "discontinued_sales": movement.get("discontinued_sales"),
                "period": report.period.model_dump(mode="json"),
                "previous_period": report.previous_period.model_dump(mode="json"),
                "store_id": report.store_id, "currency": "USD", "source": "orders.units + orders.sales",
                "formula": decomposition["formula"], "unit": decomposition["unit"],
            })
    return DriverReport(
        anomaly=report.anomaly, conclusion=conclusion, primary_driver=primary,
        drivers=report.drivers, evidence=evidence,
        bridge_total=sum(driver.contribution for driver in report.drivers),
    )


def verify_evidence(report: MetricsReport, findings: DriverReport):
    if not report.data_quality.complete:
        raise DomainError("insufficient_data", "经营数据不完整，未生成建议", 409, report.data_quality.model_dump())
    expected = analyze_drivers(report)
    if not report.bridge_verified or findings.model_dump() != expected.model_dump():
        raise DomainError("evidence_mismatch", "证据与确定性计算不一致", 422)
    if calculate_totals(report.current) != report.current or calculate_totals(report.previous) != report.previous:
        raise DomainError("evidence_mismatch", "利润口径校验失败", 422)
