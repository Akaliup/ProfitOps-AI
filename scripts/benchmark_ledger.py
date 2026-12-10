"""Compare the working tree with a Git revision on an isolated SQLite ledger."""
import argparse
import json
import sqlite3
import statistics
import subprocess
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path
from time import perf_counter
from types import ModuleType

from sqlalchemy import insert, select

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from app import inventory, metrics, source_imports
from app.db import Base, build_engine, make_session_factory
from app.models import DailyOperation, ImportBatch, Order, Product, SourceRecord, Store, Tenant
from app.schemas import MetricsInput, Period
from app.seed import seed_demo
from app.security import Actor


def load_baseline(revision, module):
    path = f"backend/app/{module}.py"
    source = subprocess.check_output(["git", "show", f"{revision}:{path}"], cwd=ROOT)
    baseline = ModuleType(f"app._baseline_{module}")
    exec(compile(source, f"{revision}:{path}", "exec"), baseline.__dict__)
    return baseline


def populate(factory, sku_count, order_count, end):
    snapshot = dict(
        on_hand=20, reserved=1, inbound_quantity=0, lead_time_days=7,
        safety_stock_days=3, moq=1, case_pack=1,
    )
    with factory.begin() as session:
        session.add(Tenant(id="benchmark", name="Benchmark"))
        session.add(Store(id="benchmark", tenant_id="benchmark", name="Benchmark", marketplace="Demo"))
        session.add(ImportBatch(
            id="benchmark", tenant_id="benchmark", kind="inventory", filename="generated",
            content_sha256="0" * 64, created_by="benchmark", request_id="benchmark",
        ))
        session.flush()
        session.execute(insert(Product), [
            dict(id=f"bench-{i}", tenant_id="benchmark", sku=f"SKU-{i:05}", name=f"Product {i}")
            for i in range(sku_count)
        ])
        session.execute(insert(SourceRecord), [
            dict(
                id=f"snapshot-{i}", tenant_id="benchmark", kind="inventory", natural_key=f"key-{i}",
                batch_id="benchmark", store_id="benchmark", product_id=f"bench-{i}",
                date=end, payload=snapshot, row_number=i + 2,
            )
            for i in range(sku_count)
        ])
        session.execute(insert(Order), [
            dict(
                id=f"bench-order-{i}", tenant_id="benchmark", store_id="benchmark",
                product_id=f"bench-{i % sku_count}", date=end - timedelta(days=(i // sku_count) % 28),
                quantity=i % 3 + 1, sales=500, cogs=200, fulfillment=10, platform_fees=30, other_costs=0,
            )
            for i in range(order_count)
        ])


def compare(factory, before, after, args, label):
    def timed(call):
        with factory() as session:
            start = perf_counter()
            value = call(session, *args)
            return perf_counter() - start, value

    old_times, new_times = [], []
    for _ in range(REPEATS):
        old_time, expected = timed(before)
        new_time, actual = timed(after)
        if expected != actual:
            raise AssertionError(f"Different results for {label}")
        old_times.append(old_time)
        new_times.append(new_time)
    old, new = statistics.median(old_times), statistics.median(new_times)
    return dict(before_ms=round(old * 1000, 2), after_ms=round(new * 1000, 2), speedup=round(old / new, 2))


def benchmark_ads(factory, baseline, count):
    day = date(2020, 1, 12)
    text = source_imports.COLUMNS["ads"] + "\n" + "\n".join(
        f"us-store,{day},TRAVEL-BAG-01,campaign-{i},Test,1.23,2.34,1,10,100,true"
        for i in range(count)
    )
    actor = Actor("benchmark", "approver")

    def ingest_and_read(ingest):
        def call(session):
            batch = ingest(session, "ads", text, "benchmark.csv", actor, "benchmark")
            operation = session.execute(select(DailyOperation).where(
                DailyOperation.tenant_id == actor.tenant_id, DailyOperation.date == day,
            )).scalar_one()
            return batch.model_dump(exclude={"id", "created_at"}), operation.ad_spend, operation.complete
        return call

    before = load_baseline(baseline, "source_imports").ingest
    return compare(factory, ingest_and_read(before), ingest_and_read(source_imports.ingest), (), "ads import")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, help="Trusted local Git revision to execute")
    parser.add_argument("--skus", type=int, default=2500)
    parser.add_argument("--orders", type=int, default=40000)
    parser.add_argument("--ads", type=int, help="Benchmark only this many campaigns for one day and SKU")
    options = parser.parse_args()
    if min(options.skus, options.orders) < 1:
        parser.error("SKU and order counts must be positive")
    if options.ads is not None and not 1 <= options.ads <= source_imports.MAX_ROWS:
        parser.error("campaign count must fit in one CSV batch")
    end = date(2026, 10, 30)
    scope = MetricsInput(period=Period(start_date=end - timedelta(days=29), end_date=end))
    with tempfile.TemporaryDirectory() as folder:
        engine = build_engine(f"sqlite:///{Path(folder) / 'benchmark.db'}")
        try:
            Base.metadata.create_all(engine)
            factory = make_session_factory(engine)
            seed_demo(factory)
            if options.ads is not None:
                print(json.dumps({"campaigns": options.ads, "ads_import": benchmark_ads(
                    factory, options.baseline, options.ads,
                )}, indent=2))
                return
            old_inventory = load_baseline(options.baseline, "inventory")
            old_metrics = load_baseline(options.baseline, "metrics")
            populate(factory, options.skus, options.orders, end)
            print(json.dumps({
                "python": sys.version.split()[0],
                "sqlite": sqlite3.sqlite_version,
                "samples": REPEATS,
                "skus": options.skus,
                "orders": options.orders,
                "demo_metrics": compare(factory, old_metrics.fetch_metrics, metrics.fetch_metrics, (scope,), "demo metrics"),
                "expanded_metrics": compare(
                    factory, old_metrics.fetch_metrics, metrics.fetch_metrics, (scope, "benchmark"), "expanded metrics",
                ),
                "inventory": compare(
                    factory, old_inventory.inventory_report, inventory.inventory_report, ("benchmark", end), "inventory",
                ),
                "fingerprint": compare(
                    factory, old_metrics.ledger_fingerprint, metrics.ledger_fingerprint, (scope,), "fingerprint",
                ),
            }, indent=2))
        finally:
            engine.dispose()


REPEATS = 3

if __name__ == "__main__":
    main()
