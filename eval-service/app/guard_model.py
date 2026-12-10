"""Deterministic-path guard model.

DeepEval 4.3.6 eagerly builds a judge model inside ``ToolCorrectnessMetric.__init__``
(via ``initialize_model``), even though ``measure()`` never calls that model when
``available_tools`` is not provided (verified in the installed source:
``deepeval/metrics/tool_correctness/tool_correctness.py`` — the tool-selection
score, the only model-backed part, is skipped and replaced by a constant when
``available_tools`` is empty).

Passing a real API key just to satisfy the constructor would silently tie a
deterministic score to a credential. Instead we pass this DeepEvalBaseLLM
subclass (the framework's documented custom-model extension point). Every
generation method raises, so if any code path ever did try to call the model
while computing a "deterministic" score, the evaluation fails loudly instead
of fabricating a result.
"""

from deepeval.models import DeepEvalBaseLLM


class DeterministicGuardModel(DeepEvalBaseLLM):
    """A judge-model placeholder that must never be invoked."""

    def load_model(self, *args, **kwargs):
        return self

    def get_model_name(self) -> str:
        return "deterministic-guard (never invoked)"

    def generate(self, *args, **kwargs):
        raise RuntimeError(
            "DeterministicGuardModel was invoked: a metric on the deterministic "
            "path attempted to call a judge model. Refusing to fabricate a score."
        )

    async def a_generate(self, *args, **kwargs):
        raise RuntimeError(
            "DeterministicGuardModel was invoked: a metric on the deterministic "
            "path attempted to call a judge model. Refusing to fabricate a score."
        )

    def generate_with_schema(self, *args, **kwargs):
        raise RuntimeError(
            "DeterministicGuardModel was invoked on a schema generation path."
        )

    async def a_generate_with_schema(self, *args, **kwargs):
        raise RuntimeError(
            "DeterministicGuardModel was invoked on a schema generation path."
        )
