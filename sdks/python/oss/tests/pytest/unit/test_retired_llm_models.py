"""Models that left the offered list: no picker offers them, and saved work still finds the
provider's key.

A prompt, an evaluator or an agent saved without a connection gets its key through the provider
of its model. If a retired id had no provider, the user would read "No API key found" although
the key is there. The OpenAI cases run the real ``SecretsManager`` with one OpenAI key, and the
fake provider refuses the model, as OpenAI does for a model it has shut down.
"""

from types import SimpleNamespace

import pytest

from agenta.sdk.agents.capabilities import harness_catalog_document
from agenta.sdk.agents.connections import ModelRef
from agenta.sdk.agents.platform import connections
from agenta.sdk.engines.running import handlers
from agenta.sdk.engines.running.errors import PromptCompletionV0Error
from agenta.sdk.managers.secrets import SecretsManager
from agenta.sdk.utils.assets import retired_llm_models, supported_llm_models
from agenta.sdk.utils.types import CATALOG_TYPES

# Written out, not read from `retired_llm_models`: an id that disappears from both lists must
# fail here.
OPENAI_SHUT_DOWN = [
    "gpt-5",
    "gpt-5-mini",
    "gpt-5-nano",
    "gpt-5-pro",
    "o3",
    "o3-pro",
    "o4-mini",
    "o3-mini",
    "o1",
    "o1-pro",
    "gpt-4.1-nano",
    "gpt-4",
    "gpt-4-turbo",
    "gpt-4-1106-preview",
    "gpt-3.5-turbo",
    "gpt-3.5-turbo-1106",
]

OPENAI_KEY = {
    "kind": "provider_key",
    "slug": "openai",
    "data": {"kind": "openai", "provider": {"key": "sk-openai"}},
}


class ProviderRefusal(Exception):
    pass


@pytest.fixture
def provider_calls(monkeypatch):
    """One OpenAI key in the project, and a provider that refuses every model."""
    calls = []

    async def ensure_secrets():
        return None

    async def acompletion(**kwargs):
        calls.append(kwargs)
        raise ProviderRefusal(f"The model `{kwargs['model']}` does not exist")

    secrets = [OPENAI_KEY]
    monkeypatch.setattr(
        "agenta.sdk.managers.secrets.RunningContext",
        SimpleNamespace(
            get=lambda: SimpleNamespace(
                secrets=secrets, vault_secrets=secrets, local_secrets=[]
            )
        ),
    )
    monkeypatch.setattr(
        handlers.SecretsManager, "ensure_secrets_in_workflow", ensure_secrets
    )
    monkeypatch.setattr(handlers.mockllm, "acompletion", acompletion)
    return calls


def test_a_retired_model_is_in_no_list_a_picker_reads():
    prompt_picker = CATALOG_TYPES["model"]["choices"]["openai"]
    agent_picker = harness_catalog_document()["pi_core"]["capabilities"]["models"]

    assert not set(OPENAI_SHUT_DOWN) & set(prompt_picker)
    assert not set(OPENAI_SHUT_DOWN) & set(agent_picker["openai"])


def test_no_model_is_both_offered_and_retired():
    for provider, models in retired_llm_models.items():
        assert not set(models) & set(supported_llm_models[provider])


@pytest.mark.parametrize("model", OPENAI_SHUT_DOWN)
async def test_a_saved_prompt_on_a_retired_model_shows_the_provider_error(
    provider_calls, model
):
    with pytest.raises(ProviderRefusal, match="does not exist"):
        await handlers.chat_v0.__wrapped__(
            parameters={
                "prompt": {
                    "messages": [{"role": "system", "content": "Be concise."}],
                    "input_keys": ["messages"],
                    "llm_config": {"model": model},
                }
            },
            inputs={"messages": [{"role": "user", "content": "Hello"}]},
        )

    assert [(call["model"], call["api_key"]) for call in provider_calls] == [
        (model, "sk-openai")
    ]


@pytest.mark.parametrize("model", OPENAI_SHUT_DOWN)
async def test_a_saved_judge_on_a_retired_model_shows_the_provider_error(
    provider_calls, model
):
    with pytest.raises(PromptCompletionV0Error, match="does not exist"):
        await handlers.auto_ai_critique_v0.__original_handler__(
            parameters={
                "prompt_template": [
                    {"role": "user", "content": "grade {{prediction}}"}
                ],
                "model": model,
                "response_type": "text",
                "version": "3",
            },
            outputs="4",
        )

    assert [(call["model"], call["api_key"]) for call in provider_calls] == [
        (model, "sk-openai")
    ]


@pytest.mark.parametrize("model", OPENAI_SHUT_DOWN)
def test_a_saved_agent_on_a_retired_model_still_infers_openai(model):
    assert connections.infer_provider_from(ModelRef.coerce(model)) == "openai"


@pytest.mark.parametrize(
    "provider, model",
    [
        (provider, model)
        for provider in retired_llm_models
        for model in retired_llm_models[provider]
    ],
)
def test_a_saved_prompt_on_a_retired_model_finds_the_key_of_its_provider(
    provider, model
):
    key = {
        "kind": "provider_key",
        "slug": provider,
        "data": {"kind": provider, "provider": {"key": "sk-saved"}},
    }

    settings = SecretsManager._resolve_provider_settings(
        secrets=[key], model=model, connection=None
    )

    assert settings == {"model": model, "api_key": "sk-saved"}


def test_a_retired_model_does_not_hide_the_provider_of_an_offered_one(monkeypatch):
    with_retired = connections._build_catalog_provider_index()
    monkeypatch.setattr("agenta.sdk.utils.assets.retired_llm_models", {})
    offered = connections._build_catalog_provider_index()

    assert {model: with_retired.get(model) for model in offered} == offered
