"""`suggest_replies` checks its replies once and returns them trimmed; a bad shape is refused."""

import json

import pytest

from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS

from oss.src.core.tools.platform_handlers import (
    PLATFORM_TOOL_HANDLERS,
    SUGGEST_REPLIES_CALL_REF,
    SUGGEST_REPLIES_NOTE,
    handle_suggest_replies,
)


async def _call(arguments):
    return await handle_suggest_replies(
        arguments=arguments, project_id=None, user_id=None
    )


def test_the_catalog_op_and_the_registered_handler_agree():
    assert PLATFORM_OPS["suggest_replies"].to_call_ref() == SUGGEST_REPLIES_CALL_REF
    registration = PLATFORM_TOOL_HANDLERS[SUGGEST_REPLIES_CALL_REF]
    assert registration.handler is handle_suggest_replies
    # Nothing to elevate: it reads and writes nothing.
    assert registration.elevated_permission is None


@pytest.mark.parametrize(
    "arguments",
    [
        {"replies": ["  Open the daily agent ", "Stop here"]},
        json.dumps({"replies": ["  Open the daily agent ", "Stop here"]}),
    ],
)
async def test_valid_replies_come_back_trimmed(arguments):
    result = await _call(arguments)

    assert result.ok
    assert result.content["replies"] == ["Open the daily agent", "Stop here"]
    # A bare echo reads as "now answer": the note keeps the model from answering twice.
    assert result.content["note"] == SUGGEST_REPLIES_NOTE


@pytest.mark.parametrize(
    "arguments",
    [
        {"replies": []},
        {"replies": ["a", "b", "c", "d"]},
        {"replies": ["x" * 61]},
        {"replies": ["   "]},
        {"replies": [1]},
        {"replies": "Open it"},
        {"replies": ["a"], "question": "Open it?"},
        {},
        "not json",
        ["a"],
    ],
)
async def test_a_bad_shape_is_refused_with_a_fix(arguments):
    result = await _call(arguments)

    assert not result.ok
    assert result.content.code == "invalid_arguments"
    assert result.content.retryable is False
    assert result.content.next_step
