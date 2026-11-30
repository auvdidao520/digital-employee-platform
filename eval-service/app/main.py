"""DEP DeepEval evaluation service — phase 1 (Issue #74).

Standalone HTTP wrapper around DeepEval. Stateless: it persists nothing,
touches no platform data, and a failed or blocked evaluation can therefore
never pollute caller (SSM) task or performance state.

Run:
    uvicorn app.main:app --host 127.0.0.1 --port 8091
"""

import asyncio
import os
import time

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import evaluator
from .models import EvaluateData, EvaluateRequest, MetricResult

SERVICE_NAME = "dep-eval-service"
DEFAULT_TIMEOUT_SECONDS = float(os.environ.get("EVAL_DEFAULT_TIMEOUT_SECONDS", "120"))

app = FastAPI(title="DEP DeepEval Evaluation Service", version="0.1.0")


def envelope(code: int, msg: str, data):
    return {"code": code, "msg": msg, "data": data}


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
        },
    )


async def _run_one(key: str, req: EvaluateRequest, timeout: float):
    """Run one metric runner in a worker thread with a hard timeout."""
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
        produced = await asyncio.wait_for(asyncio.to_thread(runner, req), timeout=timeout)
    except asyncio.TimeoutError:
        return [
            MetricResult(
                metric_key=key,
                metric="",
                deepeval_version=evaluator.DEEPEVAL_VERSION,
                kind="unknown",
                status="timeout",
                error=f"metric '{key}' exceeded the per-metric timeout of {timeout}s",
                duration_ms=int(timeout * 1000),
            )
        ]
    return produced if isinstance(produced, list) else [produced]


@app.post("/evaluate")
async def evaluate(req: EvaluateRequest):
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
