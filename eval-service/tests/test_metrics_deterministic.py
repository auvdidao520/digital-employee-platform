"""Real DeepEval framework calls — deterministic metrics, no judge involved.

These tests call the actual DeepEval 4.3.6 metric classes through the service
evaluator on the fixed fixtures. The good fixture must score 1.0 and the
off-task fixture 0.0 on every deterministic metric; anything else means the
framework wiring (not a hand-written algorithm) is broken.
"""

from app import evaluator
from app.models import EvaluateRequest


def _req(case):
    return EvaluateRequest(**case["request"])


def test_tool_correctness_good_is_perfect(good_case):
    result = evaluator.run_tool_correctness(_req(good_case))
    assert result.status == "completed"
    assert result.kind == "deterministic"
    assert result.score == good_case["expect"]["tool_correctness"] == 1.0


def test_tool_correctness_bad_is_zero(bad_case):
    result = evaluator.run_tool_correctness(_req(bad_case))
    assert result.status == "completed"
    assert result.score == bad_case["expect"]["tool_correctness"] == 0.0


def test_exact_match_fixtures(good_case, bad_case):
    good = evaluator.run_exact_match(_req(good_case))
    bad = evaluator.run_exact_match(_req(bad_case))
    assert good.status == "completed" and good.score == 1.0
    assert bad.status == "completed" and bad.score == 0.0


def test_pattern_match_fixtures(good_case, bad_case):
    good = evaluator.run_pattern_match(_req(good_case))
    bad = evaluator.run_pattern_match(_req(bad_case))
    assert good and all(r.status == "completed" and r.score == 1.0 for r in good)
    assert bad and all(r.status == "completed" and r.score == 0.0 for r in bad)


def test_missing_inputs_skip_instead_of_fabricating():
    req = EvaluateRequest(input="x", actual_output="y")
    assert evaluator.run_exact_match(req).status == "skipped"
    assert evaluator.run_tool_correctness(req).status == "skipped"
    assert evaluator.run_pattern_match(req)[0].status == "skipped"
