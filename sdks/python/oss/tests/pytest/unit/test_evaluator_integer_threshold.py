"""Built-in evaluators accept an integer threshold such as ``1``.

The settings form for these evaluators is a number field (Similarity Match
declares ``"min": 0, "max": 1``). A value of ``1`` arrives as a JSON integer,
so the handlers must treat ``1`` the same as ``1.0``. Booleans are still
rejected: ``bool`` is a subclass of ``int`` in Python.

JSON diff is not covered here; its threshold check is changed in #8955.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from agenta.sdk.engines.running import handlers
from agenta.sdk.engines.running.errors import InvalidConfigurationParameterV0Error


_levenshtein = handlers.auto_levenshtein_distance_v0.__wrapped__
_similarity = handlers.auto_similarity_match_v0.__wrapped__
_semantic = handlers.auto_semantic_similarity_v0.__wrapped__
_webhook = handlers.auto_webhook_test_v0.__wrapped__
_custom_code = handlers.auto_custom_code_run_v0.__wrapped__
_ai_critique = handlers.auto_ai_critique_v0.__original_handler__

_INPUTS = {"correct_answer": "same text"}
_OUTPUTS = "same text"


# ---------------------------------------------------------------------------
# Mocked boundaries (no network, no sandbox, no LLM)
# ---------------------------------------------------------------------------


@pytest.fixture
def webhook_replies_one(monkeypatch):
    real_client = httpx.AsyncClient

    def client_factory(*args, **kwargs):
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json=1.0))
        return real_client(transport=transport)

    monkeypatch.setattr(httpx, "AsyncClient", client_factory)


@pytest.fixture
def code_returns_one():
    with patch.object(handlers, "run_code_safely", new=AsyncMock(return_value=1.0)):
        yield


@pytest.fixture
def identical_embeddings():
    with (
        patch.object(
            handlers.SecretsManager,
            "retrieve_secrets",
            new=AsyncMock(return_value=([], None, None)),
        ),
        patch.object(
            handlers,
            "_load_openai",
            return_value=(lambda api_key=None: object(), Exception),
        ),
        patch.object(
            handlers, "_compute_embedding", new=AsyncMock(return_value=[1.0, 0.0])
        ),
    ):
        yield


@pytest.fixture
def judge_replies_one():
    import agenta as ag

    ag.init()

    async def fake_acompletion(*args, **kwargs):
        message = SimpleNamespace(content="1.0")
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
        yield


# ---------------------------------------------------------------------------
# Calls, one per evaluator, all scoring 1.0
# ---------------------------------------------------------------------------


async def _call_levenshtein(threshold):
    return _levenshtein(
        parameters={"threshold": threshold}, inputs=_INPUTS, outputs=_OUTPUTS
    )


async def _call_similarity(threshold):
    return _similarity(
        parameters={"similarity_threshold": threshold},
        inputs=_INPUTS,
        outputs=_OUTPUTS,
    )


async def _call_semantic(threshold):
    return await _semantic(
        parameters={"threshold": threshold}, inputs=_INPUTS, outputs=_OUTPUTS
    )


async def _call_webhook(threshold):
    return await _webhook(
        parameters={
            "webhook_url": "https://93.184.216.34/evaluate",
            "threshold": threshold,
        },
        inputs=_INPUTS,
        outputs=_OUTPUTS,
    )


async def _call_custom_code(threshold):
    return await _custom_code(
        parameters={"code": "def evaluate(*args): return 1.0", "threshold": threshold},
        inputs=_INPUTS,
        outputs=_OUTPUTS,
    )


async def _call_ai_critique(threshold):
    return await _ai_critique(
        parameters={
            "prompt_template": [{"role": "user", "content": "Score {{outputs}}"}],
            "model": "gpt-4o-mini",
            "response_type": "text",
            "threshold": threshold,
            "version": "3",
        },
        inputs=_INPUTS,
        outputs=_OUTPUTS,
    )


EVALUATORS = [
    pytest.param(_call_levenshtein, None, id="levenshtein"),
    pytest.param(_call_similarity, None, id="similarity_match"),
    pytest.param(_call_semantic, "identical_embeddings", id="semantic_similarity"),
    pytest.param(_call_webhook, "webhook_replies_one", id="webhook"),
    pytest.param(_call_custom_code, "code_returns_one", id="custom_code"),
    pytest.param(_call_ai_critique, "judge_replies_one", id="ai_critique"),
]

# The LLM-as-a-judge handler has no range check on its threshold.
RANGE_CHECKED = [p for p in EVALUATORS if p.id != "ai_critique"]


@pytest.mark.parametrize("call,fixture", EVALUATORS)
async def test_integer_threshold_is_accepted(request, call, fixture):
    if fixture:
        request.getfixturevalue(fixture)

    result = await call(1)

    assert result["score"] == 1.0
    assert result["success"] is True


@pytest.mark.parametrize("call,fixture", EVALUATORS)
async def test_float_threshold_is_unchanged(request, call, fixture):
    if fixture:
        request.getfixturevalue(fixture)

    result = await call(1.0)

    assert result["score"] == 1.0
    assert result["success"] is True


@pytest.mark.parametrize(
    "bad",
    # 10**309 is a valid JSON integer that does not fit in a float.
    [True, False, "1", 10**309],
    ids=["true", "false", "str", "too_large"],
)
@pytest.mark.parametrize("call,fixture", EVALUATORS)
async def test_invalid_thresholds_are_rejected(request, call, fixture, bad):
    if fixture:
        request.getfixturevalue(fixture)

    with pytest.raises(InvalidConfigurationParameterV0Error):
        await call(bad)


@pytest.mark.parametrize("call,fixture", RANGE_CHECKED)
async def test_integer_threshold_above_one_is_out_of_range(request, call, fixture):
    if fixture:
        request.getfixturevalue(fixture)

    with pytest.raises(InvalidConfigurationParameterV0Error) as exc_info:
        await call(2)

    assert "float[0.0, 1.0]" in str(exc_info.value.message)


async def test_levenshtein_zero_threshold_means_one_half_and_empty_texts_match():
    def run(outputs, correct_answer):
        return _levenshtein(
            parameters={"threshold": 0},
            inputs={"correct_answer": correct_answer},
            outputs=outputs,
        )

    assert run("ax", "ab") == {"score": 0.5, "success": True}
    assert run("xy", "ab") == {"score": 0.0, "success": False}
    assert run("", "") == {"score": 1.0, "success": True}
