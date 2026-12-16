"""Build an offline, single-file work sample from an isolated synthetic ledger."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))


def cases():
    from app.config import Settings
    from app.main import create_app

    settings = Settings(_env_file=None, database_url="sqlite:///synthetic.db", demo_mode=True,
                        auto_seed=True, analysis_worker_enabled=False, llm_provider="disabled",
                        llm_api_key="", knowledge_embedding_provider="hashing", knowledge_embedding_model="hashing-v1",
                        knowledge_min_score=0.15)
    results = {}
    with TestClient(create_app(settings, inline_jobs=True)) as client:
        headers = {"Authorization": f"Bearer {settings.analyst_token}"}
        for store in ("", "us-store", "eu-store"):
            payload = {"start_date": "2026-10-01", "end_date": "2026-10-30", "store_id": store or None}
            response = client.post("/api/analyses", json=payload, headers=headers)
            response.raise_for_status()
            job = client.get("/api/analyses/" + response.json()["id"], headers=headers).raise_for_status().json()
            if job["status"] != "waiting_approval":
                raise RuntimeError("Expected a pending synthetic budget investigation")
            result = job["result"]
            action = client.get("/api/recommendations/" + job["recommendation_id"], headers=headers).raise_for_status().json()["action"]
            if action["type"] != "adjust_ad_budget" or not action["simulation"] or not result["metrics"]["bridge_verified"]:
                raise RuntimeError("Unexpected scenario")
            hits = (result.get("knowledge") or {}).get("hits", [])
            plans = {}
            for budget in (75000, 200000, 500000):
                request = {"store_id": store or None, "budget_cents": budget}
                plans[budget] = client.post("/api/demo/supply/preview", headers=headers, json=request).raise_for_status().json()
            results[store] = {
                "plans": plans,
                "metrics": result["metrics"], "sku": action["sku"],
                "steps": [{key: step[key] for key in ("name", "label", "status")} for step in job["steps"]],
                "sources": [{key: hit[key] for key in ("title", "heading", "content")} for hit in hits[:3]],
                "engine": result["llm"]["status"], "id": "sample-" + (store or "all"),
            }
    return results


def main():
    os.environ.update(LLM_PROVIDER="disabled", KNOWLEDGE_EMBEDDING_PROVIDER="hashing",
                      PROFITOPS_DATABASE_URL="sqlite:///synthetic.db")
    with TemporaryDirectory() as temp:
        os.chdir(temp)
        try:
            samples = cases()
        finally:
            os.chdir(ROOT)
        data_file = Path(temp) / "cases.json"
        data_file.write_text(json.dumps(samples, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        subprocess.run(["node", "package-showcase.mjs", str(data_file), temp], cwd=ROOT / "frontend", check=True)
        page = (Path(temp) / "index.html").read_bytes()
        if any(marker in page for marker in (b"demo-analyst", b"demo-approver", b"Bearer ", b"/api/", b"localhost", b"127.0.0.1")):
            raise RuntimeError("Unexpected live dependency in showcase")
    output = ROOT / "data" / "showcase"
    output.mkdir(exist_ok=True, parents=True)
    (output / "index.html").write_bytes(page)
    with ZipFile(output / "ProfitOps-AI.zip", "w", ZIP_DEFLATED) as bundle:
        bundle.writestr("index.html", page)
    print(f"Offline page and upload ZIP: {output}")


if __name__ == "__main__":
    main()
