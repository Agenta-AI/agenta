"""Linear's agent session events: whose they are, and what they say."""

import json
from datetime import datetime, timezone

import pytest

from oss.src.core.channels.adapters.linear import adapter as adapter_module
from oss.src.core.channels.dtos import (
    ChannelEventKind,
    ChannelRequestContext,
    ChannelSpaceKind,
)
from oss.src.core.channels.types import ChannelSignatureInvalid

from . import fake_linear as f

_PERSON = {"id": "055193fe-9f2e-4508-8d61-a89b3c2ed3d9", "name": "Sam Example"}


async def _parse(adapter, body):
    return await adapter.parse_event(body=json.dumps(body).encode())


# --- the signature ------------------------------------------------------- #


async def test_a_signed_event_names_its_connection(adapter):
    request = f.signed_request(f.payload("mention"))

    assert adapter.connection_locator(request=request) == {
        "linear_organization_id": f.ORGANIZATION_ID,
        "app_user_id": f.APP_USER_ID,
    }
    assert (
        await adapter.verify_signature(request=request, connection=f.connection())
        == f.APP_USER_ID
    )


async def test_the_signature_covers_the_raw_bytes(adapter):
    raw = b'{ "type":  "AgentSessionEvent" }'

    assert await adapter.verify_signature(
        request=f.signed_request(raw), connection=f.connection()
    )


@pytest.mark.parametrize("signature", [None, "", "0" * 64, "é"])
async def test_a_wrong_signature_is_refused(adapter, signature):
    request = f.signed_request(f.payload("mention"))
    headers = {} if signature is None else {"linear-signature": signature}

    with pytest.raises(ChannelSignatureInvalid):
        await adapter.verify_signature(
            request=ChannelRequestContext(
                headers=headers, path=request.path, body=request.body
            ),
            connection=f.connection(),
        )


async def test_a_changed_body_is_refused(adapter):
    request = f.signed_request(f.payload("mention"))

    with pytest.raises(ChannelSignatureInvalid):
        await adapter.verify_signature(
            request=ChannelRequestContext(
                headers=request.headers, path=request.path, body=request.body + b" "
            ),
            connection=f.connection(),
        )


async def test_another_connections_secret_is_refused_and_logged(adapter, monkeypatch):
    logged = []
    monkeypatch.setattr(
        adapter_module.log, "warning", lambda message, *args: logged.append(args)
    )
    connection = f.connection()

    with pytest.raises(ChannelSignatureInvalid):
        await adapter.verify_signature(
            request=f.signed_request(f.payload("mention"), secret="another secret"),
            connection=connection,
        )

    assert logged == [(connection.id,)]


@pytest.mark.parametrize("stored", ["", "  ", None])
async def test_a_connection_without_a_signing_secret_accepts_nothing(adapter, stored):
    with pytest.raises(ChannelSignatureInvalid):
        await adapter.verify_signature(
            request=f.signed_request(f.payload("mention"), secret=""),
            connection=f.connection(signing_secret=stored),
        )


@pytest.mark.parametrize(
    "body",
    [b"", b"[]", b"not json", b'{"appUserId": "a"}', b'{"a":' * 200_000],
    ids=["empty", "list", "text", "no workspace", "nested too deep"],
)
def test_a_body_that_names_no_app_has_no_locator(adapter, body):
    assert adapter.connection_locator(request=f.signed_request(body)) is None


# --- the events ---------------------------------------------------------- #


@pytest.mark.parametrize("name", ["mention", "delegation"])
async def test_a_new_session_starts_with_linears_prompt(adapter, name):
    body = f.payload(name)
    session_id = body["agentSession"]["id"]

    event = await _parse(adapter, body)

    assert event.external_id == f"created:{session_id}"
    assert event.kind is ChannelEventKind.MESSAGE
    assert event.space_kind is ChannelSpaceKind.PRIVATE
    assert event.addressed is True
    assert event.external_locator == {
        "linear_organization_id": f.ORGANIZATION_ID,
        "agent_session_id": session_id,
        "title": "ENG-12 Fix the login error",
    }
    # The comment is in the prompt already, so nothing is added to it.
    assert event.processed.content == [{"type": "text", "text": body["promptContext"]}]
    assert event.processed.sender == _PERSON
    # The chat in Agenta shows this, and names the session after it.
    assert event.processed.display_content == (
        f"ENG-12 Fix the login error\n{body['agentActivity']['content']['body']}"
    )


async def test_a_session_without_a_prompt_gets_the_issue(adapter):
    body = f.payload("delegation")
    body["promptContext"] = ""

    event = await _parse(adapter, body)

    assert event.processed.content[0]["text"] == (
        "ENG-12 Fix the login error\n\nThe login page shows an error."
    )


async def test_a_retry_has_the_same_id(adapter):
    body, retry = f.payload("mention"), f.payload("mention")
    retry["webhookTimestamp"] += 60_000

    assert (await _parse(adapter, body)).external_id == (
        await _parse(adapter, retry)
    ).external_id


async def test_a_session_that_another_agent_started_is_ignored(adapter):
    body = f.payload("mention")
    body["agentSession"]["creator"] = None

    assert await _parse(adapter, body) is None


async def test_a_follow_up_is_the_persons_own_text(adapter):
    body = f.payload("follow_up")

    event = await _parse(adapter, body)

    assert event.external_id == body["agentActivity"]["id"]
    assert event.external_locator["agent_session_id"] == (body["agentSession"]["id"])
    assert event.processed.content == [
        {"type": "text", "text": "why do you need this?"}
    ]
    assert event.processed.display_content is None
    assert event.processed.sent_at == datetime(
        2026, 12, 30, 17, 38, 1, 74000, tzinfo=timezone.utc
    )


async def test_the_sender_of_a_follow_up_is_the_person_who_wrote_it(adapter):
    body = f.payload("follow_up")
    body["agentActivity"]["user"] = {"id": "another-person", "name": "Kim Example"}

    event = await _parse(adapter, body)

    assert event.processed.sender == {"id": "another-person", "name": "Kim Example"}


async def test_the_stop_signal_is_the_stop_command(adapter):
    body = f.payload("follow_up")
    body["agentActivity"]["signal"] = "stop"
    body["agentActivity"]["content"]["body"] = "stop"

    event = await _parse(adapter, body)

    assert event.processed.content == [{"type": "text", "text": "!stop"}]


async def test_the_status_of_the_session_changes_nothing(adapter):
    body, other = f.payload("follow_up"), f.payload("follow_up")
    other["agentSession"]["status"] = "awaitingInput"

    assert await _parse(adapter, body) == await _parse(adapter, other)


@pytest.mark.parametrize(
    "change", [{"type": "Issue"}, {"action": "updated"}, {"agentSession": None}]
)
async def test_every_other_event_is_ignored(adapter, change):
    assert await _parse(adapter, {**f.payload("mention"), **change}) is None
