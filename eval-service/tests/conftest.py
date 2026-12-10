import json
import os
import sys
from pathlib import Path

# Make the service package importable and keep DeepEval telemetry off in tests.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("DEEPEVAL_TELEMETRY_OPT_OUT", "YES")

import pytest

FIXTURES_PATH = Path(__file__).resolve().parent.parent / "fixtures" / "cases.json"


@pytest.fixture(scope="session")
def fixture_cases():
    return json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def good_case(fixture_cases):
    return next(c for c in fixture_cases if c["id"] == "coding-fix-good")


@pytest.fixture(scope="session")
def bad_case(fixture_cases):
    return next(c for c in fixture_cases if c["id"] == "coding-fix-bad")


@pytest.fixture()
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    return TestClient(app)
