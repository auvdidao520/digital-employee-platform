"""Metric construction and execution.

Every score returned by this module comes from a real DeepEval framework call
(``metric.measure(test_case)``). There is deliberately no hand-written scoring
anywhere in this service: a metric that cannot run returns a structured
status (``blocked`` / ``failed`` / ``skipped``) instead of a fabricated number.

Metric catalogue for the pinned DeepEval version (see README for the official
API notes and applicability conditions):

- ``tool_correctness`` — ``ToolCorrectnessMetric`` without ``available_tools``.
  Deterministic: the framework compares ``tools_called`` against
  ``expected_tools`` by name (plus input parameters/output when requested via
  ``evaluation_params``; phase 1 uses name matching). The LLM-backed
  tool-selection optimality check only runs when ``available_tools`` is
  provided, which phase 1 does not do, so no judge model is ever invoked;
  a guard model (see guard_model.py) fails loudly if that ever changes.
- ``exact_match`` — ``ExactMatchMetric``. Deterministic; requires
  ``expected_output``.
- ``pattern_match`` — one ``PatternMatchMetric`` per entry of
  ``expected_patterns``. Deterministic.
- ``g_eval`` — ``GEval`` with the caller's acceptance criteria. LLM-as-a-Judge;
  requires judge credentials (``OPENAI_API_KEY``).
- ``task_completion`` — ``TaskCompletionMetric``. LLM-as-a-Judge; requires
  judge credentials. Note the official primary usage is tracing-based
  (``@observe``); phase 1 exercises the end-to-end ``LLMTestCase`` path and
  reports whatever the framework does, verbatim, in the result.
"""

import os
import time
from importlib.metadata import version as pkg_version
from typing import Callable, List

from .guard_model import DeterministicGuardModel
from .models import EvaluateRequest, MetricResult

DEEPEVAL_VERSION = pkg_version("deepeval")

DEFAULT_THRESHOLD = 0.5

# --- Judge client request timeouts (CR on PR #79) ----------------------------
# The per-metric timeout in app.main is a SOFT (wait) timeout: it stops the
# caller from waiting, it does not cancel the underlying framework/model
# request. To bound that background work at the source, the judge client's
# own per-attempt request timeout is configured here through DeepEval's
# settings (the OpenAI model wrapper applies
# DEEPEVAL_PER_ATTEMPT_TIMEOUT_SECONDS as the per-request ``timeout`` kwarg,
# verified in the installed 4.3.6 source). Operator-provided DEEPEVAL_*
# values win; the service only fills in defaults.
JUDGE_ATTEMPT_TIMEOUT_SECONDS = float(
    os.environ.get("EVAL_JUDGE_ATTEMPT_TIMEOUT_SECONDS", "60")
)
JUDGE_MAX_ATTEMPTS = int(os.environ.get("EVAL_JUDGE_MAX_ATTEMPTS", "2"))


def _configure_judge_client_timeouts() -> None:
    os.environ.setdefault(
        "DEEPEVAL_PER_ATTEMPT_TIMEOUT_SECONDS", str(JUDGE_ATTEMPT_TIMEOUT_SECONDS)
    )
    os.environ.setdefault("DEEPEVAL_RETRY_MAX_ATTEMPTS", str(JUDGE_MAX_ATTEMPTS))


_configure_judge_client_timeouts()


def judge_client_timeouts() -> dict:
    """Effective judge-client request bounds, for /health auditability."""
    return {
        "per_attempt_timeout_seconds": float(
            os.environ.get(
                "DEEPEVAL_PER_ATTEMPT_TIMEOUT_SECONDS", JUDGE_ATTEMPT_TIMEOUT_SECONDS
            )
        ),
        "max_attempts": int(
            os.environ.get("DEEPEVAL_RETRY_MAX_ATTEMPTS", JUDGE_MAX_ATTEMPTS)
        ),
    }


def judge_configured() -> bool:
    return bool(os.environ.get("OPENAI_API_KEY"))


def judge_model_name() -> str:
    # Default follows the DeepEval 4.3.6 docs for TaskCompletionMetric
    # ("Defaulted to gpt-5.4"); override with EVAL_JUDGE_MODEL.
    return os.environ.get("EVAL_JUDGE_MODEL", "gpt-5.4")


def _base(metric_key: str, metric: str, kind: str) -> MetricResult:
    return MetricResult(
        metric_key=metric_key,
        metric=metric,
        deepeval_version=DEEPEVAL_VERSION,
        kind=kind,
        status="failed",
    )


def _run(metric_key: str, metric_name: str, kind: str, fn: Callable[[], object]) -> MetricResult:
    """Execute one framework measure() call and shape its outcome."""
    result = _base(metric_key, metric_name, kind)
    started = time.monotonic()
    try:
        metric = fn()
        result.score = None if metric.score is None else float(metric.score)
        result.threshold = None if metric.threshold is None else float(metric.threshold)
        result.success = metric.is_successful() if result.score is not None else None
        result.reason = getattr(metric, "reason", None)
        result.status = "completed"
    except Exception as exc:  # framework/judge errors surface as data, never as fake scores
        result.status = "failed"
        result.error = f"{type(exc).__name__}: {exc}"
    finally:
        result.duration_ms = int((time.monotonic() - started) * 1000)
    return result


def _skipped(metric_key: str, metric_name: str, kind: str, why: str) -> MetricResult:
    result = _base(metric_key, metric_name, kind)
    result.status = "skipped"
    result.error = why
    result.duration_ms = 0
    return result


def _blocked(metric_key: str, metric_name: str) -> MetricResult:
    result = _base(metric_key, metric_name, "llm_judge")
    result.status = "blocked"
    result.error = (
        "BLOCKED: judge model credentials not configured "
        "(OPENAI_API_KEY is not set). Set it and retry; no score was produced."
    )
    result.duration_ms = 0
    return result


def _test_case(req: EvaluateRequest):
    from deepeval.test_case import LLMTestCase, ToolCall

    def to_tool_call(t) -> ToolCall:
        return ToolCall(
            name=t.name,
            input_parameters=t.input_parameters or {},
            output=t.output,
        )

    return LLMTestCase(
        input=req.input,
        actual_output=req.actual_output,
        expected_output=req.expected_output,
        tools_called=[to_tool_call(t) for t in req.tools_called],
        expected_tools=[to_tool_call(t) for t in req.expected_tools],
    )


def run_tool_correctness(req: EvaluateRequest) -> MetricResult:
    from deepeval.metrics import ToolCorrectnessMetric

    if not req.tools_called and not req.expected_tools:
        return _skipped(
            "tool_correctness",
            "ToolCorrectnessMetric",
            "deterministic",
            "requires tools_called and expected_tools; both were empty",
        )

    def build_and_measure():
        metric = ToolCorrectnessMetric(
            threshold=DEFAULT_THRESHOLD,
            model=DeterministicGuardModel("deterministic-guard"),
            async_mode=False,
        )
        metric.measure(_test_case(req))
        return metric

    return _run("tool_correctness", "ToolCorrectnessMetric", "deterministic", build_and_measure)


def run_exact_match(req: EvaluateRequest) -> MetricResult:
    from deepeval.metrics import ExactMatchMetric

    if not req.expected_output:
        return _skipped(
            "exact_match",
            "ExactMatchMetric",
            "deterministic",
            "requires expected_output; none was provided",
        )

    def build_and_measure():
        metric = ExactMatchMetric()
        metric.measure(_test_case(req))
        return metric

    return _run("exact_match", "ExactMatchMetric", "deterministic", build_and_measure)


def run_pattern_match(req: EvaluateRequest) -> List[MetricResult]:
    from deepeval.metrics import PatternMatchMetric

    if not req.expected_patterns:
        return [
            _skipped(
                "pattern_match",
                "PatternMatchMetric",
                "deterministic",
                "requires expected_patterns; none were provided",
            )
        ]

    results: List[MetricResult] = []
    for idx, pattern in enumerate(req.expected_patterns):
        key = f"pattern_match[{idx}]"

        def build_and_measure(pattern=pattern):
            metric = PatternMatchMetric(pattern=pattern)
            metric.measure(_test_case(req))
            return metric

        results.append(_run(key, "PatternMatchMetric", "deterministic", build_and_measure))
    return results


def run_g_eval(req: EvaluateRequest) -> MetricResult:
    from deepeval.metrics import GEval
    from deepeval.test_case import SingleTurnParams

    if not judge_configured():
        return _blocked("g_eval", "GEval")
    if not req.acceptance_criteria:
        return _skipped(
            "g_eval",
            "GEval",
            "llm_judge",
            "requires acceptance_criteria to build the G-Eval criteria; none were provided",
        )

    def build_and_measure():
        params = [SingleTurnParams.INPUT, SingleTurnParams.ACTUAL_OUTPUT]
        if req.expected_output:
            params.append(SingleTurnParams.EXPECTED_OUTPUT)
        metric = GEval(
            name="AcceptanceCriteria",
            criteria="\n".join(f"- {c}" for c in req.acceptance_criteria),
            evaluation_params=params,
            model=judge_model_name(),
            threshold=DEFAULT_THRESHOLD,
        )
        metric.measure(_test_case(req))
        return metric

    return _run("g_eval", "GEval", "llm_judge", build_and_measure)


def run_task_completion(req: EvaluateRequest) -> MetricResult:
    from deepeval.metrics import TaskCompletionMetric

    if not judge_configured():
        return _blocked("task_completion", "TaskCompletionMetric")

    def build_and_measure():
        metric = TaskCompletionMetric(
            task=req.input,
            model=judge_model_name(),
            threshold=DEFAULT_THRESHOLD,
        )
        metric.measure(_test_case(req))
        return metric

    return _run("task_completion", "TaskCompletionMetric", "llm_judge", build_and_measure)


# metric key -> runner returning one result, or a list for pattern_match
RUNNERS = {
    "tool_correctness": run_tool_correctness,
    "exact_match": run_exact_match,
    "pattern_match": run_pattern_match,
    "g_eval": run_g_eval,
    "task_completion": run_task_completion,
}

KNOWN_METRICS = sorted(RUNNERS.keys())
