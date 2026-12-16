import importlib.util
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RUNTIME_DATABASE = ROOT / "data" / "profitops.db"


def _load_dev():
    spec = importlib.util.spec_from_file_location("profitops_dev", ROOT / "scripts" / "dev.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _stamp(path: Path):
    if not path.exists():
        return None
    stat = path.stat()
    return (stat.st_size, stat.st_mtime_ns)


def test_demo_db_flag_points_at_isolated_copy(monkeypatch):
    before = _stamp(RUNTIME_DATABASE)
    dev = _load_dev()
    url = dev.demo_database_url()
    assert url.endswith("/data/demo-copy.db")
    assert not url.endswith("/data/profitops.db")
    monkeypatch.setenv("PROFITOPS_DATABASE_URL", "sqlite:////tmp/profitops-custom.db")
    unchanged = dev.service_environment(False)
    isolated = dev.service_environment(True)
    assert unchanged["PROFITOPS_DATABASE_URL"] == "sqlite:////tmp/profitops-custom.db"
    assert isolated["PROFITOPS_DATABASE_URL"] == url
    assert os.environ["PROFITOPS_DATABASE_URL"] == "sqlite:////tmp/profitops-custom.db"
    assert _stamp(RUNTIME_DATABASE) == before
    assert "--demo-db" in __import__("subprocess").run(
        [__import__("sys").executable, str(ROOT / "scripts" / "dev.py"), "--help"],
        check=True, capture_output=True, text=True,
    ).stdout


def test_interview_uses_fresh_local_ledger_and_offline_providers(monkeypatch):
    dev = _load_dev()
    monkeypatch.setenv("LLM_PROVIDER", "deepseek")
    monkeypatch.setenv("KNOWLEDGE_EMBEDDING_PROVIDER", "openai")
    monkeypatch.setenv("PROFITOPS_DATABASE_URL", "sqlite:///data/profitops.db")
    first = dev.service_environment(False, interview=True)
    second = dev.service_environment(False, interview=True)
    assert first["PROFITOPS_DATABASE_URL"].startswith("sqlite:///" + (ROOT / "data/interviews").as_posix() + "/")
    assert first["PROFITOPS_DATABASE_URL"] != second["PROFITOPS_DATABASE_URL"]
    assert first["LLM_PROVIDER"] == "disabled"
    assert first["KNOWLEDGE_EMBEDDING_PROVIDER"] == "hashing"
    assert os.environ["PROFITOPS_DATABASE_URL"] == "sqlite:///data/profitops.db"
