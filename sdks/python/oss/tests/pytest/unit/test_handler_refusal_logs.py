"""Each handler that stops on missing provider settings writes one refusal line.

The line names the rule, the field and the caller, and holds no credential value.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from agenta.sdk.engines.running import handlers
from agenta.sdk.engines.running.errors import InvalidSecretsV0Error
from agenta.sdk.litellm import refusals

pytestmark = pytest.mark.asyncio

_CREDENTIALS = "ApiKey abc123.fixture-secret-part"


@pytest.fixture
def lines(monkeypatch):
    """The real refusal logger, with its output captured and a caller in the context."""
    captured = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: captured.append((message, fields))
        ),
    )
    monkeypatch.setattr(
        refusals,
        "RunningContext",
        SimpleNamespace(get=lambda: SimpleNamespace(credentials=_CREDENTIALS)),
    )
    return captured


@pytest.fixture
def no_settings(monkeypatch):
    monkeypatch.setattr(
        handlers.SecretsManager,
        "ensure_secrets_in_workflow",
        AsyncMock(return_value=[]),
    )
    monkeypatch.setattr(
        handlers.SecretsManager,
        "get_provider_settings_from_workflow",
        lambda *args, **kwargs: None,
    )
    monkeypatch.setattr(handlers, "env_provider_keys_enabled", lambda: False)


def _assert_one_refusal(lines, field):
    assert lines == [
        (
            "[security] provider setting refused",
            {
                "rule": "missing_credential",
                "field": field,
                "credential_kind": "ApiKey",
                "api_key_prefix": "abc123",
            },
        )
    ]
    assert "fixture-secret-part" not in repr(lines)


async def test_the_judge_logs_a_refusal_for_missing_settings(lines, no_settings):
    with pytest.raises(InvalidSecretsV0Error):
        await handlers.auto_ai_critique_v0.__original_handler__(
            parameters={
                "prompt_template": [{"role": "user", "content": "q"}],
                "model": "gpt-4o-mini",
                "response_type": "text",
            },
            inputs={"question": "q"},
            outputs="a",
            trace=None,
        )

    _assert_one_refusal(lines, "model")


async def test_the_prompt_logs_a_refusal_for_missing_settings(lines, no_settings):
    with pytest.raises(InvalidSecretsV0Error):
        await handlers._run_prompt_llm_config_with_retry(
            formatted_prompt=None,
            llm_config=SimpleNamespace(model="gpt-4o-mini", connection=None),
            retry_config=None,
            retry_policy=handlers.RetryPolicy.OFF,
        )

    _assert_one_refusal(lines, "llm_config.model")


async def test_llm_v0_logs_a_refusal_for_missing_settings(
    lines, no_settings, monkeypatch
):
    litellm = SimpleNamespace(acompletion=AsyncMock())
    monkeypatch.setattr(handlers, "_load_litellm", lambda: litellm)

    with pytest.raises(InvalidSecretsV0Error):
        await handlers._call_llm_with_fallback(
            llms=[{"model": "gpt-4o-mini"}],
            messages=[{"role": "user", "content": "hi"}],
            tools=None,
        )

    litellm.acompletion.assert_not_awaited()
    _assert_one_refusal(lines, "llm.model")
