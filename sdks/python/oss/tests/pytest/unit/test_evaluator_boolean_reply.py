"""A ``true``/``false`` reply from a webhook or an LLM judge is a pass/fail.

``bool`` is a subclass of ``int``, so a reply of ``true`` must be checked
before the numeric branch. Otherwise it comes back as ``{"score": True}``,
and the declared output schema of these evaluators says ``score`` is a
number. The custom code evaluator already checks ``bool`` first.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from agenta.sdk.engines.running import handlers


_webhook = handlers.auto_webhook_test_v0.__wrapped__
_ai_critique = handlers.auto_ai_critique_v0.__original_handler__


@pytest.fixture
def webhook_reply(monkeypatch):
    def set_reply(body):
        real_client = httpx.AsyncClient

        def client_factory(*args, **kwargs):
            transport = httpx.MockTransport(
                lambda request: httpx.Response(200, json=body)
            )
            return real_client(transport=transport)

        monkeypatch.setattr(httpx, "AsyncClient", client_factory)

    return set_reply


@pytest.fixture
def judge_reply():
    import agenta as ag

    ag.init()
    reply = {}

    async def fake_acompletion(*args, **kwargs):
        message = SimpleNamespace(content=reply["content"])
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    with (
        patch.object(
            handlers.SecretsManager,
            "ensure_secrets_in_workflow",
            new=AsyncMock(return_value=[]),
        ),
        patch.object(
            handlers.SecretsManager,
            "get_provider_settings_from_workflow",
            return_value={"model": "gpt-4o-mini", "api_key": "sk-test"},
        ),
        patch.object(handlers.mockllm, "acompletion", side_effect=fake_acompletion),
    ):
        yield lambda content: reply.update(content=content)


async def _call_webhook():
    return await _webhook(
        parameters={"webhook_url": "https://93.184.216.34/evaluate", "threshold": 0.5},
        inputs={"correct_answer": "4"},
        outputs="4",
    )


async def _call_ai_critique():
    return await _ai_critique(
        parameters={
            "prompt_template": [{"role": "user", "content": "Judge {{outputs}}"}],
            "model": "gpt-4o-mini",
            "response_type": "text",
            "threshold": 0.5,
            "version": "3",
        },
        inputs={"correct_answer": "4"},
        outputs="4",
    )


@pytest.mark.parametrize("reply", [True, False])
async def test_webhook_boolean_reply_is_success_only(webhook_reply, reply):
    webhook_reply(reply)

    result = await _call_webhook()

    assert result == {"success": reply}


@pytest.mark.parametrize(
    "reply,expected",
    [(1, {"score": 1, "success": True}), (0.2, {"score": 0.2, "success": False})],
)
async def test_webhook_numeric_reply_is_still_a_score(webhook_reply, reply, expected):
    webhook_reply(reply)

    assert await _call_webhook() == expected


@pytest.mark.parametrize("content,success", [("true", True), ("false", False)])
async def test_judge_boolean_reply_is_success_only(judge_reply, content, success):
    judge_reply(content)

    result = await _call_ai_critique()

    assert result == {"success": success}


@pytest.mark.parametrize(
    "content,expected",
    [("1", {"score": 1, "success": True}), ("0.2", {"score": 0.2, "success": False})],
)
async def test_judge_numeric_reply_is_still_a_score(judge_reply, content, expected):
    judge_reply(content)

    assert await _call_ai_critique() == expected
