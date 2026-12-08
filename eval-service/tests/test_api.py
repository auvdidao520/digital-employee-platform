"""HTTP API and fault regression.

Mocks/fakes appear ONLY here, and only to exercise interface and failure
behaviour (timeout, unknown metric, judge-not-configured). They never stand
in for a real framework evaluation — real calls live in
test_metrics_deterministic.py and test_judge_real.py.
"""

import time

from app import evaluator


def test_health(client):
    body = client.get("/health").json()
    assert body["code"] == 0
    data = body["data"]
    assert data["service"] == "dep-eval-service"
    assert data["deepeval_version"] == evaluator.DEEPEVAL_VERSION
    assert "tool_correctness" in data["known_metrics"]


def test_evaluate_deterministic_end_to_end(client, good_case, bad_case):
    for case, want in ((good_case, 1.0), (bad_case, 0.0)):
        payload = dict(case["request"])
        payload["metrics"] = ["tool_correctness", "exact_match", "pattern_match"]
        body = client.post("/evaluate", json=payload).json()
        assert body["code"] == 0
        data = body["data"]
        assert data["status"] == "completed"
        by_key = {r["metric_key"]: r for r in data["results"]}
        assert by_key["tool_correctness"]["score"] == want
        assert by_key["exact_match"]["score"] == want
        assert all(
            r["score"] == want
            for k, r in by_key.items()
            if k.startswith("pattern_match")
        )
        # Every result carries the framework provenance the caller audits.
        assert all(r["deepeval_version"] == evaluator.DEEPEVAL_VERSION for r in data["results"])
        assert all(r["kind"] == "deterministic" for r in data["results"])


def test_invalid_request_returns_structured_error(client):
    resp = client.post("/evaluate", json={"actual_output": "missing input"})
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == 422
    assert body["data"] is None
    assert "invalid request" in body["msg"]


def test_unknown_metric_is_structured_failure_not_crash(client, good_case):
    payload = dict(good_case["request"])
    payload["metrics"] = ["no_such_metric"]
    body = client.post("/evaluate", json=payload).json()
    assert body["code"] == 0
    result = body["data"]["results"][0]
    assert result["status"] == "failed"
    assert "unknown metric" in result["error"]


def test_judge_metrics_blocked_without_credentials(client, monkeypatch, good_case):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    payload = dict(good_case["request"])
    payload["metrics"] = ["g_eval", "task_completion"]
    body = client.post("/evaluate", json=payload).json()
    data = body["data"]
    assert data["judge_configured"] is False
    assert data["status"] == "failed"  # nothing completed, nothing fabricated
    for result in data["results"]:
        assert result["kind"] == "llm_judge"
        assert result["status"] == "blocked"
        assert result["score"] is None
        assert "BLOCKED" in result["error"]


def test_metric_timeout_is_structured(client, monkeypatch, good_case):
    def slow_runner(req):
        time.sleep(3)
        raise AssertionError("should have been cut off by the timeout")

    monkeypatch.setitem(evaluator.RUNNERS, "tool_correctness", slow_runner)
    payload = dict(good_case["request"])
    payload["metrics"] = ["tool_correctness"]
    payload["timeout_seconds"] = 0.2
    body = client.post("/evaluate", json=payload).json()
    result = body["data"]["results"][0]
    assert result["status"] == "timeout"
    assert result["score"] is None
