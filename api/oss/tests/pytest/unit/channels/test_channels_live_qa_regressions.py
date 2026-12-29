from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest

from oss.src.core.channels.adapters.telegram.adapter import TelegramAdapter
from oss.src.core.channels.adapters.telegram.capabilities import (
    fetch_telegram_capabilities,
)
from oss.src.core.channels.adapters.telegram.mapping import render_content
from oss.src.core.channels.dtos import ChannelPendingChoice
from oss.src.core.channels.render.render import render_turn_result
from oss.src.core.channels.service import ChannelsService
from oss.src.tasks.asyncio.channels.inbox import ChannelActionFailed, InboxDispatcher
from oss.src.apis.fastapi.channels.ingress import ChannelsIngressRouter
from oss.src.core.channels.telegram_binding import ChatBoundElsewhere
from oss.tests.pytest.utils.sharing import NoopRunAdmission


def card(arguments):
    return render_turn_result(
        capabilities=fetch_telegram_capabilities(),
        folded={
            "stop_reason": "paused",
            "pending_interaction": {
                "id": "approval",
                "tool": "mcp__agenta-tools__discover_tools",
                "payload": {"toolCall": {"rawInput": arguments}},
            },
        },
    )[0]


def test_runtime_raw_input_and_readable_name_reach_telegram():
    item = card({"use_cases": ["find a calculator tool for a synthetic QA check"]})
    text, keyboard = render_content(
        [part.model_dump(exclude_none=True) for part in item.parts]
    )
    assert "Approval needed: Discover tools" in text
    assert "mcp__" not in text
    assert "find a calculator tool for a synthetic QA check" in text
    assert "once" in text and "Deny prevents it" in text
    assert keyboard["inline_keyboard"][0][0]["callback_data"] == "approve"


def test_empty_args_are_not_mistaken_for_missing_args():
    assert card({}).parts[0].arguments == {}


def test_secrets_are_redacted_before_adapter_rendering():
    item = card(
        {"nested": [{"api_key": "private-value", "bot_token": "private-token"}]}
    )
    assert "private-value" not in item.model_dump_json()
    assert "private-token" not in item.model_dump_json()


def test_oversized_escaped_arguments_fit_one_telegram_card():
    item = card({"value": "<&" * 4000})
    text, _ = render_content(
        [part.model_dump(exclude_none=True) for part in item.parts]
    )
    assert len(text) < 4096
    assert "Truncated" in text


@pytest.mark.asyncio
async def test_dismiss_controls_edits_only_keyboard():
    adapter = TelegramAdapter()
    adapter._call = AsyncMock(return_value={"ok": True, "result": True})
    await adapter.dismiss_choices(
        connection=Mock(), external_locator={"chat_id": 1, "message_id": 2}
    )
    assert adapter._call.await_args.args[1:] == (
        "editMessageReplyMarkup",
        {"chat_id": 1, "message_id": 2, "reply_markup": {"inline_keyboard": []}},
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("fail_admission", [False, True])
async def test_controls_are_removed_only_after_admission(fail_admission):
    service = SimpleNamespace(
        set_pending_choice=AsyncMock(),
        dismiss_approval_choices=AsyncMock(),
        mark_event_consumed=AsyncMock(),
    )
    respond = AsyncMock(
        side_effect=RuntimeError("not admitted") if fail_admission else None
    )
    dispatcher = InboxDispatcher(
        run_admission=NoopRunAdmission(),
        channels_service=service,
        respond_interaction_fn=respond,
    )
    dispatcher._invoking_identity = AsyncMock(return_value=(uuid4(), None))
    resolution = SimpleNamespace(
        answered_interaction_id=str(uuid4()),
        resolved_token="deny",
        resolved_choice="Deny",
        thread=SimpleNamespace(id=uuid4()),
        agent=SimpleNamespace(id=uuid4(), created_by_id=uuid4()),
    )
    args = dict(
        project_id=uuid4(),
        connection_id=uuid4(),
        event=SimpleNamespace(
            id=uuid4(),
            data=SimpleNamespace(processed=SimpleNamespace(sender={"id": "42"})),
        ),
        resolution=resolution,
    )
    if fail_admission:
        # the answer may have been admitted, so the task never repeats it
        with pytest.raises(ChannelActionFailed):
            await dispatcher._answer_interaction(**args)
        service.dismiss_approval_choices.assert_not_awaited()
        service.set_pending_choice.assert_not_awaited()
    else:
        await dispatcher._answer_interaction(**args)
        service.dismiss_approval_choices.assert_awaited_once()
        # the decision and the person who clicked reach the card edit
        dismissed = service.dismiss_approval_choices.await_args.kwargs
        assert dismissed["approved"] is False
        assert dismissed["answered_by"] == {"id": "42"}
        assert (
            service.set_pending_choice.await_args.kwargs["expected_interaction_id"]
            == resolution.answered_interaction_id
        )
    # marked before admission, so a failed mark retries with nothing admitted
    service.mark_event_consumed.assert_awaited_once_with(
        project_id=args["project_id"], event_id=args["event"].id
    )


@pytest.mark.asyncio
async def test_ui_failure_does_not_retry_an_admitted_decision():
    service = SimpleNamespace(
        set_pending_choice=AsyncMock(),
        dismiss_approval_choices=AsyncMock(side_effect=httpx.ReadTimeout("timeout")),
        mark_event_consumed=AsyncMock(),
    )
    respond = AsyncMock()
    dispatcher = InboxDispatcher(
        run_admission=NoopRunAdmission(),
        channels_service=service,
        respond_interaction_fn=respond,
    )
    dispatcher._invoking_identity = AsyncMock(return_value=(uuid4(), None))
    resolution = SimpleNamespace(
        answered_interaction_id=str(uuid4()),
        resolved_token="approve",
        resolved_choice="Approve",
        thread=SimpleNamespace(id=uuid4()),
        agent=SimpleNamespace(id=uuid4(), created_by_id=uuid4()),
    )
    await dispatcher._answer_interaction(
        project_id=uuid4(),
        connection_id=uuid4(),
        event=SimpleNamespace(
            id=uuid4(),
            data=SimpleNamespace(processed=SimpleNamespace(sender={"id": "42"})),
        ),
        resolution=resolution,
    )
    respond.assert_awaited_once()
    service.dismiss_approval_choices.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("wrong_card", [False, True])
async def test_cleanup_targets_only_the_answered_cards_stored_receipt(wrong_card):
    interaction = str(uuid4())
    event_id, thread_id, connection_id = uuid4(), uuid4(), uuid4()
    pending = ChannelPendingChoice(
        choices=[],
        posted_at="2026-09-22T00:00:00Z",
        interaction_id=interaction,
        outbox_event_id=event_id,
    )
    event = SimpleNamespace(
        id=event_id,
        thread_id=thread_id,
        connection_id=connection_id,
        data=SimpleNamespace(
            external_locator={"chat_id": 1, "message_id": 2},
            processed={
                "content": [
                    {
                        "type": "button",
                        "value": f"{'new-card' if wrong_card else interaction}:approve",
                    }
                ]
            },
        ),
    )
    adapter = SimpleNamespace(dismiss_choices=AsyncMock())
    service = ChannelsService(channels_dao=Mock(), adapter_registry=Mock())
    service.channels_dao.fetch_outbox_event = AsyncMock(return_value=event)
    service.fetch_connection = AsyncMock(
        return_value=SimpleNamespace(channel="telegram")
    )
    service.adapter_registry.get.return_value = adapter
    await service.dismiss_approval_choices(
        project_id=uuid4(),
        connection_id=connection_id,
        thread=SimpleNamespace(
            id=thread_id, data=SimpleNamespace(pending_choice=pending)
        ),
        interaction_id=interaction,
        approved=True,
        answered_by={"id": "42"},
    )
    assert adapter.dismiss_choices.await_count == (0 if wrong_card else 1)
    if not wrong_card:
        kwargs = adapter.dismiss_choices.await_args.kwargs
        assert kwargs["approved"] is True
        assert kwargs["answered_by"] == {"id": "42"}


@pytest.mark.asyncio
async def test_bound_elsewhere_message_is_not_an_expired_link():
    router = object.__new__(ChannelsIngressRouter)
    router.telegram_binding_service = SimpleNamespace(
        consume_bind_token=AsyncMock(side_effect=ChatBoundElsewhere())
    )
    router._hosted_say = AsyncMock()
    await router._complete_hosted_bind(
        request=Mock(),
        adapter=Mock(),
        token="qa",
        bot_id="1",
        chat_id="2",
        sender_id="2",
    )
    text = router._hosted_say.await_args.args[2]
    assert "another Agenta project" in text
    assert "Disconnect" in text
    assert "not valid" not in text


def test_a_command_title_is_shown_verbatim():
    """Live QA 2026-09-23: Claude's Bash tool titles the call with the command
    itself, and `.capitalize()` lower-cased it, so the card read
    `Ls -la ... "no agent-files found"` for a command that says "No"."""

    command = 'ls -la /data/Agent_Files 2>/dev/null || echo "No agent-files found"'
    item = render_turn_result(
        capabilities=fetch_telegram_capabilities(),
        folded={
            "stop_reason": "paused",
            "pending_interaction": {
                "id": "approval",
                "tool": command,
                "payload": {"toolCall": {"rawInput": {"command": command}}},
            },
        },
    )[0]

    assert item.parts[0].title == f"Approval needed: {command}"


@pytest.mark.asyncio
async def test_a_failed_consumed_mark_admits_nothing():
    """The mark comes first: if it fails, the task retries with the decision
    still unanswered, rather than admitting it and leaving the typed answer
    to reach the agent again as conversation."""
    service = SimpleNamespace(
        set_pending_choice=AsyncMock(),
        dismiss_approval_choices=AsyncMock(),
        mark_event_consumed=AsyncMock(side_effect=httpx.ReadTimeout("timeout")),
    )
    respond = AsyncMock()
    dispatcher = InboxDispatcher(
        run_admission=NoopRunAdmission(),
        channels_service=service,
        respond_interaction_fn=respond,
    )
    dispatcher._invoking_identity = AsyncMock(return_value=(uuid4(), None))
    resolution = SimpleNamespace(
        answered_interaction_id=str(uuid4()),
        resolved_token="approve",
        resolved_choice="Approve",
        thread=SimpleNamespace(id=uuid4()),
        agent=SimpleNamespace(id=uuid4(), created_by_id=uuid4()),
    )

    with pytest.raises(httpx.ReadTimeout):
        await dispatcher._answer_interaction(
            project_id=uuid4(),
            connection_id=uuid4(),
            event=SimpleNamespace(id=uuid4()),
            resolution=resolution,
        )

    respond.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "case, reason",
    [
        ("no_pending", "the thread has no pending choice"),
        ("other_interaction", "the pending choice is for other"),
        ("no_outbox_event", "the pending choice names no outbox event"),
        ("missing_event", "not found"),
        ("other_connection", "belongs to thread"),
        ("no_receipt", "has no receipt"),
        ("no_button", "has no button for it"),
        ("dismissed", None),
    ],
)
async def test_every_approval_cleanup_outcome_is_logged(monkeypatch, case, reason):
    """Live QA 2026-11-17: an answered Discord card kept its buttons and
    nothing in the log said which check stopped the edit."""

    from oss.src.core.channels import service as service_module

    interaction = str(uuid4())
    event_id, thread_id, connection_id = uuid4(), uuid4(), uuid4()
    pending = ChannelPendingChoice(
        choices=[],
        posted_at="2026-11-17T00:00:00Z",
        interaction_id="other" if case == "other_interaction" else interaction,
        outbox_event_id=None if case == "no_outbox_event" else event_id,
    )
    event = SimpleNamespace(
        id=event_id,
        thread_id=thread_id,
        connection_id=uuid4() if case == "other_connection" else connection_id,
        data=SimpleNamespace(
            external_locator=None if case == "no_receipt" else {"message_id": "2"},
            processed={
                "content": []
                if case == "no_button"
                else [{"type": "button", "value": f"{interaction}:approve"}]
            },
        ),
    )
    adapter = SimpleNamespace(dismiss_choices=AsyncMock())
    service = ChannelsService(channels_dao=Mock(), adapter_registry=Mock())
    service.channels_dao.fetch_outbox_event = AsyncMock(
        return_value=None if case == "missing_event" else event
    )
    service.fetch_connection = AsyncMock(
        return_value=SimpleNamespace(channel="discord")
    )
    service.adapter_registry.get.return_value = adapter
    logged = []
    monkeypatch.setattr(
        service_module.log, "info", lambda message, *args: logged.append(message % args)
    )

    await service.dismiss_approval_choices(
        project_id=uuid4(),
        connection_id=connection_id,
        thread=SimpleNamespace(
            id=thread_id,
            data=SimpleNamespace(
                pending_choice=None if case == "no_pending" else pending
            ),
        ),
        interaction_id=interaction,
        approved=True,
    )

    if reason is None:
        adapter.dismiss_choices.assert_awaited_once()
        assert any("approval controls dismissed" in line for line in logged)
    else:
        adapter.dismiss_choices.assert_not_awaited()
        assert any(
            "approval controls not dismissed" in line and reason in line
            for line in logged
        )
