"""Input-constraint and request-budget regression (CR on PR #79).

Covers: bounded metrics/text/pattern/timeout inputs with structured 422s,
rejection of untrusted regex (nested quantifiers, backreferences,
lookarounds, overlong), the /evaluate request budget (structured 429), the
soft-timeout wording (waiting stops; the underlying call is NOT cancelled),
and the limits block exposed on /health.
"""

import time
import asyncio
import threading

from app import evaluator
from app import main as main_module


def _payload(good_case, **overrides):
    payload = dict(good_case["request"])
    payload["metrics"] = ["exact_match"]
    payload.update(overrides)
    return payload


def _assert_422(resp):
    assert resp.status_code == 422
    body = resp.json()
    assert body["code"] == 422
    assert body["data"] is None


# --- size / count bounds -----------------------------------------------------


def test_too_many_metrics_rejected(client, good_case):
    _assert_422(client.post("/evaluate", json=_payload(good_case, metrics=["exact_match"] * 11)))


def test_oversized_text_rejected(client, good_case):
    _assert_422(client.post("/evaluate", json=_payload(good_case, input="x" * 20_001)))
    _assert_422(client.post("/evaluate", json=_payload(good_case, actual_output="x" * 20_001)))


def test_too_many_patterns_rejected(client, good_case):
    _assert_422(
        client.post(
            "/evaluate",
            json=_payload(good_case, metrics=["pattern_match"], expected_patterns=["a"] * 11),
        )
    )


def test_oversized_tool_output_rejected(client, good_case):
    tools = [{"name": "run_tests", "output": "x" * 4_001}]
    _assert_422(client.post("/evaluate", json=_payload(good_case, tools_called=tools)))


# --- timeout_seconds must be a finite, bounded number ------------------------


def test_timeout_bounds_rejected(client, good_case):
    for bad in (0, -5, 600.1):
        _assert_422(client.post("/evaluate", json=_payload(good_case, timeout_seconds=bad)))


def test_timeout_non_finite_rejected(client):
    for raw in (b'{"input": "x", "actual_output": "y", "timeout_seconds": Infinity}',
                b'{"input": "x", "actual_output": "y", "timeout_seconds": NaN}'):
        resp = client.post(
            "/evaluate", content=raw, headers={"Content-Type": "application/json"}
        )
        _assert_422(resp)


# --- untrusted regex is refused, never executed -------------------------------


def test_dangerous_regex_rejected(client, good_case):
    dangerous = [
        "(a|aa)+$",          # ambiguous repeated alternation
        "(a+)+$",            # nested quantifier — catastrophic backtracking
        "(.*)*b",            # nested quantifier
        r"(\w+\s?)*$",       # nested quantifiers
        r"(abc)\1",          # backreference
        "(?=abc)abc",        # lookahead construct
        "a" * 201,           # overlong
    ]
    for pattern in dangerous:
        resp = client.post(
            "/evaluate",
            json=_payload(good_case, metrics=["pattern_match"], expected_patterns=[pattern]),
        )
        _assert_422(resp)


def test_safe_regex_still_accepted(client, good_case):
    payload = _payload(
        good_case,
        metrics=["pattern_match"],
        expected_patterns=[".*全部通过.*", ".*(单元测试|回归测试)覆盖.*"],
    )
    body = client.post("/evaluate", json=payload).json()
    assert body["code"] == 0
    assert body["data"]["status"] == "completed"
    assert all(r["score"] == 1.0 for r in body["data"]["results"])


# --- request budget ------------------------------------------------------------


def test_request_budget_returns_structured_429(client, monkeypatch, good_case):
    monkeypatch.setattr(
        main_module, "request_budget", main_module.RequestBudget(10, 1)
    )
    first = client.post("/evaluate", json=_payload(good_case))
    assert first.status_code == 200
    second = client.post("/evaluate", json=_payload(good_case))
    assert second.status_code == 429
    body = second.json()
    assert body["code"] == 429
    assert body["data"] is None
    assert "budget" in body["msg"]


# --- timeout semantics ----------------------------------------------------------


def test_timeout_wording_states_soft_semantics(client, monkeypatch, good_case):
    def slow_runner(req):
        time.sleep(3)

    monkeypatch.setitem(evaluator.RUNNERS, "tool_correctness", slow_runner)
    payload = _payload(good_case, metrics=["tool_correctness"], timeout_seconds=0.2)
    body = client.post("/evaluate", json=payload).json()
    result = body["data"]["results"][0]
    assert result["status"] == "timeout"
    # The error must not claim a hard cancellation that never happened.
    assert "soft (wait) timeout" in result["error"]
    assert "not cancelled" in result["error"]


def test_health_exposes_limits(client):
    data = client.get("/health").json()["data"]
    limits = data["limits"]
    assert limits["timeout_semantics"] == "soft_wait_timeout"
    assert limits["max_concurrent_metrics"] >= 1
    assert limits["max_inflight_requests"] >= 1
    assert limits["max_requests_per_minute"] >= 1
    # The judge client's own per-attempt request timeout is configured —
    # that, not the wait timeout, is what cuts off a slow model request.
    assert limits["judge_client"]["per_attempt_timeout_seconds"] > 0
    assert limits["judge_client"]["max_attempts"] >= 1


def test_soft_timeout_keeps_actual_execution_permit(monkeypatch, good_case):
    from app.models import EvaluateRequest
    entered = threading.Event()
    release = threading.Event()
    finished = threading.Event()
    slots = threading.BoundedSemaphore(1)
    monkeypatch.setattr(main_module, "_metric_slots", slots)

    def slow(req):
        entered.set()
        try:
            release.wait(5)
            return []
        finally:
            finished.set()

    monkeypatch.setitem(evaluator.RUNNERS, "exact_match", slow)
    req = EvaluateRequest(**_payload(good_case))

    async def exercise():
        first = await main_module._run_one("exact_match", req, 0.1)
        assert entered.is_set()
        assert first[0].status == "timeout"
        for _ in range(5):
            result = await main_module._run_one("exact_match", req, 0.1)
            assert "capacity exhausted" in result[0].error
        assert not finished.is_set()
        release.set()
        for _ in range(100):
            if slots.acquire(blocking=False):
                slots.release()
                return
            await asyncio.sleep(0.01)
        raise AssertionError("execution permit was not released after worker finished")

    try:
        asyncio.run(exercise())
    finally:
        release.set()
