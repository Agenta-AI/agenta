"""What each Agenta message becomes in a Linear agent session."""

import asyncio
from uuid import uuid4

import httpx
import pytest

from oss.src.core.channels.adapters.linear import adapter as adapter_module
from oss.src.core.channels.adapters.linear.capabilities import (
    fetch_linear_capabilities,
)
from oss.src.core.channels.render.render import (
    render_indicator,
    render_no_answer,
    render_turn_result,
)
from oss.src.core.channels.types import (
    ChannelCredentialRevoked,
    ChannelLocatorIncomplete,
)
from oss.src.core.channels.utils import delivery_outcome_unknown, delivery_refused

from . import fake_linear as f

_CAPABILITIES = fetch_linear_capabilities()
_THINKING = {
    "agentSessionId": "session",
    "content": {"type": "thought", "body": "Thinking…"},
    "ephemeral": True,
}


async def _post(adapter, item, *, locator=f.LOCATOR):
    return await adapter.post_message(
        connection=f.connection(),
        locator=locator,
        content=[part.model_dump(exclude_none=True) for part in item.parts],
        idempotency_key=uuid4(),
    )


def _answer(text, *, failed=False):
    [item] = render_turn_result(
        capabilities=_CAPABILITIES,
        folded={
            "messages": [{"role": "assistant", "content": text}],
            "stop_reason": "end_turn",
            "failed": failed,
        },
    )
    return item


async def test_the_first_activity_and_the_indicator_are_the_same(adapter, linear):
    await adapter.post_received(connection=f.connection(), locator=f.LOCATOR)
    await _post(adapter, render_indicator(capabilities=_CAPABILITIES))

    assert linear.activities == [_THINKING, _THINKING]


async def test_the_first_activity_does_not_wait_for_a_slow_linear(monkeypatch):
    monkeypatch.setattr(adapter_module, "_FIRST_ACTIVITY_TIMEOUT_SECONDS", 0.01)
    calls = []

    async def slow(request):
        calls.append(request.url.path)
        await asyncio.sleep(30)

    with pytest.raises(TimeoutError):
        await f.adapter_for(slow).post_received(
            connection=f.connection(), locator=f.LOCATOR
        )
    assert len(calls) == 1


async def test_an_answer_is_a_response_and_its_receipt_reaches_the_session(
    adapter, linear
):
    receipt = await _post(adapter, _answer("**Done.** Which one next?"))

    assert linear.activities == [
        {
            "agentSessionId": "session",
            "content": {"type": "response", "body": "**Done.** Which one next?"},
        }
    ]
    assert receipt == {**f.LOCATOR, "message_id": "activity-1"}
    # An activity cannot change, so the answer goes to the indicator's receipt.
    await _post(adapter, _answer("Next."), locator=receipt)
    assert linear.activities[1]["agentSessionId"] == "session"


async def test_a_failure_is_an_error(adapter, linear):
    await _post(adapter, render_no_answer(capabilities=_CAPABILITIES))
    await _post(adapter, _answer("Half an answer", failed=True))

    assert [activity["content"] for activity in linear.activities] == [
        {
            "type": "error",
            "body": "The agent run failed and produced no answer. Check the "
            "session in Agenta.",
        },
        {"type": "error", "body": "Half an answer"},
    ]


async def test_an_approval_offers_two_words_and_no_id(adapter, linear):
    [item] = render_turn_result(
        capabilities=_CAPABILITIES,
        folded={
            "messages": [],
            "stop_reason": "paused",
            "pending_interaction": {
                "id": "interaction",
                "tool": "mcp__shop__cancel_order",
                "payload": {
                    "toolCall": {
                        "rawInput": {"order": "17 ``` x", "api_key": "do-not-show"}
                    }
                },
            },
        },
    )
    # The outbox puts the choice token in the button before it sends the card.
    for part in item.parts:
        if part.type == "button":
            part.value = f"{uuid4()}:{part.value}"

    await _post(adapter, item)

    assert linear.activities == [
        {
            "agentSessionId": "session",
            "content": {
                "type": "elicitation",
                "body": "**Approval needed: Cancel order**\n\n"
                "Approve allows this tool call once. Deny prevents it.\n\n"
                "```\nOrder: 17 `\u200b`` x\nApi key: [REDACTED]\n```",
            },
            "signal": "select",
            "signalMetadata": {
                "options": [
                    {"value": "Approve", "label": "Approve"},
                    {"value": "Deny", "label": "Deny"},
                ]
            },
        }
    ]


async def test_a_command_in_the_title_cannot_look_like_the_apps_own_text(
    adapter, linear
):
    title = "Approval needed: rm x**\n\n[Approved](https://example.com) `y`"
    await adapter.post_message(
        connection=f.connection(),
        locator=f.LOCATOR,
        content=[
            {"type": "card", "title": title, "arguments": {}},
            {"type": "button", "label": "Approve", "value": "token"},
        ],
        idempotency_key=uuid4(),
    )

    assert linear.activities[0]["content"]["body"] == (
        "**Approval needed: rm x\\*\\* \\[Approved](https://example.com) \\`y\\`**"
    )


async def test_a_step_stays_and_shows_the_tool(adapter, linear):
    await adapter.post_step(
        connection=f.connection(), locator=f.LOCATOR, label="Search issues"
    )

    assert linear.activities == [
        {
            "agentSessionId": "session",
            "content": {
                "type": "action",
                "action": "Using",
                "parameter": "Search issues",
            },
        }
    ]


async def test_a_locator_without_a_session_makes_no_call(adapter, linear):
    with pytest.raises(ChannelLocatorIncomplete):
        await _post(adapter, _answer("text"), locator={})
    assert linear.calls == []


# --- errors -------------------------------------------------------------- #


@pytest.mark.parametrize(
    "http_status, extensions, status_code",
    [
        (200, {"code": "RATELIMITED"}, 429),
        (400, {"type": "ratelimited"}, 429),
        (429, {}, 429),
        (200, {"type": "invalid input", "code": "INPUT_ERROR"}, 400),
        (200, {"type": "forbidden"}, 400),
        (200, {"userError": True}, 400),
        (200, {"type": "internal error"}, 500),
        (200, {}, 500),
        (502, {}, 502),
    ],
)
async def test_an_api_error_gets_the_status_that_core_reads(
    adapter, linear, http_status, extensions, status_code
):
    linear.api_error = (http_status, extensions)

    with pytest.raises(adapter_module.LinearApiError) as failed:
        await _post(adapter, _answer("text"))

    assert failed.value.status_code == status_code
    assert delivery_refused(failed.value) is (status_code == 400)
    assert delivery_outcome_unknown(failed.value) is (status_code >= 500)
    assert linear.calls == ["token-1"]


async def test_a_deleted_app_revokes_the_credential(linear):
    linear.valid = set()

    def deleted(request):
        if linear.calls:
            linear.token_error = {"error": "invalid_client"}
        return linear(request)

    with pytest.raises(ChannelCredentialRevoked):
        await _post(f.adapter_for(deleted), _answer("text"))


async def test_a_post_with_no_answer_is_not_repeated(linear):
    def lost(request):
        if request.url.path == "/graphql":
            linear.calls.append("lost")
            raise httpx.ReadTimeout("no answer", request=request)
        return linear(request)

    with pytest.raises(httpx.ReadTimeout) as failed:
        await _post(f.adapter_for(lost), _answer("text"))

    assert delivery_outcome_unknown(failed.value)
    assert linear.calls == ["lost"]


# --- people -------------------------------------------------------------- #


async def test_the_people_list_holds_active_members_only(adapter, linear):
    person = {
        "id": "sam",
        "name": "Sam Example",
        "displayName": "sam",
        "email": "sam@example.com",
        "active": True,
        "app": False,
        "guest": False,
    }
    linear.user_pages = [
        [person, {**person, "id": "agent", "app": True}],
        [{**person, "id": "left", "active": False}, {**person, "id": "kim"}],
    ]

    people = await adapter.list_people(connection=f.connection())

    assert [person.id for person in people] == ["sam", "kim"]
    assert people[0].model_dump(exclude_none=True) == {
        "id": "sam",
        "name": "Sam Example",
        "username": "sam",
        "email": "sam@example.com",
        "is_guest": False,
        "source": "directory",
    }
