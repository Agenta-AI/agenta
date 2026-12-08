from __future__ import annotations

import pytest

from agenta.sdk.middlewares.running import vault
from agenta.sdk.models.workflows import WorkflowServiceRequest


@pytest.mark.asyncio
async def test_agent_request_does_not_prefetch_project_vault(monkeypatch):
    """Provider credentials stay in API core while an agent uses a gateway route."""
    fetched = False

    async def get_secrets(*_args, **_kwargs):
        nonlocal fetched
        fetched = True
        return [], [], []

    monkeypatch.setattr(vault, "get_secrets", get_secrets)
    request = WorkflowServiceRequest(
        data={
            "parameters": {
                "agent": {
                    "harness": {"kind": "pi_core"},
                    "llm": {"model": "mock/echo"},
                }
            }
        }
    )

    async def call_next(received):
        return received

    result = await vault.VaultMiddleware()(request, call_next)

    assert result is request
    assert not fetched


@pytest.mark.asyncio
async def test_a_workflow_with_its_own_agent_parameter_still_gets_the_vault(
    monkeypatch,
):
    """A workflow's parameter names are its author's to choose. "There is a parameter
    called `agent` and it is an object" also describes an ordinary workflow that happens
    to have one, and such a workflow ran with an empty vault and no explanation (M10)."""
    fetched = False

    async def get_secrets(*_args, **_kwargs):
        nonlocal fetched
        fetched = True
        return [], [], []

    monkeypatch.setattr(vault, "get_secrets", get_secrets)
    request = WorkflowServiceRequest(
        data={
            "parameters": {
                # A support workflow that routes a ticket to a person, say.
                "agent": {"name": "Dana", "team": "billing"},
            }
        }
    )

    async def call_next(received):
        return received

    await vault.VaultMiddleware()(request, call_next)

    assert fetched


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "agent",
    [
        {"instructions": {"text": "be helpful"}},
        {"llm": {"model": "mock/echo"}},
        {"tools": []},
        {"mcps": []},
        {"skills": []},
        {"harness": {"kind": "pi_core"}},
        {"runner": {}},
        {"sandbox": {}},
        {"has_session_drive": True},
        {"drives": [{"slug": "notes"}]},
        {"home_drive": None},
    ],
)
async def test_any_agent_template_key_is_enough_to_recognise_an_agent(
    monkeypatch, agent
):
    """The template's keys all default, so an agent may carry any one of them and no
    particular one. Recognising only some would send a real agent to the vault."""
    fetched = False

    async def get_secrets(*_args, **_kwargs):
        nonlocal fetched
        fetched = True
        return [], [], []

    monkeypatch.setattr(vault, "get_secrets", get_secrets)
    request = WorkflowServiceRequest(data={"parameters": {"agent": agent}})

    async def call_next(received):
        return received

    await vault.VaultMiddleware()(request, call_next)

    assert not fetched


@pytest.mark.asyncio
async def test_a_workflow_with_no_agent_parameter_gets_the_vault(monkeypatch):
    fetched = False

    async def get_secrets(*_args, **_kwargs):
        nonlocal fetched
        fetched = True
        return [], [], []

    monkeypatch.setattr(vault, "get_secrets", get_secrets)
    request = WorkflowServiceRequest(data={"parameters": {"prompt": {"text": "hi"}}})

    async def call_next(received):
        return received

    await vault.VaultMiddleware()(request, call_next)

    assert fetched


@pytest.mark.asyncio
async def test_an_agent_carrying_no_configuration_is_still_an_agent(monkeypatch):
    """Every field of an agent template defaults, so `{}` is a valid agent. Requiring
    one of them to be present sent a real agent to the vault, which is the opposite
    mistake to the one this check was narrowed to avoid."""
    fetched = False

    async def get_secrets(*_args, **_kwargs):
        nonlocal fetched
        fetched = True
        return [], [], []

    monkeypatch.setattr(vault, "get_secrets", get_secrets)
    request = WorkflowServiceRequest(data={"parameters": {"agent": {}}})

    async def call_next(received):
        return received

    await vault.VaultMiddleware()(request, call_next)

    assert not fetched


@pytest.mark.asyncio
async def test_a_block_mixing_agent_keys_with_its_own_is_not_an_agent(monkeypatch):
    """An agent template forbids unknown fields, so a block carrying one is not one,
    however much of it looks familiar."""
    fetched = False

    async def get_secrets(*_args, **_kwargs):
        nonlocal fetched
        fetched = True
        return [], [], []

    monkeypatch.setattr(vault, "get_secrets", get_secrets)
    request = WorkflowServiceRequest(
        data={"parameters": {"agent": {"llm": {"model": "x"}, "team": "billing"}}}
    )

    async def call_next(received):
        return received

    await vault.VaultMiddleware()(request, call_next)

    assert fetched


def test_the_recognised_keys_are_the_agent_templates_own():
    """The list here duplicates the schema, so it can drift from it silently: a field
    added to the template would make a real agent carrying it look like somebody else's
    parameter and send it to the vault."""
    from agenta.sdk.utils.types import AgentTemplateSchema

    assert vault._AGENT_TEMPLATE_KEYS == AgentTemplateSchema.model_fields.keys()


# --- _split_write_only_redacted --------------------------------------------------------


def test_split_keeps_keyless_write_only_custom_provider():
    keyless_false = {
        "kind": "custom_provider",
        "slug": "local-vllm",
        "header": {"name": "Local vLLM"},
        "data": {
            "kind": "openai",
            "provider": {"url": "https://vllm.example.com/v1", "extras": {}},
            "models": [{"slug": "llama-3"}],
        },
        "write_only": True,
        "value_status": {"configured": False},
    }
    keyless_missing_status = {
        "kind": "custom_provider",
        "slug": "local-ollama",
        "header": {"name": "Local Ollama"},
        "data": {
            "kind": "openai",
            "provider": {"url": "https://ollama.example.com/v1", "extras": {}},
            "models": [{"slug": "qwen-2.5"}],
        },
        "write_only": True,
    }

    usable, redacted_names = vault._split_write_only_redacted(
        [keyless_false, keyless_missing_status]
    )

    assert usable == [keyless_false, keyless_missing_status]
    assert redacted_names == []


def test_split_drops_and_names_redacted_provider_key_and_custom_provider():
    redacted_provider = {
        "kind": "provider_key",
        "slug": "openai-prod",
        "header": {"name": "OpenAI Prod"},
        "data": {"kind": "openai", "provider": {}},
        "write_only": True,
        "value_status": {"configured": True, "preview": "sk-****1234"},
    }
    redacted_custom = {
        "kind": "custom_provider",
        "slug": "gw-prod",
        "header": {"name": "Gateway Prod"},
        "data": {
            "kind": "bedrock",
            "provider": {
                "url": "https://gateway.example.com/v1",
                "extras": {"aws_region_name": "eu-west-1"},
            },
            "models": [{"slug": "claude-opus"}],
        },
        "write_only": True,
        "value_status": {"configured": True, "preview": "AKIA****"},
    }

    usable, redacted_names = vault._split_write_only_redacted(
        [redacted_provider, redacted_custom]
    )

    assert usable == []
    assert redacted_names == ["OpenAI Prod", "Gateway Prod"]


def test_split_keeps_write_only_entries_with_credentials():
    standard_with_key = {
        "kind": "provider_key",
        "slug": "openai-granted",
        "header": {"name": "OpenAI Granted"},
        "data": {"kind": "openai", "provider": {"key": "sk-live-123"}},
        "write_only": True,
        "value_status": {"configured": True},
    }
    custom_with_key = {
        "kind": "custom_provider",
        "slug": "gw-key",
        "header": {"name": "Gateway Key"},
        "data": {
            "kind": "openai",
            "provider": {
                "url": "https://gateway.example.com/v1",
                "key": "sk-gw-123",
                "extras": {},
            },
        },
        "write_only": True,
        "value_status": {"configured": True},
    }
    custom_with_extra_key = {
        "kind": "custom_provider",
        "slug": "gw-extra",
        "header": {"name": "Gateway Extra"},
        "data": {
            "kind": "openai",
            "provider": {
                "url": "https://gateway.example.com/v1",
                "extras": {"api_key": "sk-extra-123"},
            },
        },
        "write_only": True,
        "value_status": {"configured": True},
    }

    usable, redacted_names = vault._split_write_only_redacted(
        [standard_with_key, custom_with_key, custom_with_extra_key]
    )

    assert usable == [standard_with_key, custom_with_key, custom_with_extra_key]
    assert redacted_names == []


@pytest.mark.asyncio
async def test_get_secrets_keeps_keyless_write_only_custom_provider(monkeypatch):
    keyless_custom = {
        "kind": "custom_provider",
        "slug": "self-hosted-vllm",
        "header": {"name": "Self-Hosted vLLM"},
        "data": {
            "kind": "openai",
            "provider_slug": "self-hosted-vllm",
            "provider": {"url": "https://vllm.example.com/v1", "extras": {}},
            "models": [{"slug": "llama-3"}],
        },
        "write_only": True,
        "value_status": {"configured": False},
    }

    class _Response:
        status_code = 200

        def json(self):
            return [keyless_custom]

    class _Client:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return False

        async def get(self, *_args, **_kwargs):
            return _Response()

    monkeypatch.setattr(vault.httpx, "AsyncClient", _Client)
    monkeypatch.setenv("AGENTA_SERVICES_ENV_PROVIDER_KEYS_ENABLED", "false")
    vault.invalidate_secrets_cache("Secret granted-token")

    secrets, vault_secrets, _ = await vault.get_secrets(
        "http://api", "Secret granted-token"
    )
    vault.invalidate_secrets_cache("Secret granted-token")

    assert vault_secrets == [keyless_custom]
    assert secrets == [keyless_custom]
