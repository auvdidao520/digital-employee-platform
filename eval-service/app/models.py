"""HTTP request/response schemas for the DEP evaluation service (phase 1).

The envelope mirrors the platform API contract used by the SSM side:
``{"code": 0, "msg": "ok", "data": {...}}``.

Input limits (CR on PR #79): every caller-controlled size is bounded here so
an oversized or pathological request is rejected with a structured 422
before any framework or model work starts. Only pre-approved fixture patterns are accepted; arbitrary regex is unsupported.
"""

import json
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
MAX_METRICS = 10
MAX_METRIC_KEY_CHARS = 64
MAX_TIMEOUT_SECONDS = 600.0


# Phase-one fixtures only. Arbitrary caller-authored regular expressions are
# intentionally unsupported until a bounded matcher is available.
TRUSTED_PATTERNS = frozenset({
    ".*单元测试覆盖用户不存在场景.*",
    ".*全部通过.*",
    ".*(单元测试|回归测试)覆盖.*",
})


def validate_safe_pattern(pattern: str) -> str:
    if pattern not in TRUSTED_PATTERNS:
        raise ValueError("expected_patterns accepts only pre-approved PoC patterns")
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
