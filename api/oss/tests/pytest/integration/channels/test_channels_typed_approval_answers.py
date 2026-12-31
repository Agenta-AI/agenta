"""A typed "Approve" names no approval, so it may answer only an approval that was
already open when the person wrote it. Real dispatcher, service and DAO on Postgres."""

import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
from oss.src.core.channels.adapters.agenta.capabilities import (
    fetch_agenta_capabilities,
)
from oss.src.core.channels.adapters.bridge.adapter import (
    _DEFAULT_CAPABILITIES as BRIDGE_CAPABILITIES,
)
from oss.src.core.channels.adapters.bridge.envelope import (
    MESSAGE_RECEIVED_V1,
    parse_inbound_envelope,
)
from oss.src.core.channels.adapters.discord.capabilities import (
    fetch_discord_capabilities,
)
from oss.src.core.channels.adapters.embed.capabilities import fetch_embed_capabilities
from oss.src.core.channels.adapters.linear.capabilities import (
    fetch_linear_capabilities,
)
from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.adapters.slack.adapter import SlackAdapter
from oss.src.core.channels.adapters.slack.capabilities import fetch_slack_capabilities
from oss.src.core.channels.adapters.teams.capabilities import fetch_teams_capabilities
from oss.src.core.channels.adapters.telegram.capabilities import (
    fetch_telegram_capabilities,
)
from oss.src.core.channels.adapters.whatsapp.capabilities import (
    fetch_whatsapp_capabilities,
)
from oss.src.core.channels.dtos import (
    ChannelAgentAudience,
    ChannelAgentCreate,
    ChannelAgentData,
    ChannelAgentEdit,
    ChannelAgentFlags,
    ChannelDeliveryState,
    ChannelEventKind,
    ChannelEventOrigin,
    ChannelGrantCreate,
    ChannelGrantData,
    ChannelGrantEffect,
    ChannelInboxEventCreate,
    ChannelInboxEventData,
    ChannelInboxEventProcessed,
    ChannelInboxEventQuery,
    ChannelOutboxEventCreate,
    ChannelOutboxEventData,
    ChannelPendingChoice,
    ChannelPendingChoiceItem,
    ChannelSpaceCreate,
    ChannelSpaceKind,
    ChannelThreadCreate,
)
from oss.src.core.channels import service as channels_service
from oss.src.core.channels.service import ChannelsService
from oss.src.core.channels.utils import ChannelKeyGrain
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.dbs.postgres.channels.dbes import (
    ChannelConnectionDBE,
    ChannelThreadDBE,
)
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.tests.pytest.unit.channels.contract.fakes import WellBehavedFakeAdapter
from oss.tests.pytest.utils.sharing import NoopRunAdmission
from sqlalchemy import text

pytestmark = pytest.mark.integration

CAPABILITIES = {
    "slack": fetch_slack_capabilities,
    "teams": fetch_teams_capabilities,
    "discord": fetch_discord_capabilities,
    "telegram": fetch_telegram_capabilities,
    "whatsapp": fetch_whatsapp_capabilities,
    "linear": fetch_linear_capabilities,
    "embed": fetch_embed_capabilities,
    "agenta": fetch_agenta_capabilities,
    # a bridge declares its address fields and its threads on the connection;
    # by default each message is its own conversation, with no open approval
    "bridge": lambda: BRIDGE_CAPABILITIES.model_copy(
        update={
            "conversation": BRIDGE_CAPABILITIES.conversation.model_copy(
                update={
                    "units": [ChannelKeyGrain.THREAD],
                    "default": ChannelKeyGrain.THREAD,
                }
            ),
            "identity": BRIDGE_CAPABILITIES.identity.model_copy(
                update={
                    "keys": {
                        ChannelKeyGrain.SPACE: ["chat_id"],
                        ChannelKeyGrain.THREAD: ["thread_id"],
                    }
                }
            ),
        }
    ),
}


@pytest.fixture
def refusals(monkeypatch):
    """The log lines of refused messages."""
    lines = []

    def info(message, *args, **_):
        if "refused (" in message:
            lines.append(message % args)

    monkeypatch.setattr(channels_service.log, "info", info)
    return lines


class _Adapter(WellBehavedFakeAdapter):
    def __init__(self, capabilities):
        super().__init__()
        self._declared = capabilities

    async def fetch_capabilities(self, *, connection=None):
        return self._declared


class Chat:
    """One conversation of one agent, driven the way the ingress and outbox do."""

    def __init__(self, scope, channel="slack", kind=ChannelSpaceKind.PRIVATE):
        capabilities = CAPABILITIES[channel]()
        self.dao = ChannelsDAO(engine=scope["engine"])
        self.service = ChannelsService(
            channels_dao=self.dao,
            adapter_registry=ChannelAdapterRegistry(
                # the fixture's connection row is a Slack one
                adapters={"slack": _Adapter(capabilities)}
            ),
        )
        self.scope = scope
        self.kind = kind
        self.project = {"project_id": scope["project_id"]}
        keys = capabilities.identity.keys
        self.locator = {
            key: f"{key}-1"
            for grain in (ChannelKeyGrain.SPACE, ChannelKeyGrain.THREAD)
            for key in keys.get(grain) or []
        }
        self.answers = []
        self.turns = []
        self.dispatcher = InboxDispatcher(
            channels_service=self.service,
            run_admission=NoopRunAdmission(),
            invoke_fn=self._turn,
            respond_interaction_fn=self._respond,
        )

    async def _turn(self, **kwargs):
        self.turns.append(kwargs)

    async def _respond(self, *, interaction_id, answer, **kwargs):
        self.answers.append((str(interaction_id), answer["approved"]))

    async def start(self):
        await self.dao.create_agent(
            **self.project,
            user_id=self.scope["user_id"],
            agent=ChannelAgentCreate(
                connection_id=self.scope["connection_id"],
                slug="triage",
                data=ChannelAgentData(
                    references={"workflow_revision": {"id": str(uuid.uuid4())}}
                ),
                flags=ChannelAgentFlags(is_default=True),
            ),
        )
        resolution = await self.service.resolve(
            **self.project,
            connection_id=self.scope["connection_id"],
            event=await self.receive("hello", addressed=True),
        )
        self.thread_id = resolution.thread.id
        self.space_id = resolution.space.id
        return self

    async def receive(
        self,
        text,
        *,
        kind=ChannelEventKind.MESSAGE,
        sender="U1",
        sent_at=None,
        quoted_ref=None,
        external_id=None,
        addressed=False,
    ):
        return await self.dao.record_inbox_event(
            **self.project,
            event=ChannelInboxEventCreate(
                connection_id=self.scope["connection_id"],
                external_id=external_id or uuid.uuid4().hex,
                kind=kind,
                origin=ChannelEventOrigin.PUSHED,
                data=ChannelInboxEventData(
                    external_locator=self.locator,
                    space_kind=self.kind,
                    processed=ChannelInboxEventProcessed(
                        content=[{"type": "text", "text": text}],
                        sender={"id": sender},
                        sent_at=sent_at,
                        quoted_ref=quoted_ref,
                    ),
                    addressed=addressed,
                ),
            ),
        )

    async def post(self, message_id, *, field="message_id"):
        """A message of the agent in the chat, with the platform's receipt."""
        event = await self.dao.record_outbox_event(
            **self.project,
            event=ChannelOutboxEventCreate(
                connection_id=self.scope["connection_id"],
                thread_id=self.thread_id,
                space_id=self.space_id,
                turn_id=uuid.uuid4().hex,
                key=uuid.uuid4(),
                state=ChannelDeliveryState.SENT,
                data=ChannelOutboxEventData(
                    external_locator={
                        field: int(message_id) if field == "message_id" else message_id
                    }
                ),
            ),
        )
        return event.id

    async def other_connection(self, *, project_id=None):
        connection = ChannelConnectionDBE(
            id=uuid.uuid4(),
            project_id=project_id or self.project["project_id"],
            slug=f"second-{uuid.uuid4().hex[:8]}",
            channel="slack",
            external_key=uuid.uuid4(),
            created_by_id=self.scope["user_id"],
            flags={"is_active": True, "is_verified": True},
        )
        async with self.dao.engine.session() as session:
            session.add(connection)
            await session.commit()
            return connection.id

    async def start_new_conversation(self):
        closed = await self.service.close_thread(
            **self.project, user_id=None, thread_id=self.thread_id
        )
        thread = await self.dao.create_thread(
            **self.project,
            user_id=None,
            thread=ChannelThreadCreate(
                space_id=closed.space_id,
                agent_id=closed.agent_id,
                external_key=closed.external_key,
                session_id=str(uuid.uuid4()),
                data=closed.data.model_copy(update={"pending_choice": None}),
            ),
        )
        self.thread_id, self.space_id = thread.id, thread.space_id

    async def second_agent_thread(self, *, connection_id=None, external_key=None):
        """Another agent's open conversation in the same place."""
        agent = await self.dao.create_agent(
            **self.project,
            user_id=self.scope["user_id"],
            agent=ChannelAgentCreate(
                connection_id=self.scope["connection_id"],
                slug="writer",
                data=ChannelAgentData(
                    references={"workflow_revision": {"id": str(uuid.uuid4())}}
                ),
            ),
        )
        [first] = await self.dao.query_threads(**self.project)
        space_id = first.space_id
        if connection_id is not None:
            space = await self.dao.fetch_space(**self.project, space_id=space_id)
            space_id = (
                await self.dao.create_space(
                    **self.project,
                    user_id=self.scope["user_id"],
                    space=ChannelSpaceCreate(
                        connection_id=connection_id,
                        kind=space.kind,
                        external_key=space.external_key,
                        data=space.data,
                    ),
                )
            ).id
        thread = await self.dao.create_thread(
            **self.project,
            user_id=None,
            thread=ChannelThreadCreate(
                space_id=space_id,
                agent_id=agent.id,
                external_key=external_key or first.external_key,
                session_id=str(uuid.uuid4()),
                data=first.data,
            ),
        )
        self.second_thread_id = thread.id
        return thread.id

    async def ask(
        self, interaction_id=None, *, shown=True, outbox_event_id=None, posted_at=None
    ):
        """What the outbox writes for an approval card, before and after the post."""
        interaction_id = interaction_id or str(uuid.uuid4())
        pending_choice = ChannelPendingChoice(
            choices=[
                ChannelPendingChoiceItem(
                    label=label, token=f"{interaction_id}:{label.lower()}"
                )
                for label in ("Approve", "Deny")
            ],
            posted_at=posted_at or datetime.now(timezone.utc),
            interaction_id=interaction_id,
            outbox_event_id=outbox_event_id,
        )
        for in_chat in (False, True) if shown else (False,):
            await self.service.set_pending_choice(
                **self.project,
                thread_id=self.thread_id,
                pending_choice=pending_choice,
                shown=in_chat,
            )
        return interaction_id

    async def other_request_elsewhere(self):
        """An open request in another chat of the same connection."""
        here, there = self.locator, {key: f"{key}-9" for key in self.locator}
        self.locator, current = there, self.thread_id
        resolution = await self.service.resolve(
            **self.project,
            connection_id=self.scope["connection_id"],
            event=await self.receive("hello", addressed=True),
        )
        self.thread_id = resolution.thread.id
        interaction_id = await self.ask()
        self.locator, self.thread_id = here, current
        return interaction_id

    async def pending(self):
        [thread] = [
            thread
            for thread in await self.dao.query_threads(**self.project)
            if thread.id == self.thread_id
        ]
        return thread.data.pending_choice

    async def open_request(self):
        pending = await self.pending()
        return pending.interaction_id if pending else None

    async def process(self, event):
        await self.dispatcher.dispatch(
            **self.project,
            connection_id=self.scope["connection_id"],
            channel="slack",
            external_id=event.external_id,
        )


@pytest.mark.parametrize("channel", CAPABILITIES)
async def test_a_late_answer_does_not_approve_the_next_request(channels_scope, channel):
    chat = await Chat(channels_scope, channel).start()
    await chat.ask()
    late = [await chat.receive(text) for text in ("Approve", "1")]
    # the first request was answered in Agenta, and the run asked again
    second = await chat.ask()
    for event in late:
        await chat.process(event)
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == second

    await chat.process(await chat.receive("Approve"))
    assert chat.answers == [(second, True)]


async def test_a_bridge_that_delivers_late_does_not_answer_the_next_request(
    channels_scope,
):
    """The real bridge parser, with the time that the envelope carries."""
    chat = await Chat(channels_scope, "bridge").start()
    await chat.ask()
    written = datetime.now(timezone.utc)
    second = await chat.ask()
    inbound = parse_inbound_envelope(
        {
            "type": MESSAGE_RECEIVED_V1,
            "id": uuid.uuid4().hex,
            "time": written.isoformat(),
            "data": {
                "space": {"locator": chat.locator, "type": "private"},
                "sender": {"id": "U1"},
                "content": [{"type": "text", "text": "Approve"}],
            },
        }
    )
    event = await chat.receive("Approve", sent_at=inbound.processed.sent_at)
    await chat.process(event)
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == second


async def test_a_message_that_the_platform_sends_again_keeps_its_times(channels_scope):
    """Else a late second copy would look like a new answer."""
    chat = await Chat(channels_scope).start()
    await chat.ask()
    first = await chat.receive("Approve", external_id="same")
    second_request = await chat.ask()
    assert await chat.receive("Approve", external_id="same") is None

    [stored] = await chat.dao.query_inbox_events(
        **chat.project, event=ChannelInboxEventQuery(external_id="same")
    )
    assert stored.written_at == first.written_at
    await chat.process(stored)
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == second_request


async def test_dropped_text_never_answers_on_a_second_run(channels_scope):
    """Two agents wait, the text is dropped, one is answered with a button, and the
    text runs again: only one request is open now."""
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    chat.thread_id = await chat.second_agent_thread()
    second = await chat.ask()
    text = await chat.receive("Approve")
    await chat.process(text)
    await chat.process(
        await chat.receive(f"{first}:approve", kind=ChannelEventKind.ACTION)
    )

    await chat.process(text)
    assert (chat.answers, chat.turns) == ([(first, True)], [])
    assert await chat.open_request() == second


async def test_an_answer_the_platform_delivers_late_does_not_count(channels_scope):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    written = datetime.now(timezone.utc)
    second = await chat.ask()
    await chat.process(await chat.receive("Approve", sent_at=written))
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == second


async def test_a_repeated_answer_approves_only_its_own_request(channels_scope):
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    answer, repeated = await chat.receive("Approve"), await chat.receive("Approve")
    await chat.process(answer)
    second = await chat.ask()
    await chat.process(repeated)
    assert chat.answers == [(first, True)]
    assert await chat.open_request() == second


async def test_an_answer_processed_twice_approves_only_its_own_request(channels_scope):
    """A worker that dies after the answer leaves the message in the queue, and
    another worker takes it when the run may have asked again."""
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    answer = await chat.receive("Approve")
    await chat.process(answer)
    second = await chat.ask()
    await chat.process(answer)
    assert chat.answers == [(first, True)]
    assert await chat.open_request() == second
    assert chat.turns == []


async def test_an_answer_before_the_card_is_in_the_chat_does_not_count(channels_scope):
    chat = await Chat(channels_scope).start()
    request = await chat.ask(shown=False)
    await chat.process(await chat.receive("Approve"))
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == request


async def test_a_late_answer_processed_twice_stays_unused(channels_scope):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    late = await chat.receive("Approve")
    await chat.ask()
    await chat.process(late)
    await chat.process(late)
    assert (chat.answers, chat.turns) == ([], [])


async def test_a_lost_answer_reaches_its_own_request_on_the_second_run(channels_scope):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    answer = await chat.receive("Approve")
    chat.dispatcher._respond_interaction_fn = AsyncMock(side_effect=OSError)
    with pytest.raises(OSError):
        await chat.process(answer)
    chat.dispatcher._respond_interaction_fn = chat._respond
    await chat.process(answer)
    assert chat.answers == [(request, True)]


async def test_the_time_of_the_answer_must_be_later_than_the_card(channels_scope):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    shown_at = (await chat.pending()).shown_at
    await chat.process(await chat.receive("Approve", sent_at=shown_at))
    assert chat.answers == []


@pytest.mark.parametrize("missing", ["sent_at", "created_at"])
async def test_an_answer_without_a_stored_time_does_not_count(channels_scope, missing):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    event = await chat.receive("Approve")
    await chat.dispatcher.dispatch_event(
        **chat.project,
        connection_id=chat.scope["connection_id"],
        event=event.model_copy(update={missing: None}),
    )
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == request
    # used up: the next message of the person does not carry it along
    [stored] = await chat.dao.query_inbox_events(
        **chat.project, event=ChannelInboxEventQuery(external_id=event.external_id)
    )
    assert stored.flags.is_consumed


@pytest.mark.parametrize("shown", [True, False])
async def test_a_later_card_of_a_closed_conversation_makes_text_unclear(
    channels_scope, shown
):
    """`!new` does not stop the run, which can still ask. The send of its card can
    end without a clear result, and the card is in the chat."""
    chat = await Chat(channels_scope).start()
    turn_started = datetime.now(timezone.utc)
    closed = chat.thread_id
    await chat.start_new_conversation()
    current = chat.thread_id
    request = await chat.ask()
    chat.thread_id = closed
    await chat.ask(shown=shown, posted_at=turn_started)

    chat.thread_id = current
    await chat.process(await chat.receive("Approve"))
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == request


@pytest.mark.parametrize("shown", [True, False])
async def test_an_earlier_card_of_a_closed_conversation_changes_nothing(
    channels_scope, shown
):
    chat = await Chat(channels_scope).start()
    await chat.ask(shown=shown)
    await chat.start_new_conversation()
    request = await chat.ask()
    await chat.process(await chat.receive("Approve"))
    assert chat.answers == [(request, True)]


async def test_a_later_card_that_was_answered_no_longer_blocks(channels_scope):
    chat = await Chat(channels_scope).start()
    closed = chat.thread_id
    await chat.start_new_conversation()
    current = chat.thread_id
    request = await chat.ask()
    chat.thread_id = closed
    answered = await chat.ask()
    await chat.service.set_pending_choice(
        **chat.project,
        thread_id=closed,
        pending_choice=None,
        expected_interaction_id=answered,
    )

    chat.thread_id = current
    await chat.process(await chat.receive("Approve"))
    assert chat.answers == [(request, True)]


@pytest.mark.parametrize(
    "kind, thread_ts, counts",
    [
        (ChannelSpaceKind.PRIVATE, None, True),
        (ChannelSpaceKind.PRIVATE, "2000.2", True),  # under the open card
        (ChannelSpaceKind.PRIVATE, "1000.1", False),  # under an older card
        (ChannelSpaceKind.GROUP, "1000.1", True),  # the thread is the conversation
    ],
)
async def test_a_slack_thread_is_a_reply_only_in_a_direct_message(
    channels_scope, kind, thread_ts, counts
):
    """The real Slack parser."""
    chat = await Chat(channels_scope, kind=kind).start()
    card = await chat.post("2000.2", field="ts")
    request = await chat.ask(outbox_event_id=card)
    body = {
        "type": "event_callback",
        "team_id": "T1",
        "event": {
            "type": "message",
            "channel": "D1" if kind is ChannelSpaceKind.PRIVATE else "C1",
            "channel_type": "im" if kind is ChannelSpaceKind.PRIVATE else "channel",
            "user": "U1",
            "text": "Approve",
            "ts": "3000.3",
            **({"thread_ts": thread_ts} if thread_ts else {}),
        },
    }
    inbound = await SlackAdapter().parse_event(body=json.dumps(body).encode())
    await chat.process(
        await chat.receive("Approve", quoted_ref=inbound.processed.quoted_ref)
    )
    assert chat.answers == ([(request, True)] if counts else [])
    assert chat.turns == []


async def test_a_platform_clock_that_is_ahead_does_not_make_an_answer_newer(
    channels_scope,
):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    late = await chat.receive(
        "Approve", sent_at=datetime.now(timezone.utc) + timedelta(hours=1)
    )
    await chat.ask()
    await chat.process(late)
    assert chat.answers == []


async def test_a_card_handled_again_keeps_the_time_it_was_first_shown(channels_scope):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    answer = await chat.receive("Approve")
    await chat.ask(request, shown=False)
    await chat.ask(request)
    await chat.process(answer)
    assert chat.answers == [(request, True)]


async def test_an_answer_processed_twice_opens_no_turn(channels_scope):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    answer = await chat.receive("Approve")
    await chat.process(answer)
    await chat.process(answer)
    assert chat.turns == []


async def test_two_requests_in_a_row_each_take_their_own_answer(channels_scope):
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    await chat.process(await chat.receive("Approve"))
    second = await chat.ask()
    await chat.process(await chat.receive("Deny"))
    assert chat.answers == [(first, True), (second, False)]


async def test_a_late_answer_of_another_person_in_a_group_does_not_count(
    channels_scope,
):
    chat = await Chat(channels_scope, kind=ChannelSpaceKind.GROUP).start()
    await chat.ask()
    late = await chat.receive("approve", sender="U2")
    second = await chat.ask()
    await chat.process(late)
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == second


async def test_typed_text_answers_nothing_while_two_agents_wait(channels_scope):
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    first_thread = chat.thread_id
    chat.thread_id = await chat.second_agent_thread()
    second = await chat.ask()

    for typed in ("Approve", "1"):
        await chat.process(await chat.receive(typed))
    assert (chat.answers, chat.turns) == ([], [])

    # a click names its card, also the older one
    click = await chat.receive(f"{first}:approve", kind=ChannelEventKind.ACTION)
    await chat.process(click)
    assert chat.answers == [(first, True)]
    chat.thread_id, second_thread = first_thread, chat.thread_id
    assert await chat.pending() is None

    # one is left, so new typed text is clear again
    chat.thread_id = second_thread
    await chat.process(await chat.receive("Deny"))
    assert chat.answers == [(first, True), (second, False)]


async def test_text_written_while_two_agents_waited_never_moves_to_the_other(
    channels_scope,
):
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    chat.thread_id = await chat.second_agent_thread()
    second = await chat.ask()
    late = await chat.receive("Approve")
    click = await chat.receive(f"{first}:approve", kind=ChannelEventKind.ACTION)
    await chat.process(click)

    await chat.process(late)
    assert chat.answers == [(first, True)]
    assert await chat.open_request() == second


@pytest.mark.parametrize("place", ["another connection", "one session per message"])
async def test_another_agents_card_in_the_same_thread_counts_wherever_it_is_stored(
    channels_scope, place
):
    """A second Slack app in the channel has its own connection. An agent with one
    session for each message keys its thread row on the message."""
    chat = await Chat(channels_scope, kind=ChannelSpaceKind.TOPIC).start()
    first = await chat.ask()
    first_thread = chat.thread_id
    chat.thread_id = await chat.second_agent_thread(
        connection_id=await chat.other_connection()
        if place == "another connection"
        else None,
        external_key=uuid.uuid4() if place == "one session per message" else None,
    )
    await chat.ask()

    await chat.process(await chat.receive("Approve"))
    assert (chat.answers, chat.turns) == ([], [])

    # in another thread of the channel it does not matter
    chat.thread_id = first_thread
    async with chat.dao.engine.session() as session:
        row = await session.get(
            ChannelThreadDBE, (chat.project["project_id"], chat.second_thread_id)
        )
        locator = {key: "elsewhere" for key in chat.locator}
        row.external_key, row.data = (
            uuid.uuid4(),
            {
                **row.data,
                "external_locator": locator,
            },
        )
        await session.commit()
    await chat.process(await chat.receive("Approve"))
    assert chat.answers == [(first, True)]


async def test_an_empty_thread_field_does_not_hide_the_other_agent(channels_scope):
    """A bridge may send null for the main room."""
    chat = Chat(channels_scope, "bridge", kind=ChannelSpaceKind.TOPIC)
    chat.locator = {**chat.locator, "thread_id": None}
    await chat.start()
    await chat.ask()
    chat.thread_id = await chat.second_agent_thread(external_key=uuid.uuid4())
    await chat.ask()
    await chat.process(await chat.receive("Approve"))
    assert (chat.answers, chat.turns) == ([], [])


@pytest.mark.parametrize("how", ["archived", "switched off"])
async def test_text_written_while_a_second_app_waited_does_not_answer_after_its_removal(
    channels_scope, how
):
    chat = await Chat(channels_scope, kind=ChannelSpaceKind.TOPIC).start()
    request = await chat.ask()
    first_thread = chat.thread_id
    other = await chat.other_connection()
    chat.thread_id = await chat.second_agent_thread(connection_id=other)
    await chat.ask()
    before = await chat.receive("Approve")
    if how == "archived":
        await chat.dao.archive_connection(
            **chat.project, user_id=channels_scope["user_id"], connection_id=other
        )
    else:
        await chat.service.deactivate_connection(**chat.project, connection_id=other)

    chat.thread_id = first_thread
    await chat.process(before)
    assert (chat.answers, chat.turns) == ([], [])
    assert await chat.open_request() == request


async def test_a_request_of_another_project_is_never_read(channels_scope):
    """The same channel, thread and time in two projects."""
    chat = await Chat(channels_scope, kind=ChannelSpaceKind.TOPIC).start()
    request = await chat.ask()
    [thread] = await chat.dao.query_threads(**chat.project)
    space = await chat.dao.fetch_space(**chat.project, space_id=chat.space_id)
    other_project = uuid.uuid4()
    async with chat.dao.engine.session() as session:
        await session.execute(
            text(
                "INSERT INTO projects "
                "(id, project_name, workspace_id, organization_id) "
                "SELECT :other, 'other', workspace_id, organization_id "
                "FROM projects WHERE id = :project_id"
            ),
            {"other": other_project, **chat.project},
        )
        await session.commit()
    try:
        connection_id = await chat.other_connection(project_id=other_project)
        other_space = await chat.dao.create_space(
            project_id=other_project,
            user_id=channels_scope["user_id"],
            space=ChannelSpaceCreate(
                connection_id=connection_id,
                kind=space.kind,
                external_key=space.external_key,
                data=space.data,
            ),
        )
        other_thread = await chat.dao.create_thread(
            project_id=other_project,
            user_id=None,
            thread=ChannelThreadCreate(
                space_id=other_space.id,
                agent_id=uuid.uuid4(),
                external_key=thread.external_key,
                session_id=str(uuid.uuid4()),
                data=thread.data,
            ),
        )

        assert other_thread.data.pending_choice is not None
        assert not await chat.dao.has_other_choice_since(
            **chat.project,
            thread_id=thread.id,
            space=space,
            thread_fields=chat.locator,
            since=datetime.now(timezone.utc),
            shown_after=datetime.now(timezone.utc),
        )

        await chat.process(await chat.receive("Approve"))
        assert chat.answers == [(request, True)]
    finally:
        async with chat.dao.engine.session() as session:
            await session.execute(
                text("DELETE FROM projects WHERE id = :id"), {"id": other_project}
            )
            await session.commit()


async def test_a_reply_answers_only_the_card_it_quotes(channels_scope):
    chat = await Chat(channels_scope, "telegram").start()
    await chat.post("40")
    # `!new`: the old card stays in the chat, and its conversation is closed
    await chat.start_new_conversation()
    await chat.post("41")
    request = await chat.ask(outbox_event_id=await chat.post("42"))

    # the old card, an earlier message, and one that is not the agent's
    for other in ("40", "41", "7"):
        await chat.process(await chat.receive("Approve", quoted_ref=other))
    assert (chat.answers, chat.turns) == ([], [])

    await chat.process(await chat.receive("Approve", quoted_ref="42"))
    assert chat.answers == [(request, True)]


@pytest.mark.parametrize("newer", [False, True])
async def test_a_late_stamp_never_brings_back_an_answered_or_replaced_card(
    channels_scope, newer
):
    chat = await Chat(channels_scope).start()
    old = await chat.ask(shown=False)
    card = await chat.pending()
    current = await chat.ask() if newer else None
    if not newer:
        await chat.service.set_pending_choice(
            **chat.project, thread_id=chat.thread_id, pending_choice=None
        )

    await chat.service.set_pending_choice(
        **chat.project,
        thread_id=chat.thread_id,
        pending_choice=card,
        expected_interaction_id=old,
        shown=True,
    )
    assert await chat.open_request() == current


async def test_text_written_before_a_switch_does_not_answer_the_old_session(
    channels_scope,
):
    """`!use` closes the thread and opens one with the old session's request."""
    chat = await Chat(channels_scope).start()
    old = await chat.ask()
    pending = await chat.pending()
    text = await chat.receive("Approve")
    current = chat.thread_id
    await chat.service.close_thread(**chat.project, user_id=None, thread_id=current)
    [closed] = await chat.dao.query_threads(**chat.project)
    await chat.dao.create_thread(
        **chat.project,
        user_id=None,
        thread=ChannelThreadCreate(
            space_id=closed.space_id,
            agent_id=closed.agent_id,
            external_key=closed.external_key,
            session_id=str(uuid.uuid4()),
            data=closed.data.model_copy(update={"pending_choice": pending}),
        ),
    )
    await chat.process(text)
    assert chat.answers == []

    await chat.process(await chat.receive("Approve"))
    assert chat.answers == [(old, True)]


async def test_a_click_on_an_old_card_does_not_count(channels_scope):
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    late = await chat.receive(f"{first}:approve", kind=ChannelEventKind.ACTION)
    await chat.ask()
    await chat.process(late)
    assert chat.answers == []


@pytest.mark.parametrize("asked_after_new", [False, True])
@pytest.mark.parametrize("channel", ["slack", "telegram", "whatsapp"])
async def test_a_click_answers_its_request_after_new(
    channels_scope, channel, asked_after_new
):
    """`!new` closes the conversation and leaves its run waiting."""
    chat = await Chat(channels_scope, channel).start()
    closed = chat.thread_id
    chat.service.dismiss_approval_choices = AsyncMock()
    if not asked_after_new:
        old = await chat.ask()
    await chat.start_new_conversation()
    current = chat.thread_id
    request = await chat.ask()
    if asked_after_new:
        chat.thread_id = closed
        old = await chat.ask()

    click = await chat.receive(f"{old}:approve", kind=ChannelEventKind.ACTION)
    await chat.process(click)

    # only its own request, on its own card, and no new conversation
    assert (chat.answers, chat.turns) == ([(old, True)], [])
    dismissed = chat.service.dismiss_approval_choices.await_args.kwargs
    assert (dismissed["thread"].id, dismissed["interaction_id"]) == (closed, old)
    assert len(await chat.dao.query_threads(**chat.project)) == 2
    chat.thread_id = current
    assert await chat.open_request() == request
    chat.thread_id = closed
    assert await chat.open_request() is None

    await chat.process(click)  # delivered again
    await chat.process(await chat.receive(f"{old}:deny", kind=ChannelEventKind.ACTION))
    assert (chat.answers, chat.turns) == ([(old, True)], [])


async def test_a_click_reaches_the_agent_that_asked_in_a_closed_conversation(
    channels_scope,
):
    chat = await Chat(channels_scope, kind=ChannelSpaceKind.GROUP).start()
    first_agents = chat.thread_id
    request = await chat.ask()
    chat.thread_id = await chat.second_agent_thread()
    other = await chat.ask()
    await chat.service.close_thread(
        **chat.project, user_id=None, thread_id=chat.thread_id
    )

    await chat.process(
        await chat.receive(f"{other}:deny", kind=ChannelEventKind.ACTION)
    )

    assert chat.answers == [(other, False)]
    chat.thread_id = first_agents
    assert await chat.open_request() == request


async def test_a_person_who_may_not_answer_cannot_click_in_a_closed_conversation(
    channels_scope,
):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    await chat.start_new_conversation()
    [agent] = await chat.dao.query_agents(**chat.project)
    await chat.dao.edit_agent(
        **chat.project,
        user_id=chat.scope["user_id"],
        agent=ChannelAgentEdit(
            id=agent.id,
            slug=agent.slug,
            data=agent.data.model_copy(
                update={"audience": ChannelAgentAudience(senders=["U1"])}
            ),
            flags=agent.flags,
        ),
    )

    for sender, answers in (("U2", []), ("U1", [(request, True)])):
        await chat.process(
            await chat.receive(
                f"{request}:approve", kind=ChannelEventKind.ACTION, sender=sender
            )
        )
        assert chat.answers == answers


async def test_a_click_for_a_deleted_agent_reaches_no_other_agent(
    channels_scope, refusals
):
    chat = await Chat(channels_scope, kind=ChannelSpaceKind.GROUP).start()
    chat.thread_id = await chat.second_agent_thread()
    request = await chat.ask()
    [thread] = [
        thread
        for thread in await chat.dao.query_threads(**chat.project)
        if thread.id == chat.thread_id
    ]
    async with chat.dao.engine.session() as session:
        await session.execute(
            text("DELETE FROM channel_agents WHERE id = :id"), {"id": thread.agent_id}
        )
        await session.commit()

    await chat.process(
        await chat.receive(f"{request}:approve", kind=ChannelEventKind.ACTION)
    )

    assert (chat.answers, chat.turns) == ([], [])
    [line] = refusals
    assert "agent_deleted" in line
    for value in (chat.project["project_id"], "U1", thread.agent_id):
        assert str(value) in line


@pytest.mark.parametrize("typed", [False, True])
async def test_one_answer_closes_a_request_that_use_brought_back(channels_scope, typed):
    """`!use` copies the request, each time it goes back to that conversation."""
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    first = chat.thread_id
    for _ in range(2):
        await chat.start_new_conversation()
        await chat.process(await chat.receive(f"!use:{first}"))
        chat.thread_id = max(
            await chat.dao.query_threads(**chat.project), key=lambda row: row.created_at
        ).id
        assert await chat.open_request() == request
    other = await chat.other_request_elsewhere()

    click = f"{request}:approve"
    await chat.process(
        await chat.receive("Approve")
        if typed
        else await chat.receive(click, kind=ChannelEventKind.ACTION)
    )
    assert chat.answers == [(request, True)]

    held = [
        row.data.pending_choice.interaction_id
        for row in await chat.dao.query_threads(**chat.project)
        if row.data.pending_choice
    ]
    assert held == [other]

    # a second click, also by another person, finds nothing to answer
    await chat.process(
        await chat.receive(click, kind=ChannelEventKind.ACTION, sender="U2")
    )
    assert (chat.answers, chat.turns) == ([(request, True)], [])


async def test_a_click_does_nothing_while_the_agent_is_off(channels_scope, refusals):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    await chat.start_new_conversation()
    [agent] = await chat.dao.query_agents(**chat.project)

    for is_active, answers in ((False, []), (True, [(request, True)])):
        await chat.dao.edit_agent(
            **chat.project,
            user_id=chat.scope["user_id"],
            agent=ChannelAgentEdit(
                id=agent.id,
                slug=agent.slug,
                data=agent.data,
                flags=agent.flags.model_copy(update={"is_active": is_active}),
            ),
        )
        await chat.process(
            await chat.receive(f"{request}:approve", kind=ChannelEventKind.ACTION)
        )
        assert chat.answers == answers

    [line] = refusals
    assert "(off)" in line
    for value in (chat.project["project_id"], "U1", chat.space_id, agent.id):
        assert str(value) in line


async def test_a_click_follows_the_place_rules_of_the_agent_that_asked(
    channels_scope, refusals
):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    [thread] = await chat.dao.query_threads(**chat.project)
    await chat.start_new_conversation()
    await chat.dao.create_grant(
        **chat.project,
        user_id=chat.scope["user_id"],
        grant=ChannelGrantCreate(
            agent_id=thread.agent_id,
            effect=ChannelGrantEffect.DENY,
            space_id=chat.space_id,
            data=ChannelGrantData(),
        ),
    )

    await chat.process(
        await chat.receive(f"{request}:approve", kind=ChannelEventKind.ACTION)
    )

    assert (chat.answers, chat.turns) == ([], [])
    [line] = refusals
    assert "space_off" in line
    for value in (chat.project["project_id"], "U1", chat.space_id, thread.agent_id):
        assert str(value) in line


@pytest.mark.parametrize("value", ["", ":", "approve", ":approve", "unknown:approve"])
async def test_a_click_without_a_known_request_does_nothing(channels_scope, value):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    await chat.start_new_conversation()
    await chat.process(await chat.receive(value, kind=ChannelEventKind.ACTION))
    assert (chat.answers, chat.turns) == ([], [])


async def test_a_click_reaches_no_request_of_another_chat(channels_scope):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    chat.locator = {key: f"{key}-2" for key in chat.locator}
    await chat.process(
        await chat.receive(f"{request}:approve", kind=ChannelEventKind.ACTION)
    )
    assert (chat.answers, chat.turns) == ([], [])


async def test_a_request_is_found_only_in_its_own_project_and_chat(channels_scope):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    here = {
        **chat.project,
        "space_id": chat.space_id,
        "interaction_id": request,
    }

    assert (await chat.dao.fetch_thread_by_interaction(**here)).id == chat.thread_id
    for other in ("project_id", "space_id"):
        assert not await chat.dao.fetch_thread_by_interaction(
            **{**here, other: uuid.uuid4()}
        )

    # `!use` copies an open request to a new thread
    copied = await chat.pending()
    await chat.start_new_conversation()
    await chat.service.set_pending_choice(
        **chat.project, thread_id=chat.thread_id, pending_choice=copied
    )
    assert (await chat.dao.fetch_thread_by_interaction(**here)).id == chat.thread_id


async def test_a_newer_request_does_not_keep_old_copies_open(channels_scope):
    """The continued run can ask again before the answered request is cleared."""
    chat = await Chat(channels_scope).start()
    answered = await chat.ask()
    copied = await chat.pending()
    first = chat.thread_id
    await chat.start_new_conversation()
    await chat.service.set_pending_choice(
        **chat.project, thread_id=chat.thread_id, pending_choice=copied
    )
    newer = await chat.ask()

    await chat.service.set_pending_choice(
        **chat.project,
        thread_id=chat.thread_id,
        pending_choice=None,
        expected_interaction_id=answered,
    )

    assert await chat.open_request() == newer
    chat.thread_id = first
    assert await chat.open_request() is None


async def test_an_answer_clears_nothing_in_another_chat_or_project(channels_scope):
    chat = await Chat(channels_scope).start()
    request = await chat.ask()
    copied = await chat.pending()
    async with chat.dao.engine.session() as session:
        await session.execute(
            text(
                "INSERT INTO projects (id, project_name, workspace_id, organization_id) "
                "SELECT :new, 'other', workspace_id, organization_id "
                "FROM projects WHERE id = :id"
            ),
            {"new": (other_project := uuid.uuid4()), "id": chat.project["project_id"]},
        )
        await session.commit()
    [thread] = await chat.dao.query_threads(**chat.project)
    elsewhere = {}
    for project_id, space_id in (
        (chat.project["project_id"], uuid.uuid4()),
        (other_project, chat.space_id),
    ):
        elsewhere[project_id] = await chat.dao.create_thread(
            project_id=project_id,
            user_id=None,
            thread=ChannelThreadCreate(
                space_id=space_id,
                agent_id=thread.agent_id,
                external_key=uuid.uuid4(),
                session_id=str(uuid.uuid4()),
                data=thread.data.model_copy(update={"pending_choice": copied}),
            ),
        )

    await chat.process(
        await chat.receive(f"{request}:approve", kind=ChannelEventKind.ACTION)
    )

    assert chat.answers == [(request, True)]
    for project_id, other in elsewhere.items():
        [row] = [
            row
            for row in await chat.dao.query_threads(project_id=project_id)
            if row.id == other.id
        ]
        assert row.data.pending_choice.interaction_id == request
