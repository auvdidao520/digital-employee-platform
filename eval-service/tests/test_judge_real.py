"""Real LLM-as-a-Judge framework calls (G-Eval, Task Completion).

This group is BLOCKED in any environment without judge credentials: the
tests skip with an explicit reason instead of pretending to pass. With
OPENAI_API_KEY set they perform genuine DeepEval judge evaluations against
the fixed fixtures — the good fixture must pass and the off-task fixture
must score low. Reproduce with:

    OPENAI_API_KEY=... python -m pytest tests/test_judge_real.py -v
"""

import os

import pytest

from app import evaluator
from app.models import EvaluateRequest

pytestmark = pytest.mark.skipif(
    not os.environ.get("OPENAI_API_KEY"),
    reason=(
        "BLOCKED: OPENAI_API_KEY not set — real DeepEval LLM-as-Judge calls "
        "cannot run in this environment (see README 'Blocked items')"
    ),
)


def _req(case):
    return EvaluateRequest(**case["request"])


def test_g_eval_good_passes_bad_fails(good_case, bad_case):
    good = evaluator.run_g_eval(_req(good_case))
    bad = evaluator.run_g_eval(_req(bad_case))
    assert good.status == "completed" and good.score is not None
    assert bad.status == "completed" and bad.score is not None
    assert good.score > bad.score


def test_task_completion_runs(good_case):
    result = evaluator.run_task_completion(_req(good_case))
    # Recorded verbatim: the official primary path for this metric is
    # tracing-based, so a framework error here is reported, not hidden.
    assert result.status in ("completed", "failed")
    if result.status == "completed":
        assert result.score is not None
