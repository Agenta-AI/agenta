from agenta.sdk.utils.types import (
    _DEFAULT_AGENT_MODEL,
    AgLLM,
    ModelConfig,
    _LlmSchema,
    _model_catalog_type,
)


def test_every_default_model_field_uses_the_one_default_model_id():
    assert ModelConfig.model_fields["model"].default == _DEFAULT_AGENT_MODEL
    assert AgLLM.model_fields["model"].default == _DEFAULT_AGENT_MODEL
    assert _LlmSchema.model_fields["model"].default == _DEFAULT_AGENT_MODEL
    assert _model_catalog_type()["default"] == _DEFAULT_AGENT_MODEL
