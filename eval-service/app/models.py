"""HTTP request/response schemas for the DEP evaluation service (phase 1).

The envelope mirrors the platform API contract used by the SSM side:
``{"code": 0, "msg": "ok", "data": {...}}``.

Input limits (CR on PR #79): every caller-controlled size is bounded here so
an oversized or pathological request is rejected with a structured 422
before any framework or model work starts. Regex patterns are restricted to
a safe subset (see :func:`validate_safe_pattern`): Python's ``re`` engine has
no execution timeout, so untrusted patterns with nested quantifiers or
backreferences are refused outright instead of being executed.
"""

import json
import re
from typing import Annotated, Any, Dict, List, Optional

from pydantic import BaseModel, Field, StringConstraints, field_validator

# --- Input limits -----------------------------------------------------------
MAX_TEXT_CHARS = 20_000          # input / actual_output / expected_output
MAX_TASK_REF_CHARS = 128
MAX_CRITERIA = 20
MAX_CRITERION_CHARS = 2_000
MAX_TOOLS = 50
MAX_TOOL_NAME_CHARS = 128
MAX_TOOL_IO_CHARS = 4_000        # tool output / serialized input_parameters
MAX_PATTERNS = 10
MAX_PATTERN_CHARS = 200
MAX_PATTERN_QUANTIFIERS = 20
MAX_METRICS = 10
MAX_METRIC_KEY_CHARS = 64
MAX_TIMEOUT_SECONDS = 600.0


def validate_safe_pattern(pattern: str) -> str:
    """Accept only the safe regex subset used for deterministic checks.

    Rules: length cap, must compile, no backreferences, no ``(?...)``
    constructs other than non-capturing groups, and no nested quantifiers
    (a quantified group whose body itself contains a quantifier — the
    classic catastrophic-backtracking shape, e.g. ``(a+)+``). Anything else
    is rejected by Pydantic as a structured 422, never executed.
    """
    if len(pattern) > MAX_PATTERN_CHARS:
        raise ValueError(f"pattern exceeds {MAX_PATTERN_CHARS} characters")
    try:
        re.compile(pattern)
    except re.error as exc:
        raise ValueError(f"pattern does not compile: {exc}") from exc
    if re.search(r"\\[1-9]|\(\?P=", pattern):
        raise ValueError("backreferences are not allowed in expected_patterns")
    # Only (?:...) is allowed among (?...) constructs.
    for m in re.finditer(r"\(\?([^:])", pattern):
        raise ValueError(
            f"regex construct '(?{m.group(1)}...' is not allowed in expected_patterns"
        )
    quantifiers = len(re.findall(r"(?<!\\)[*+?]|\{\d+(,\d*)?\}", pattern))
    if quantifiers > MAX_PATTERN_QUANTIFIERS:
        raise ValueError(
            f"pattern has too many quantifiers (>{MAX_PATTERN_QUANTIFIERS})"
        )
    # Nested quantifier: a group whose body contains a quantifier and which
    # is itself immediately quantified, e.g. (a+)+, (.*)*, (x|y+)+.
    for m in re.finditer(r"\((?:[^()\\]|\\.|\([^()]*\))*\)[*+?]|\((?:[^()\\]|\\.|\([^()]*\))*\)\{\d", pattern):
        body = m.group(0)
        inner = body[1 : body.rindex(")")]
        if re.search(r"(?<!\\)[*+?]|\{\d+(,\d*)?\}", inner):
            raise ValueError(
                "nested quantifiers are not allowed in expected_patterns "
                "(catastrophic-backtracking risk)"
            )
    return pattern


TextField = Annotated[str, StringConstraints(max_length=MAX_TEXT_CHARS)]
CriterionField = Annotated[str, StringConstraints(max_length=MAX_CRITERION_CHARS)]


class ToolCallIn(BaseModel):
    name: Annotated[str, StringConstraints(min_length=1, max_length=MAX_TOOL_NAME_CHARS)]
    input_parameters: Optional[Dict[str, Any]] = None
    output: Optional[Annotated[str, StringConstraints(max_length=MAX_TOOL_IO_CHARS)]] = None

    @field_validator("input_parameters")
    @classmethod
    def _bound_serialized_params(cls, v):
        if v is not None and len(json.dumps(v, ensure_ascii=False)) > MAX_TOOL_IO_CHARS:
            raise ValueError(
                f"input_parameters exceeds {MAX_TOOL_IO_CHARS} serialized characters"
            )
        return v


class EvaluateRequest(BaseModel):
    # Caller-side reference only (e.g. platform task id / fixture id).
    # Phase 1 keeps no state: nothing is persisted, nothing is keyed by it.
    task_ref: Optional[
        Annotated[str, StringConstraints(max_length=MAX_TASK_REF_CHARS)]
    ] = None
    input: Annotated[str, StringConstraints(min_length=1, max_length=MAX_TEXT_CHARS)]
    actual_output: Annotated[
        str, StringConstraints(min_length=1, max_length=MAX_TEXT_CHARS)
    ]
    # Acceptance criteria written by the task owner; used as the G-Eval
    # criteria text and echoed back so the caller can audit what was judged.
    acceptance_criteria: Annotated[
        List[CriterionField], Field(max_length=MAX_CRITERIA)
    ] = Field(default_factory=list)
    expected_output: Optional[TextField] = None
    tools_called: Annotated[List[ToolCallIn], Field(max_length=MAX_TOOLS)] = Field(
        default_factory=list
    )
    expected_tools: Annotated[List[ToolCallIn], Field(max_length=MAX_TOOLS)] = Field(
        default_factory=list
    )
    # Regex patterns the actual output is deterministically checked against
    # (one DeepEval PatternMatchMetric per pattern). Restricted to the safe
    # subset enforced by validate_safe_pattern.
    expected_patterns: Annotated[List[str], Field(max_length=MAX_PATTERNS)] = Field(
        default_factory=list
    )
    # Metric keys to run. Unknown keys produce a structured per-metric error.
    metrics: Annotated[
        List[Annotated[str, StringConstraints(max_length=MAX_METRIC_KEY_CHARS)]],
        Field(max_length=MAX_METRICS),
    ] = Field(
        default_factory=lambda: ["tool_correctness", "exact_match", "pattern_match"]
    )
    # Per-metric soft (wait) timeout cap in seconds — see app.main for the
    # timeout semantics. Must be a finite number in (0, MAX_TIMEOUT_SECONDS].
    timeout_seconds: Optional[
        Annotated[float, Field(gt=0, le=MAX_TIMEOUT_SECONDS, allow_inf_nan=False)]
    ] = None

    @field_validator("expected_patterns")
    @classmethod
    def _patterns_are_safe(cls, v):
        return [validate_safe_pattern(p) for p in v]


class MetricResult(BaseModel):
    metric_key: str
    metric: str  # DeepEval class name, e.g. "ToolCorrectnessMetric"
    deepeval_version: str
    # "deterministic" = computed by the framework without any model call;
    # "llm_judge" = LLM-as-a-Judge metric (requires judge credentials).
    kind: str
    # completed | blocked | failed | timeout | skipped
    status: str
    score: Optional[float] = None
    threshold: Optional[float] = None
    success: Optional[bool] = None
    reason: Optional[str] = None
    error: Optional[str] = None
    duration_ms: Optional[int] = None


class EvaluateData(BaseModel):
    task_ref: Optional[str] = None
    # completed = every requested metric completed; partial = at least one
    # metric blocked/failed/timed out/skipped; failed = none completed.
    status: str
    judge_model: Optional[str] = None
    judge_configured: bool
    duration_ms: int
    results: List[MetricResult]
