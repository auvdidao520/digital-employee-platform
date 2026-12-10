"""DEP DeepEval evaluation service — phase 1 (Issue #74).

Standalone HTTP wrapper around DeepEval. Stateless: it persists nothing,
touches no platform data, and a failed or blocked evaluation can therefore
never pollute caller (SSM) task or performance state.

Timeout semantics (CR on PR #79 — read before relying on them):
the per-metric timeout is a SOFT (wait) timeout, not a hard timeout.
``asyncio.wait_for`` around ``asyncio.to_thread`` stops the HTTP handler
from *waiting*; it cannot cancel the worker thread or an in-flight model
request, which may keep running (and billing) in the background until it
finishes on its own. Background work is therefore bounded at the source
instead of pretending the wait timeout cancels it:

- a semaphore held until the underlying future finishes caps metric executions
  (``EVAL_MAX_CONCURRENT_METRICS``);
- a request budget caps in-flight ``/evaluate`` requests and the request
  rate (``EVAL_MAX_INFLIGHT_REQUESTS`` / ``EVAL_MAX_REQUESTS_PER_MINUTE``),
  so repeated client timeouts cannot accumulate unbounded background work;
- the judge client's own per-attempt request timeout is configured in
  ``app.evaluator`` (``DEEPEVAL_PER_ATTEMPT_TIMEOUT_SECONDS``), which is
  what actually cuts off a slow model request.

Run:
    uvicorn app.main:app --host 127.0.0.1 --port 8091
"""

import asyncio
import os
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import evaluator
from .models import EvaluateData, EvaluateRequest, MetricResult

SERVICE_NAME = "dep-eval-service"
DEFAULT_TIMEOUT_SECONDS = float(os.environ.get("EVAL_DEFAULT_TIMEOUT_SECONDS", "120"))
MAX_CONCURRENT_METRICS = int(os.environ.get("EVAL_MAX_CONCURRENT_METRICS", "4"))
MAX_INFLIGHT_REQUESTS = int(os.environ.get("EVAL_MAX_INFLIGHT_REQUESTS", "8"))
MAX_REQUESTS_PER_MINUTE = int(os.environ.get("EVAL_MAX_REQUESTS_PER_MINUTE", "60"))

app = FastAPI(title="DEP DeepEval Evaluation Service", version="0.1.0")


def envelope(code: int, msg: str, data):
    return {"code": code, "msg": msg, "data": data}


class RequestBudget:
    """In-flight + sliding-window rate budget for /evaluate.

    Thread-safe and loop-agnostic. When the budget is exhausted the request
    is refused with a structured 429 *before* any framework/model work is
    started, so refused requests never add background work.
    """

    def __init__(self, max_inflight: int, max_per_minute: int):
        self.max_inflight = max_inflight
        self.max_per_minute = max_per_minute
        self._lock = threading.Lock()
        self._inflight = 0
        self._window: deque = deque()  # monotonic timestamps, last 60s

    def try_acquire(self) -> bool:
        now = time.monotonic()
        with self._lock:
            while self._window and now - self._window[0] > 60.0:
                self._window.popleft()
            if self._inflight >= self.max_inflight:
                return False
            if len(self._window) >= self.max_per_minute:
                return False
            self._inflight += 1
            self._window.append(now)
            return True

    def release(self) -> None:
        with self._lock:
            self._inflight = max(0, self._inflight - 1)


request_budget = RequestBudget(MAX_INFLIGHT_REQUESTS, MAX_REQUESTS_PER_MINUTE)

# A permit belongs to the underlying execution, not the HTTP waiter.
# Non-blocking admission prevents an unbounded executor queue.
_metric_slots = threading.BoundedSemaphore(MAX_CONCURRENT_METRICS)
_metric_executor = ThreadPoolExecutor(max_workers=MAX_CONCURRENT_METRICS,
                                      thread_name_prefix="dep-eval")


def _submit_metric(runner, req):
    slots = _metric_slots
    if not slots.acquire(blocking=False):
        return None
    try:
        future = _metric_executor.submit(runner, req)
    except BaseException:
        slots.release()
        raise
    future.add_done_callback(lambda _: slots.release())
    return future


def _consume_future_exception(future):
    if not future.cancelled():
        future.exception()


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    # Structured error, consistent with the platform API contract shape.
    return JSONResponse(
        status_code=422,
        content=envelope(422, f"invalid request: {exc.errors()}", None),
    )


@app.get("/health")
async def health():
    return envelope(
        0,
        "ok",
        {
            "service": SERVICE_NAME,
            "deepeval_version": evaluator.DEEPEVAL_VERSION,
            "judge_configured": evaluator.judge_configured(),
            "judge_model": evaluator.judge_model_name() if evaluator.judge_configured() else None,
            "known_metrics": evaluator.KNOWN_METRICS,
            "limits": {
                # The per-metric timeout stops waiting only; it does NOT
                # cancel the underlying call. See module docstring.
                "timeout_semantics": "soft_wait_timeout",
                "max_concurrent_metrics": MAX_CONCURRENT_METRICS,
                "max_inflight_requests": MAX_INFLIGHT_REQUESTS,
                "max_requests_per_minute": MAX_REQUESTS_PER_MINUTE,
                "judge_client": evaluator.judge_client_timeouts(),
            },
        },
    )


async def _run_one(key: str, req: EvaluateRequest, timeout: float):
    """Run one metric runner in a worker thread under a SOFT (wait) timeout.

    When the wait times out, the handler stops waiting and reports
    ``timeout``, but the thread — and any model request it is making — is
    NOT cancelled and may complete in the background. The concurrency
    semaphore plus the judge client's per-attempt request timeout (see
    app.evaluator) are what bound that background work.
    """
    runner = evaluator.RUNNERS.get(key)
    if runner is None:
        result = MetricResult(
            metric_key=key,
            metric="",
            deepeval_version=evaluator.DEEPEVAL_VERSION,
            kind="unknown",
            status="failed",
            error=f"unknown metric key '{key}'; known: {evaluator.KNOWN_METRICS}",
            duration_ms=0,
        )
        return [result]
    try:
        submitted = _submit_metric(runner, req)
        if submitted is None:
            return [MetricResult(
                metric_key=key, metric="", deepeval_version=evaluator.DEEPEVAL_VERSION,
                kind="unknown", status="failed",
                error="metric capacity exhausted; retry after active evaluations finish",
                duration_ms=0,
            )]
        wrapped = asyncio.wrap_future(submitted)
        wrapped.add_done_callback(_consume_future_exception)
        produced = await asyncio.wait_for(asyncio.shield(wrapped), timeout=timeout)
    except asyncio.TimeoutError:
        return [
            MetricResult(
                metric_key=key,
                metric="",
                deepeval_version=evaluator.DEEPEVAL_VERSION,
                kind="unknown",
                status="timeout",
                error=(
                    f"metric '{key}' exceeded the per-metric soft (wait) timeout of "
                    f"{timeout}s; waiting stopped, but the underlying framework/model "
                    "call is not cancelled and may still finish in the background"
                ),
                duration_ms=int(timeout * 1000),
            )
        ]
    except Exception:
        return [MetricResult(
            metric_key=key, metric="", deepeval_version=evaluator.DEEPEVAL_VERSION,
            kind="unknown", status="failed", error="metric execution failed",
        )]
    return produced if isinstance(produced, list) else [produced]


@app.post("/evaluate")
async def evaluate(req: EvaluateRequest):
    if not request_budget.try_acquire():
        return JSONResponse(
            status_code=429,
            content=envelope(
                429,
                "request budget exceeded: too many in-flight or recent /evaluate "
                f"requests (max {MAX_INFLIGHT_REQUESTS} in flight, "
                f"{MAX_REQUESTS_PER_MINUTE}/min); retry later",
                None,
            ),
        )
    try:
        started = time.monotonic()
        timeout = req.timeout_seconds or DEFAULT_TIMEOUT_SECONDS
        results = []
        for key in req.metrics:
            results.extend(await _run_one(key, req, timeout))

        completed = sum(1 for r in results if r.status == "completed")
        if results and completed == len(results):
            status = "completed"
        elif completed == 0:
            status = "failed"
        else:
            status = "partial"

        data = EvaluateData(
            task_ref=req.task_ref,
            status=status,
            judge_model=evaluator.judge_model_name() if evaluator.judge_configured() else None,
            judge_configured=evaluator.judge_configured(),
            duration_ms=int((time.monotonic() - started) * 1000),
            results=results,
        )
        return envelope(0, "ok", data.model_dump())
    finally:
        request_budget.release()
