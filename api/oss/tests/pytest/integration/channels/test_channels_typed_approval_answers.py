"""A typed "Approve" names no approval, so it may answer only an approval that was
already open when the person wrote it. Real dispatcher, service and DAO on Postgres."""

import asyncio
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
from oss.src.core.channels.adapters.discord.capabilities import (
    fetch_discord_capabilities,
)
from oss.src.core.channels.adapters.embed.capabilities import fetch_embed_capabilities
from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.adapters.slack.capabilities import fetch_slack_capabilities
from oss.src.core.channels.adapters.teams.capabilities import fetch_teams_capabilities
from oss.src.core.channels.adapters.telegram.capabilities import (
    fetch_telegram_capabilities,
)
from oss.src.core.channels.adapters.whatsapp.capabilities import (
    fetch_whatsapp_capabilities,
)
from oss.src.core.channels.dtos import (
    ChannelAgentCreate,
    ChannelAgentData,
    ChannelAgentFlags,
    ChannelEventKind,
    ChannelEventOrigin,
    ChannelInboxEventCreate,
    ChannelInboxEventData,
    ChannelInboxEventProcessed,
    ChannelPendingChoice,
    ChannelPendingChoiceItem,
    ChannelSpaceKind,
    ChannelThreadCreate,
)
from oss.src.core.channels.service import ChannelsService
from oss.src.core.channels.utils import ChannelKeyGrain
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.tests.pytest.unit.channels.contract.fakes import WellBehavedFakeAdapter
from oss.tests.pytest.utils.sharing import NoopRunAdmission

pytestmark = pytest.mark.integration

CAPABILITIES = {
    "slack": fetch_slack_capabilities,
    "teams": fetch_teams_capabilities,
    "discord": fetch_discord_capabilities,
    "telegram": fetch_telegram_capabilities,
    "whatsapp": fetch_whatsapp_capabilities,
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
        return self

    async def receive(
        self,
        text,
        *,
        kind=ChannelEventKind.MESSAGE,
        sender="U1",
        sent_at=None,
        addressed=False,
    ):
        return await self.dao.record_inbox_event(
            **self.project,
            event=ChannelInboxEventCreate(
                connection_id=self.scope["connection_id"],
                external_id=uuid.uuid4().hex,
                kind=kind,
                origin=ChannelEventOrigin.PUSHED,
                data=ChannelInboxEventData(
                    external_locator=self.locator,
                    space_kind=self.kind,
                    processed=ChannelInboxEventProcessed(
                        content=[{"type": "text", "text": text}],
                        sender={"id": sender},
                        sent_at=sent_at,
                    ),
                    addressed=addressed,
                ),
            ),
        )

    async def second_agent_thread(self):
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
        thread = await self.dao.create_thread(
            **self.project,
            user_id=None,
            thread=ChannelThreadCreate(
                space_id=first.space_id,
                agent_id=agent.id,
                external_key=first.external_key,
                session_id=str(uuid.uuid4()),
                data=first.data,
            ),
        )
        return thread.id

    async def ask(self, interaction_id=None, *, shown=True):
        """What the outbox writes for an approval card, before and after the post."""
        interaction_id = interaction_id or str(uuid.uuid4())
        await self.service.set_pending_choice(
            **self.project,
            thread_id=self.thread_id,
            pending_choice=ChannelPendingChoice(
                choices=[
                    ChannelPendingChoiceItem(
                        label=label, token=f"{interaction_id}:{label.lower()}"
                    )
                    for label in ("Approve", "Deny")
                ],
                posted_at=datetime.now(timezone.utc),
                accepted_at=datetime.now(timezone.utc) if shown else None,
                interaction_id=interaction_id,
            ),
        )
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
    shown_at = (await chat.pending()).accepted_at
    await chat.process(await chat.receive("Approve", sent_at=shown_at))
    assert chat.answers == []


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


async def test_one_event_is_claimed_for_one_request_only(channels_scope):
    chat = await Chat(channels_scope).start()
    event = await chat.receive("Approve")
    claims = await asyncio.gather(
        *(
            chat.service.mark_event_consumed(
                **chat.project, event_id=event.id, answered_interaction_id=request
            )
            for request in ("first", "second")
        )
    )
    assert sorted(claims) == [False, True]


async def test_an_event_claimed_meanwhile_does_not_answer(channels_scope):
    chat = await Chat(channels_scope).start()
    await chat.ask()
    answer = await chat.receive("Approve")
    await chat.service.mark_event_consumed(
        **chat.project, event_id=answer.id, answered_interaction_id="another"
    )
    # the row as this worker read it before the other one claimed it
    await chat.dispatcher.dispatch_event(
        **chat.project, connection_id=chat.scope["connection_id"], event=answer
    )
    assert chat.answers == []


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

    for text in ("Approve", "1"):
        await chat.process(await chat.receive(text))
    assert (chat.answers, chat.turns) == ([], [])

    # a click names its card, also the older one
    click = await chat.receive(f"{first}:approve", kind=ChannelEventKind.ACTION)
    await chat.process(click)
    assert chat.answers == [(first, True)]
    chat.thread_id, second_thread = first_thread, chat.thread_id
    assert await chat.pending() is None

    # one is left, so typed text is clear again
    chat.thread_id = second_thread
    await chat.process(await chat.receive("Deny"))
    assert chat.answers == [(first, True), (second, False)]


async def test_a_click_on_an_old_card_does_not_count(channels_scope):
    chat = await Chat(channels_scope).start()
    first = await chat.ask()
    late = await chat.receive(f"{first}:approve", kind=ChannelEventKind.ACTION)
    await chat.ask()
    await chat.process(late)
    assert chat.answers == []
