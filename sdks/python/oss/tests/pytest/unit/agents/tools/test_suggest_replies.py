"""`suggest_replies`: offered only to a person's session, never asks, and never ends an answer."""

from typing import List

import pytest

from agenta.sdk.agents.fold import trim_to_trailing_unit
from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS
from agenta.sdk.agents.platform.platform_tools import _permission
from agenta.sdk.agents.tools import (
    AGENTA_TOOLS,
    DEFAULT_AGENTA_TOOLS,
    CallbackToolSpec,
    PlatformToolConfig,
    drop_person_only_tools,
    is_housekeeping_tool,
)

OP = PLATFORM_OPS["suggest_replies"]


def test_the_op_is_a_handler_op_with_a_closed_schema():
    assert OP.to_call_ref() == "tools.agenta.suggest_replies"
    assert OP.read_only and OP.always_allow
    schema = OP.resolved_input_schema()
    assert schema["additionalProperties"] is False
    assert schema["required"] == ["replies"]
    replies = schema["properties"]["replies"]
    assert (replies["minItems"], replies["maxItems"]) == (1, 3)
    assert replies["items"] == {"type": "string", "maxLength": 60}


def test_it_is_an_agenta_tool_that_new_agents_get():
    assert "suggest_replies" in AGENTA_TOOLS
    assert DEFAULT_AGENTA_TOOLS["suggest_replies"] == "allow"


@pytest.mark.parametrize(
    "authored, mode",
    [
        (None, "ask"),
        (None, "allow_reads"),
        ("ask", "allow"),
        ("allow", "ask"),
    ],
)
def test_it_never_asks(authored, mode):
    config = PlatformToolConfig(op="suggest_replies", permission=authored)
    assert _permission(config, OP, mode) == "allow"


def test_an_authored_deny_still_turns_it_off():
    config = PlatformToolConfig(op="suggest_replies", permission="deny")
    assert _permission(config, OP, "allow") == "deny"


def test_other_ops_keep_their_permission_rules():
    rename = PLATFORM_OPS["rename_session"]
    assert not rename.always_allow
    config = PlatformToolConfig(op="rename_session", permission="ask")
    assert _permission(config, rename, "allow") == "ask"


@pytest.mark.parametrize(
    "name, expected",
    [
        ("suggest_replies", True),
        ("mcp__agenta-tools__suggest_replies", True),
        ("mcp.agenta-tools.suggest_replies", True),
        ("__ag__rename_session", True),
        ("mcp__other__suggest_replies", False),
        ("request_input", False),
        (None, False),
    ],
)
def test_housekeeping_names_cover_every_harness_wrapper(name, expected):
    assert is_housekeeping_tool(name) is expected


def _spec(name: str) -> CallbackToolSpec:
    return CallbackToolSpec(
        name=name,
        description="d",
        input_schema={"type": "object"},
        call_ref=f"tools.agenta.{name}",
    )


def test_a_persons_session_keeps_the_tool():
    specs = [_spec("suggest_replies"), _spec("rename_session")]
    assert [s.name for s in drop_person_only_tools(specs, "manual")] == [
        "suggest_replies",
        "rename_session",
    ]


@pytest.mark.parametrize(
    "origin", ["channel", "trigger", "api", "calling_session", None]
)
def test_other_sessions_lose_only_the_person_only_tools(origin):
    specs = [_spec("suggest_replies"), _spec("rename_session")]
    assert [s.name for s in drop_person_only_tools(specs, origin)] == ["rename_session"]


def test_an_authors_own_tool_with_the_same_name_stays():
    own = CallbackToolSpec(
        name="suggest_replies",
        description="d",
        input_schema={"type": "object"},
        call_ref="tools.my-project.suggest_replies",
    )
    assert drop_person_only_tools([own], "channel") == [own]


ANSWER = {"role": "assistant", "content": "answer"}
NOTE = {"role": "assistant", "content": "work note"}
LATER = {"role": "assistant", "content": "Let me know"}
CALL = {
    "role": "tool",
    "content": "",
    "tool_call_id": "s",
    "tool_name": "mcp__agenta-tools__suggest_replies",
}
RESULT = {"role": "tool", "content": '{"replies": ["a"]}', "tool_call_id": "s"}
WORK = {"role": "tool", "content": "", "tool_call_id": "w", "tool_name": "bash"}
WORK_RESULT = {"role": "tool", "content": "ok", "tool_call_id": "w"}


def _texts(messages: List[dict]) -> List[str]:
    return [m.get("tool_name") or m["content"] for m in messages]


@pytest.mark.parametrize(
    "turn, expected",
    [
        ([ANSWER, CALL, RESULT], ["answer"]),
        # The call is not there for the fold: it returns the last message, as on main.
        ([NOTE, CALL, RESULT, ANSWER], ["answer"]),
        ([ANSWER, CALL, RESULT, LATER], ["Let me know"]),
        ([NOTE, WORK, WORK_RESULT, ANSWER, CALL, RESULT], ["answer"]),
        ([NOTE, WORK, WORK_RESULT], ["work note", "bash", "ok"]),
        ([WORK, WORK_RESULT, CALL, RESULT, LATER], ["Let me know"]),
        ([CALL, RESULT], ["mcp__agenta-tools__suggest_replies", '{"replies": ["a"]}']),
        ([ANSWER], ["answer"]),
    ],
)
def test_a_suggestion_never_ends_the_answer(turn, expected):
    assert _texts(trim_to_trailing_unit(turn)) == expected
