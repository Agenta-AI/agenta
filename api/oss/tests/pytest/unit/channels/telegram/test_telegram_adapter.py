"""Unit tests for the Telegram adapter (custom-bot path).

Pure logic (capabilities, signature, mapping, event parsing) needs no network.
The two egress calls run against an httpx.MockTransport that answers the Bot API
shape, so "send" and "edit" are asserted against the request the adapter really
made, not a stub that ignores it.
"""

import json
from uuid import uuid4

import httpx
import pytest

from oss.src.core.channels.adapters.telegram.adapter import TelegramAdapter
from oss.src.core.channels.adapters.telegram.capabilities import (
    fetch_telegram_capabilities,
)
from oss.src.core.channels.adapters.telegram.mapping import (
    classify_space_kind,
    is_addressed,
    render_content,
    routing_token_from_path,
    to_html,
)
from oss.src.core.channels.adapters.telegram.signature import verify_telegram_secret
from oss.src.core.channels.dtos import (
    ChannelConnection,
    ChannelEventKind,
    ChannelRequestContext,
    ChannelSpaceKind,
)
from oss.src.core.channels.types import ChannelSignatureInvalid

BOT_ID = 4242
BOT_USERNAME = "agenta_bot"
WEBHOOK_SECRET = "s3cr3t-token"


def _connection(**data_overrides) -> ChannelConnection:
    data = {
        "bot_token": "123:abc",
        "bot_id": BOT_ID,
        "bot_username": BOT_USERNAME,
        "webhook_secret": WEBHOOK_SECRET,
    }
    data.update(data_overrides)
    return ChannelConnection(
        id=uuid4(),
        slug="telegram-connection",
        channel="telegram",
        external_key=uuid4(),
        data=data,
    )


def _request(body: bytes, *, headers=None, path="/telegram/events/4242/"):
    return ChannelRequestContext(headers=headers or {}, path=path, body=body)


# --- capabilities ------------------------------------------------------------- #


def test_capabilities_declare_no_backfill_and_html():
    caps = fetch_telegram_capabilities()
    assert caps.fill.backfill.supported is False
    assert caps.fill.forwardfill.supported is True
    assert caps.rendering.text.format == "html"
    assert caps.identity.keys["connection"] == ["bot_id"]


# --- signature ---------------------------------------------------------------- #


def test_verify_secret_passes_on_exact_match():
    verify_telegram_secret(
        headers={"x-telegram-bot-api-secret-token": WEBHOOK_SECRET},
        webhook_secret=WEBHOOK_SECRET,
    )


@pytest.mark.parametrize("header", [{}, {"x-telegram-bot-api-secret-token": "wrong"}])
def test_verify_secret_raises_on_missing_or_wrong(header):
    with pytest.raises(ChannelSignatureInvalid):
        verify_telegram_secret(headers=header, webhook_secret=WEBHOOK_SECRET)


# --- mapping ------------------------------------------------------------------ #


def test_routing_token_read_from_the_per_bot_path():
    assert routing_token_from_path("/telegram/events/4242/") == "4242"
    assert routing_token_from_path("/api/channels/telegram/events/99/") == "99"
    assert routing_token_from_path("/slack/events/") is None


def test_classify_space_kind():
    assert (
        classify_space_kind({"chat": {"type": "private"}}) == ChannelSpaceKind.PRIVATE
    )
    assert (
        classify_space_kind({"chat": {"type": "supergroup"}}) == ChannelSpaceKind.GROUP
    )
    # v1 does not separate forum topics; a forum message is a GROUP, so
    # classification and the chat-only thread key stay consistent.
    assert (
        classify_space_kind(
            {"chat": {"type": "supergroup", "is_forum": True}, "message_thread_id": 7}
        )
        == ChannelSpaceKind.GROUP
    )


def test_private_chat_is_always_addressed():
    assert (
        is_addressed(
            {"chat": {"type": "private"}, "text": "hi"},
            space_kind=ChannelSpaceKind.PRIVATE,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is True
    )


def test_group_message_needs_mention_command_or_reply():
    plain = {"chat": {"type": "group"}, "text": "just chatting"}
    assert (
        is_addressed(
            plain,
            space_kind=ChannelSpaceKind.GROUP,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is False
    )

    mention = {
        "chat": {"type": "group"},
        "text": f"@{BOT_USERNAME} help",
        "entities": [{"type": "mention", "offset": 0, "length": len(BOT_USERNAME) + 1}],
    }
    assert (
        is_addressed(
            mention,
            space_kind=ChannelSpaceKind.GROUP,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is True
    )

    command = {
        "chat": {"type": "group"},
        "text": "/start",
        "entities": [{"type": "bot_command", "offset": 0, "length": 6}],
    }
    assert (
        is_addressed(
            command,
            space_kind=ChannelSpaceKind.GROUP,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is True
    )

    reply = {
        "chat": {"type": "group"},
        "text": "yes",
        "reply_to_message": {"from": {"id": BOT_ID}},
    }
    assert (
        is_addressed(
            reply,
            space_kind=ChannelSpaceKind.GROUP,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is True
    )


def test_to_html_escapes_specials():
    assert to_html("a < b & c > d") == "a &lt; b &amp; c &gt; d"


def test_render_content_buttons_become_inline_keyboard():
    content = [
        {"type": "text", "text": "Approve?"},
        {"type": "button", "label": "Approve", "value": "tok-approve"},
        {"type": "button", "label": "Deny", "value": "tok-deny"},
    ]
    text, markup = render_content(content)
    assert text == "Approve?"
    assert markup == {
        "inline_keyboard": [
            [{"text": "Approve", "callback_data": "tok-approve"}],
            [{"text": "Deny", "callback_data": "tok-deny"}],
        ]
    }


def test_render_content_degrades_over_button_max():
    content = [{"type": "text", "text": "Pick"}] + [
        {"type": "button", "label": f"Option {i}", "value": f"v{i}"} for i in range(9)
    ]
    text, markup = render_content(content)
    assert markup is None
    assert "1. Option 0" in text


def test_render_content_degrades_when_callback_too_long():
    content = [
        {"type": "button", "label": "Big", "value": "x" * 65},
    ]
    _text, markup = render_content(content)
    assert markup is None


# --- ingress: locator + signature -------------------------------------------- #


def test_connection_locator_reads_bot_id_from_path():
    adapter = TelegramAdapter()
    locator = adapter.connection_locator(request=_request(b"{}"))
    assert locator == {"bot_id": "4242"}


def test_connection_locator_none_off_a_non_telegram_path():
    adapter = TelegramAdapter()
    assert adapter.connection_locator(request=_request(b"{}", path="/")) is None


@pytest.mark.asyncio
async def test_verify_signature_returns_bot_id():
    adapter = TelegramAdapter()
    request = _request(
        b"{}", headers={"X-Telegram-Bot-Api-Secret-Token": WEBHOOK_SECRET}
    )
    assert await adapter.verify_signature(
        request=request, connection=_connection()
    ) == str(BOT_ID)


@pytest.mark.asyncio
async def test_verify_signature_raises_on_bad_secret():
    adapter = TelegramAdapter()
    request = _request(b"{}", headers={"X-Telegram-Bot-Api-Secret-Token": "nope"})
    with pytest.raises(ChannelSignatureInvalid):
        await adapter.verify_signature(request=request, connection=_connection())


# --- ingress: parse_event ----------------------------------------------------- #


@pytest.mark.asyncio
async def test_parse_event_message_in_a_dm():
    adapter = TelegramAdapter()
    body = json.dumps(
        {
            "update_id": 1,
            "message": {
                "message_id": 10,
                "from": {"id": 555, "is_bot": False},
                "chat": {"id": 999, "type": "private"},
                "text": "hello",
            },
        }
    ).encode()
    event = await adapter.parse_event(body=body, connection=_connection())
    assert event is not None
    assert event.kind == ChannelEventKind.MESSAGE
    assert event.space_kind == ChannelSpaceKind.PRIVATE
    assert event.external_locator == {"chat_id": 999}
    assert event.addressed is True
    assert event.processed.content == [{"type": "text", "text": "hello"}]


@pytest.mark.asyncio
async def test_parse_event_keeps_a_group_title_for_the_destination_list():
    adapter = TelegramAdapter()
    body = json.dumps(
        {
            "update_id": 2,
            "message": {
                "message_id": 11,
                "from": {"id": 555, "is_bot": False},
                "chat": {"id": -100, "type": "supergroup", "title": "Ops"},
                "text": "hello",
            },
        }
    ).encode()
    event = await adapter.parse_event(body=body, connection=_connection())
    assert event.external_locator == {"chat_id": -100, "title": "Ops"}


@pytest.mark.asyncio
async def test_parse_event_records_date_and_message_id():
    from datetime import datetime, timezone

    adapter = TelegramAdapter()
    body = json.dumps(
        {
            "update_id": 3,
            "message": {
                "message_id": 12,
                "reply_to_message": {"message_id": 7},
                "date": 1700000000,
                "from": {"id": 555, "is_bot": False},
                "chat": {"id": 999, "type": "private"},
                "text": "hello",
            },
        }
    ).encode()
    event = await adapter.parse_event(body=body, connection=_connection())
    assert event.processed.message_ref == "12"
    assert event.processed.quoted_ref == "7"
    assert event.processed.sent_at == datetime.fromtimestamp(1700000000, timezone.utc)


_TOPIC = {"message_thread_id": 5, "is_topic_message": True}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fields, quoted_ref",
    [
        ({}, None),
        # a plain message in a forum topic, then a reply in it
        ({**_TOPIC, "reply_to_message": {"message_id": 5}}, None),
        ({**_TOPIC, "reply_to_message": {"message_id": 7}}, "7"),
        # a reply to the first message of a chain, in a group without topics
        ({"message_thread_id": 5, "reply_to_message": {"message_id": 5}}, "5"),
        ({"external_reply": {"message_id": 7}}, "another chat"),
    ],
)
async def test_what_a_message_replies_to(fields, quoted_ref):
    message = {
        "message_id": 12,
        "from": {"id": 555, "is_bot": False},
        "chat": {"id": -100, "type": "supergroup"},
        "text": "approve",
        **fields,
    }
    event = await TelegramAdapter().parse_event(
        body=json.dumps({"update_id": 4, "message": message}).encode(),
        connection=_connection(),
    )
    assert event.processed.quoted_ref == quoted_ref


@pytest.mark.asyncio
async def test_parse_event_skips_the_bots_own_message():
    adapter = TelegramAdapter()
    body = json.dumps(
        {
            "message": {
                "message_id": 11,
                "from": {"id": BOT_ID, "is_bot": True},
                "chat": {"id": 999, "type": "private"},
                "text": "my own echo",
            }
        }
    ).encode()
    assert await adapter.parse_event(body=body, connection=_connection()) is None


@pytest.mark.asyncio
async def test_parse_event_callback_query_is_an_action_and_acks():
    # A callback triggers answerCallbackQuery, so the adapter needs a client.
    adapter, seen = _adapter_with_capture()
    body = json.dumps(
        {
            "callback_query": {
                "id": "cbq-1",
                "from": {"id": 555},
                "data": "tok-approve",
                "message": {
                    "message_id": 10,
                    "chat": {"id": 999, "type": "private"},
                },
            }
        }
    ).encode()
    event = await adapter.parse_event(body=body, connection=_connection())
    assert event is not None
    assert event.kind == ChannelEventKind.ACTION
    assert event.external_id == "cbq:cbq-1"
    assert event.processed.content == [{"type": "text", "text": "tok-approve"}]
    assert event.addressed is True
    # The button press was acknowledged so Telegram clears its spinner.
    ack = next(r for r in seen if r.url.path.endswith("/answerCallbackQuery"))
    assert json.loads(ack.content.decode())["callback_query_id"] == "cbq-1"


@pytest.mark.asyncio
async def test_parse_event_ignores_non_message_updates():
    adapter = TelegramAdapter()
    body = json.dumps({"update_id": 2, "edited_message": {"message_id": 1}}).encode()
    assert await adapter.parse_event(body=body, connection=_connection()) is None


@pytest.mark.asyncio
async def test_a_chat_kick_never_deactivates_the_connection():
    # A my_chat_member kick/leave is a per-chat membership change, not an app
    # uninstall, so it must NOT deactivate the whole bot connection.
    adapter = TelegramAdapter()
    body = json.dumps(
        {"my_chat_member": {"new_chat_member": {"status": "kicked"}}}
    ).encode()
    assert await adapter.detect_deactivation(body=body) is False


# --- egress ------------------------------------------------------------------- #


def _adapter_with_capture():
    """A TelegramAdapter whose httpx client records requests and answers with a
    Bot API ok-shape echo."""

    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        payload = json.loads(request.content.decode() or "{}")
        chat_id = payload.get("chat_id")
        return httpx.Response(
            200,
            json={
                "ok": True,
                "result": {
                    "message_id": 7777,
                    "chat": {"id": chat_id, "type": "private"},
                },
            },
        )

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    return TelegramAdapter(http_client=client), seen


@pytest.mark.asyncio
async def test_post_message_sends_html_and_returns_locator():
    adapter, seen = _adapter_with_capture()
    receipt = await adapter.post_message(
        connection=_connection(),
        locator={"chat_id": 999},
        content=[{"type": "text", "text": "hi <there>"}],
        idempotency_key=uuid4(),
    )
    assert receipt == {"chat_id": 999, "message_id": 7777}
    # A real answer posts a message directly, with no typing action and no edit.
    assert [r.url.path for r in seen] == ["/bot123:abc/sendMessage"]
    body = json.loads(seen[0].content.decode())
    assert body["parse_mode"] == "HTML"
    assert body["text"] == "hi &lt;there&gt;"
    assert body["chat_id"] == 999


@pytest.mark.asyncio
async def test_indicator_content_shows_typing_and_posts_the_placeholder():
    from oss.src.core.channels.render.render import INDICATOR_TEXT

    adapter, seen = _adapter_with_capture()
    receipt = await adapter.post_message(
        connection=_connection(),
        locator={"chat_id": 999},
        # The indicator is identified by its explicit marker, not its text.
        content=[{"type": "text", "text": INDICATOR_TEXT, "indicator": True}],
        idempotency_key=uuid4(),
    )
    # The indicator is the typing action PLUS a real "Thinking…" message the
    # outbox edits as the answer takes shape; the receipt names that message.
    assert receipt == {"chat_id": 999, "message_id": 7777}
    assert [r.url.path for r in seen] == [
        "/bot123:abc/sendChatAction",
        "/bot123:abc/sendMessage",
    ]
    typing = json.loads(seen[0].content.decode())
    assert typing["action"] == "typing"
    assert typing["chat_id"] == 999
    posted = json.loads(seen[1].content.decode())
    assert posted["text"] == INDICATOR_TEXT


@pytest.mark.asyncio
async def test_signal_activity_is_the_typing_action():
    adapter, seen = _adapter_with_capture()
    await adapter.signal_activity(connection=_connection(), locator={"chat_id": 999})
    assert [r.url.path for r in seen] == ["/bot123:abc/sendChatAction"]


@pytest.mark.asyncio
async def test_html_parts_pass_through_and_plain_parts_are_escaped():
    adapter, seen = _adapter_with_capture()
    await adapter.post_message(
        connection=_connection(),
        locator={"chat_id": 999},
        content=[
            {"type": "text", "text": "<b>bold</b> &amp; safe", "format": "html"},
            {"type": "text", "text": "a < b & c", "format": "plain"},
        ],
        idempotency_key=uuid4(),
    )
    sent = json.loads(seen[-1].content.decode())
    assert sent["text"] == "<b>bold</b> &amp; safe\na &lt; b &amp; c"
    assert sent["parse_mode"] == "HTML"


@pytest.mark.asyncio
async def test_edit_message_targets_editmessagetext():
    adapter, seen = _adapter_with_capture()
    receipt = await adapter.edit_message(
        connection=_connection(),
        external_locator={"chat_id": 999, "message_id": 7777},
        content=[{"type": "text", "text": "done"}],
        idempotency_key=uuid4(),
    )
    assert receipt == {"chat_id": 999, "message_id": 7777}
    assert seen[0].url.path == "/bot123:abc/editMessageText"
    body = json.loads(seen[0].content.decode())
    assert body["message_id"] == 7777
    assert body["reply_markup"] == {"inline_keyboard": []}


@pytest.mark.asyncio
async def test_activate_connection_registers_the_webhook(monkeypatch):
    from oss.src.utils.env import env

    monkeypatch.setattr(env.agenta, "api_url", "https://pub.example/api")
    adapter, seen = _adapter_with_capture()
    await adapter.activate_connection(
        connection=_connection(),
        credentials={"bot_token": "123:abc", "webhook_secret": WEBHOOK_SECRET},
    )
    assert seen[0].url.path == "/bot123:abc/setWebhook"
    body = json.loads(seen[0].content.decode())
    assert body["url"] == f"https://pub.example/api/channels/telegram/events/{BOT_ID}/"
    assert body["secret_token"] == WEBHOOK_SECRET
    assert "message" in body["allowed_updates"]
    assert "callback_query" in body["allowed_updates"]


# --- review-fix coverage ------------------------------------------------------ #


def test_render_content_renders_the_approval_card_as_text():
    from oss.src.core.channels.adapters.telegram.mapping import render_content

    content = [
        {
            "type": "card",
            "title": "Approval needed: Write",
            "arguments": {"path": "/x"},
        },
        {"type": "button", "label": "Approve", "value": "approve"},
        {"type": "button", "label": "Deny", "value": "deny"},
    ]
    text, markup = render_content(content)
    assert "Approval needed: Write" in text
    assert "Path: /x" in text
    assert "{" not in text
    assert markup["inline_keyboard"][0][0]["callback_data"] == "approve"


@pytest.mark.asyncio
async def test_answer_equal_to_indicator_text_is_still_posted():
    from oss.src.core.channels.render.render import INDICATOR_TEXT

    adapter, seen = _adapter_with_capture()
    # A real answer whose text equals the indicator text, but WITHOUT the
    # indicator marker, must post a message, not be swallowed as the indicator.
    receipt = await adapter.post_message(
        connection=_connection(),
        locator={"chat_id": 999},
        content=[{"type": "text", "text": INDICATOR_TEXT}],
        idempotency_key=uuid4(),
    )
    assert receipt == {"chat_id": 999, "message_id": 7777}
    assert [r.url.path for r in seen] == ["/bot123:abc/sendMessage"]


@pytest.mark.asyncio
async def test_oversize_content_still_goes_out_in_more_than_one_message():
    # The render layer sizes chunks to max_chars; the adapter's split is only
    # the safety net for content that arrived oversize anyway.
    adapter, seen = _adapter_with_capture()
    raw = "a" * 5000
    await adapter.post_message(
        connection=_connection(),
        locator={"chat_id": 999},
        content=[{"type": "text", "text": raw, "format": "html"}],
        idempotency_key=uuid4(),
    )
    sends = [
        json.loads(r.content.decode())
        for r in seen
        if r.url.path.endswith("/sendMessage")
    ]
    assert len(sends) == 2
    assert "".join(s["text"] for s in sends) == raw


# --- review fixes (CodeRabbit) ------------------------------------------------ #


def test_verify_secret_raises_not_crashes_on_non_ascii_header():
    # A non-ASCII header value made hmac.compare_digest raise TypeError, which
    # skipped the 401 mapping and surfaced as a 500. It must raise the domain
    # error instead.
    with pytest.raises(ChannelSignatureInvalid):
        verify_telegram_secret(
            headers={"x-telegram-bot-api-secret-token": "s3cr3t-töken"},
            webhook_secret=WEBHOOK_SECRET,
        )


def test_group_mention_requires_a_username_boundary():
    # "@agenta_bot" must not be matched inside "@agenta_bot2", which is a
    # different bot's username. A boundary keeps the adapter from answering an
    # unrequested turn.
    other = {
        "chat": {"type": "group"},
        "text": "@agenta_bot2 please help",
        "entities": [{"type": "mention", "offset": 0, "length": len(BOT_USERNAME) + 2}],
    }
    assert (
        is_addressed(
            other,
            space_kind=ChannelSpaceKind.GROUP,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is False
    )
    exact = {"chat": {"type": "group"}, "text": f"hey @{BOT_USERNAME} hello"}
    assert (
        is_addressed(
            exact,
            space_kind=ChannelSpaceKind.GROUP,
            bot_id=BOT_ID,
            bot_username=BOT_USERNAME,
        )
        is True
    )


def _adapter_with_raising_transport():
    """A TelegramAdapter whose client always raises a transport error, to prove
    the best-effort calls swallow httpx failures, not only Bot API errors."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    return TelegramAdapter(http_client=client)


@pytest.mark.asyncio
async def test_send_typing_swallows_a_transport_error():
    adapter = _adapter_with_raising_transport()
    # Must not raise: a timeout on the typing action cannot block the answer.
    await adapter._send_typing(_connection(), {"chat_id": 999})


@pytest.mark.asyncio
async def test_answer_callback_query_swallows_a_transport_error():
    adapter = _adapter_with_raising_transport()
    # Must not raise: a failure here cannot abort routing the button press.
    await adapter.answer_callback_query(
        connection=_connection(), callback_query_id="cbq-1"
    )


@pytest.mark.asyncio
async def test_parse_event_keeps_the_senders_name_and_username():
    adapter, _ = _adapter_with_capture()
    body = json.dumps(
        {
            "update_id": 1,
            "message": {
                "message_id": 5,
                "chat": {"id": 8883745180, "type": "private"},
                "from": {
                    "id": 8883745180,
                    "is_bot": False,
                    "first_name": "Test",
                    "last_name": "User",
                    "username": "testuser",
                },
                "text": "hello",
            },
        }
    ).encode()
    event = await adapter.parse_event(connection=_connection(), body=body)
    assert event.processed.sender == {
        "id": 8883745180,
        "name": "Test User",
        "username": "testuser",
    }


# --- teardown ------------------------------------------------------------------ #


@pytest.mark.asyncio
async def test_revoke_installation_calls_delete_webhook_and_returns_a_notice():
    adapter, seen = _adapter_with_capture()
    notice = await adapter.revoke_installation(connection=_connection())
    assert [r.url.path for r in seen] == ["/bot123:abc/deleteWebhook"]
    assert "removed from Telegram" in notice


@pytest.mark.asyncio
async def test_revoke_installation_swallows_a_bot_api_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"ok": False, "description": "Unauthorized"})

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    adapter = TelegramAdapter(http_client=client)
    # Must not raise: the connection is already archived by the time this
    # runs, so a dead or revoked bot token cannot turn the archive into a
    # failure the caller sees.
    notice = await adapter.revoke_installation(connection=_connection())
    assert "removed from Telegram" in notice


@pytest.mark.asyncio
async def test_revoke_installation_swallows_a_transport_error():
    adapter = _adapter_with_raising_transport()
    notice = await adapter.revoke_installation(connection=_connection())
    assert "removed from Telegram" in notice


def _adapter_answering(handler):
    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    return TelegramAdapter(http_client=client)


@pytest.mark.asyncio
async def test_edit_message_not_modified_is_a_success():
    """#7113: an edit whose text the message already has is not a failure;
    the chat already shows what the edit asked for."""

    def handler(request):
        return httpx.Response(
            400,
            json={
                "ok": False,
                "error_code": 400,
                "description": "Bad Request: message is not modified: specified "
                "new message content and reply markup are exactly the same",
            },
        )

    receipt = await _adapter_answering(handler).edit_message(
        connection=_connection(),
        external_locator={"chat_id": 999, "message_id": 7777},
        content=[{"type": "text", "text": "done"}],
        idempotency_key=uuid4(),
    )
    assert receipt == {"chat_id": 999, "message_id": 7777}


@pytest.mark.asyncio
async def test_edit_message_other_rejections_still_raise():
    def handler(request):
        return httpx.Response(
            400,
            json={"ok": False, "description": "Bad Request: message to edit not found"},
        )

    with pytest.raises(Exception, match="message to edit not found"):
        await _adapter_answering(handler).edit_message(
            connection=_connection(),
            external_locator={"chat_id": 999, "message_id": 7777},
            content=[{"type": "text", "text": "done"}],
            idempotency_key=uuid4(),
        )


@pytest.mark.asyncio
async def test_a_later_chunk_failing_after_an_earlier_one_landed_is_uncertain():
    """The first chunk is in the chat; a retry would post it again."""

    from oss.src.core.channels.types import ChannelDeliveryUncertain

    calls = []

    def handler(request):
        calls.append(request)
        if len(calls) == 1:
            return httpx.Response(
                200,
                json={"ok": True, "result": {"message_id": 1, "chat": {"id": 999}}},
            )
        return httpx.Response(502, text="bad gateway")

    with pytest.raises(ChannelDeliveryUncertain):
        await _adapter_answering(handler).post_message(
            connection=_connection(),
            locator={"chat_id": 999},
            content=[{"type": "text", "text": "word " * 2000}],
            idempotency_key=uuid4(),
        )
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_a_first_chunk_rejection_is_not_uncertain():
    from oss.src.core.channels.types import ChannelDeliveryUncertain

    def handler(request):
        return httpx.Response(
            429, json={"ok": False, "description": "Too Many Requests: retry after 3"}
        )

    with pytest.raises(Exception) as caught:
        await _adapter_answering(handler).post_message(
            connection=_connection(),
            locator={"chat_id": 999},
            content=[{"type": "text", "text": "hi"}],
            idempotency_key=uuid4(),
        )
    assert not isinstance(caught.value, ChannelDeliveryUncertain)
    assert caught.value.status_code == 429


# --- inbound media ------------------------------------------------------------ #


@pytest.mark.asyncio
async def test_parse_event_photo_becomes_a_media_part_after_the_caption():
    adapter = TelegramAdapter()
    body = json.dumps(
        {
            "update_id": 20,
            "message": {
                "message_id": 30,
                "from": {"id": 555, "is_bot": False},
                "chat": {"id": 999, "type": "private"},
                "caption": "the broken part",
                # Largest first: selection is by area, not list order.
                "photo": [
                    {
                        "file_id": "large",
                        "width": 1280,
                        "height": 960,
                        "file_size": 90000,
                    },
                    {"file_id": "small", "width": 90, "height": 67, "file_size": 100},
                ],
            },
        }
    ).encode()
    event = await adapter.parse_event(body=body, connection=_connection())
    assert event.processed.content == [
        {"type": "text", "text": "the broken part"},
        {
            "type": "media",
            "kind": "image",
            "media_id": "large",
            "mime_type": None,
            "filename": None,
        },
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,kind,extra",
    [
        (
            "document",
            "document",
            {"file_name": "invoice.pdf", "mime_type": "application/pdf"},
        ),
        ("voice", "audio", {"mime_type": "audio/ogg"}),
        ("audio", "audio", {"file_name": "song.mp3", "mime_type": "audio/mpeg"}),
        ("video", "video", {"mime_type": "video/mp4"}),
        ("video_note", "video", {}),
    ],
)
async def test_parse_event_files_become_media_parts(field, kind, extra):
    adapter = TelegramAdapter()
    body = json.dumps(
        {
            "update_id": 21,
            "message": {
                "message_id": 31,
                "from": {"id": 555, "is_bot": False},
                "chat": {"id": 999, "type": "private"},
                field: {"file_id": "F1", **extra},
            },
        }
    ).encode()
    event = await adapter.parse_event(body=body, connection=_connection())
    [part] = event.processed.content
    assert part == {
        "type": "media",
        "kind": kind,
        "media_id": "F1",
        "mime_type": extra.get("mime_type"),
        "filename": extra.get("file_name"),
    }


@pytest.mark.asyncio
async def test_fetch_media_resolves_the_path_and_downloads_with_the_bot_token():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/bot123:abc/getFile":
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "result": {"file_path": "voice/file_1.oga", "file_size": 4},
                },
            )
        assert request.url.path == "/file/bot123:abc/voice/file_1.oga"
        return httpx.Response(200, content=b"OggS")

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    adapter = TelegramAdapter(http_client=client)
    data, mime_type = await adapter.fetch_media(
        connection=_connection(),
        media={"media_id": "F1", "mime_type": "audio/ogg"},
    )
    assert data == b"OggS"
    assert mime_type == "audio/ogg"
    assert len(seen) == 2


@pytest.mark.asyncio
async def test_fetch_media_refuses_a_file_larger_than_the_limit():
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/bot123:abc/getFile"
        return httpx.Response(
            200,
            json={"ok": True, "result": {"file_path": "f", "file_size": 99}},
        )

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    adapter = TelegramAdapter(http_client=client)
    fetched = await adapter.fetch_media(
        connection=_connection(), media={"media_id": "F1"}, max_bytes=10
    )
    assert fetched is None


@pytest.mark.asyncio
async def test_a_failed_download_keeps_the_bot_token_out_of_the_error():
    """The download URL holds the bot token, and the dispatcher logs the
    error message. A failed download must not put the token in it."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/bot123:abc/getFile":
            return httpx.Response(
                200,
                json={"ok": True, "result": {"file_path": "voice/f.oga"}},
            )
        return httpx.Response(404, text="Not Found")

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    adapter = TelegramAdapter(http_client=client)
    with pytest.raises(Exception) as caught:
        await adapter.fetch_media(connection=_connection(), media={"media_id": "F1"})
    assert "123:abc" not in str(caught.value)
    assert "123:abc" not in repr(caught.value)
    assert caught.value.status_code == 404


def test_capabilities_declare_file_receive_up_to_the_bot_api_cap():
    capabilities = fetch_telegram_capabilities()
    assert capabilities.rendering.files.receive.supported is True
    assert capabilities.rendering.files.receive.max_bytes == 20 * 1024 * 1024
    assert capabilities.rendering.files.send.supported is False


@pytest.mark.asyncio
async def test_hosted_fetch_media_uses_the_deployment_token(monkeypatch):
    from oss.src.core.channels.adapters.telegram_hosted.adapter import (
        HostedTelegramAdapter,
    )
    from oss.src.utils.env import env as _env

    monkeypatch.setattr(_env.channels.telegram, "bot_token", "999:deploy")
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/bot999:deploy/getFile":
            return httpx.Response(
                200,
                json={"ok": True, "result": {"file_path": "p/f.jpg", "file_size": 3}},
            )
        assert request.url.path == "/file/bot999:deploy/p/f.jpg"
        return httpx.Response(200, content=b"JPG")

    client = httpx.AsyncClient(
        base_url="https://api.telegram.org", transport=httpx.MockTransport(handler)
    )
    adapter = HostedTelegramAdapter(http_client=client)
    data, mime_type = await adapter.fetch_media(
        connection=_connection(), media={"media_id": "F1", "mime_type": "image/jpeg"}
    )
    assert data == b"JPG"
    assert mime_type == "image/jpeg"
    assert len(seen) == 2
