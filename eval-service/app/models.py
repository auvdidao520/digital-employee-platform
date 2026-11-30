"""HTTP request/response schemas for the DEP evaluation service (phase 1).

The envelope mirrors the platform API contract used by the SSM side:
``{"code": 0, "msg": "ok", "data": {...}}``.
"""

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class ToolCallIn(BaseModel):
    name: str
    input_parameters: Optional[Dict[str, Any]] = None
    output: Optional[str] = None


class EvaluateRequest(BaseModel):
    # Caller-side reference only (e.g. platform task id / fixture id).
    # Phase 1 keeps no state: nothing is persisted, nothing is keyed by it.
    task_ref: Optional[str] = None
    input: str = Field(..., min_length=1)
    actual_output: str = Field(..., min_length=1)
    # Acceptance criteria written by the task owner; used as the G-Eval
    # criteria text and echoed back so the caller can audit what was judged.
    acceptance_criteria: List[str] = Field(default_factory=list)
    expected_output: Optional[str] = None
    tools_called: List[ToolCallIn] = Field(default_factory=list)
    expected_tools: List[ToolCallIn] = Field(default_factory=list)
    # Regex patterns the actual output is deterministically checked against
    # (one DeepEval PatternMatchMetric per pattern).
    expected_patterns: List[str] = Field(default_factory=list)
    # Metric keys to run. Unknown keys produce a structured per-metric error.
    metrics: List[str] = Field(
        default_factory=lambda: ["tool_correctness", "exact_match", "pattern_match"]
    )
    # Per-metric timeout cap in seconds (service-side default applies when unset).
    timeout_seconds: Optional[float] = None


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
