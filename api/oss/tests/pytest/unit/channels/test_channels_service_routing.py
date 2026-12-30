"""Unit tests for `ChannelsService.resolve`/`compose_input`/`open_turn`/
`settle_turn` — the four routing methods that resolve an inbound event to an
agent, space, and thread. No DB: a fake DAO stands in for persistence, and
the contract suite's `WellBehavedFakeAdapter` (read-only import) stands in
for the adapter port so capabilities come from a real declaration shape
rather than a hand-rolled one.
"""

from datetime import datetime, timezone
from uuid import uuid4

from unittest.mock import ANY, AsyncMock, MagicMock

import pytest

from oss.src.core.channels.dtos import (
    ChannelAgent,
    ChannelCapabilities,
    ChannelConversation,
    ChannelAgentCreate,
    ChannelAgentData,
    ChannelAgentFlags,
    ChannelConnection,
    ChannelConnectionFlags,
    ChannelGrant,
    ChannelGrantData,
    ChannelGrantEffect,
    ChannelGrantFlags,
    ChannelInboxEvent,
    ChannelInboxEventData,
    ChannelInboxEventProcessed,
    ChannelInboxTrigger,
    ChannelInboxTriggerFlags,
    ChannelEventKind,
    ChannelEventOrigin,
    ChannelPendingChoice,
    ChannelPendingChoiceItem,
    ChannelPolicy,
    ChannelSessionScope,
    ChannelSpace,
    ChannelSpaceData,
    ChannelSpaceFlags,
    ChannelSpaceKind,
    ChannelThread,
    ChannelThreadData,
    ChannelThreadFlags,
    ChannelTriggerState,
)
from oss.src.core.channels.adapters.slack.capabilities import SLACK_CAPABILITIES
from oss.src.core.channels.service import ChannelsService, _channel_defaults
from oss.src.core.channels.adapters.registry import ChannelAdapterRegistry
from oss.src.core.channels.types import ChannelConnectionNotFound
from oss.src.core.channels.utils import ChannelKeyGrain, compose_external_key

from oss.src.core.channels.dtos import CHANNEL_TRIGGER_NEVER_SENT
from oss.src.core.shared.dtos import Status

from .contract.fakes import WellBehavedFakeAdapter
from .turn_harness import InMemoryChannels, texts


def _without_attribution(content):
    """The turn content minus the "From <who> (...):" parts compose_input
    puts before each message, for tests about the words themselves."""
    return [
        part
        for part in content
        if not (
            part.get("type") == "text" and str(part.get("text", "")).startswith("From ")
        )
    ]


_LOCATOR = {"team": "T1", "channel": "C1", "thread_ts": "1000.1"}


def _make_fake_dao():
    dao = MagicMock()
    dao.fetch_connection = AsyncMock(
        return_value=ChannelConnection(
            id=uuid4(),
            slug="conn-1",
            channel="agenta",
            external_key=uuid4(),
            flags=ChannelConnectionFlags(is_verified=True),
        )
    )
    dao.fetch_space_by_key = AsyncMock(return_value=None)
    dao.get_or_create_space = AsyncMock(side_effect=_default_get_or_create_space)
    dao.fetch_agent_by_slug = AsyncMock(return_value=None)
    dao.fetch_default_grant = AsyncMock(return_value=None)
    dao.fetch_default_agent = AsyncMock(return_value=None)
    dao.fetch_agent = AsyncMock(return_value=None)
    dao.fetch_grant = AsyncMock(return_value=None)
    dao.query_matching_grants = AsyncMock(return_value=[])
    dao.count_grants = AsyncMock(return_value=0)
    dao.fetch_current_thread = AsyncMock(return_value=None)
    dao.fetch_threads_awaiting_choice = AsyncMock(return_value=[])
    dao.fetch_threads_with_choice_since = AsyncMock(return_value=[])
    dao.fetch_active_thread = AsyncMock(return_value=None)
    dao.create_thread = AsyncMock()
    # resolve() attaches the event to its space before any refusal path
    dao.attach_event_to_space = AsyncMock(return_value=None)
    dao.fetch_latest_trigger = AsyncMock(return_value=None)
    dao.query_events_since = AsyncMock(return_value=[])
    dao.record_inbox_trigger = AsyncMock()
    dao.transition_inbox_trigger = AsyncMock()
    return dao


async def _default_get_or_create_space(*, project_id, user_id, space):
    """Mirrors the DAO's real get-or-create: mints a row from the Create DTO
    rather than the test having to pre-build one by hand."""

    from oss.src.core.channels.dtos import ChannelSpace

    return ChannelSpace(
        id=uuid4(),
        connection_id=space.connection_id,
        kind=space.kind,
        external_key=space.external_key,
        data=space.data,
        flags=space.flags,
    )


def _make_service(*, dao, adapter):
    registry = ChannelAdapterRegistry(adapters={"agenta": adapter})

    return ChannelsService(
        channels_dao=dao,
        adapter_registry=registry,
    )


def _make_event(
    *, event_id=None, text="~triage do it", space_kind=None, addressed=None
):
    return ChannelInboxEvent(
        id=event_id or uuid4(),
        connection_id=uuid4(),
        external_id="evt-1",
        kind=ChannelEventKind.MESSAGE,
        origin=ChannelEventOrigin.PUSHED,
        space_id=None,
        created_at=datetime.now(timezone.utc),
        sent_at=datetime.now(timezone.utc),
        data=ChannelInboxEventData(
            external_locator=_LOCATOR,
            processed=ChannelInboxEventProcessed(
                content=[{"type": "text", "text": text}],
                sender={"id": "U1"},
            ),
            space_kind=space_kind,
            addressed=addressed,
        ),
    )


def _make_space(*, capabilities):
    external_key = compose_external_key(capabilities, ChannelKeyGrain.SPACE, _LOCATOR)
    return ChannelSpace(
        id=uuid4(),
        connection_id=uuid4(),
        kind=ChannelSpaceKind.GROUP,
        external_key=external_key,
        data=ChannelSpaceData(external_locator=_LOCATOR),
        flags=ChannelSpaceFlags(is_backfilled=True),
    )


def _make_agent(*, slug="triage", policy=None, flags=None):
    return ChannelAgent(
        id=uuid4(),
        slug=slug,
        connection_id=uuid4(),
        created_by_id=uuid4(),
        data=ChannelAgentData(
            references={"workflow_revision": {"id": str(uuid4())}},
            policy=policy,
        ),
        flags=flags or ChannelAgentFlags(),
    )


class TestResolveRouting:
    async def test_unconfigured_space_is_created_not_refused(self):
        """A never-seen space no longer refuses by itself: get_or_create_space
        is called and addressing still proceeds -- the row's absence stopped
        being what gates permission."""

        dao = _make_fake_dao()
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event()  # "~triage do it" -- has a sigil

        await service.resolve(project_id=uuid4(), connection_id=uuid4(), event=event)

        dao.get_or_create_space.assert_awaited_once()
        dao.fetch_agent_by_slug.assert_awaited_once()

    async def test_kind_allow_admits_a_never_seen_space(self):
        """A kind-level ALLOW grant admits a DM whose space row does not
        exist yet -- no operator pre-created anything."""

        adapter = WellBehavedFakeAdapter()
        agent = _make_agent(slug="triage")

        dao = _make_fake_dao()  # fetch_space_by_key -> None: never seen before
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.query_matching_grants = AsyncMock(
            return_value=[
                ChannelGrant(
                    id=uuid4(),
                    agent_id=agent.id,
                    effect=ChannelGrantEffect.ALLOW,
                    kind=ChannelSpaceKind.PRIVATE,
                    data=ChannelGrantData(),
                )
            ]
        )
        dao.create_thread = AsyncMock(
            return_value=ChannelThread(
                id=uuid4(),
                space_id=uuid4(),
                agent_id=agent.id,
                external_key=uuid4(),
                session_id="sess-1",
                data=ChannelThreadData(),
                flags=ChannelThreadFlags(),
            )
        )

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage hello", space_kind=ChannelSpaceKind.PRIVATE)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == agent.id
        dao.get_or_create_space.assert_awaited_once()
        _, kwargs = dao.query_matching_grants.call_args
        assert kwargs["kind"] == ChannelSpaceKind.PRIVATE

    async def test_kind_deny_on_private_refuses_a_dm(self):
        """The manage panel's "Direct messages" switch, off, is a kind-level
        DENY on private spaces: a DM to the agent is refused."""

        adapter = WellBehavedFakeAdapter()
        agent = _make_agent(slug="triage")

        dao = _make_fake_dao()
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.query_matching_grants = AsyncMock(
            return_value=[
                ChannelGrant(
                    id=uuid4(),
                    agent_id=agent.id,
                    effect=ChannelGrantEffect.DENY,
                    kind=ChannelSpaceKind.PRIVATE,
                    data=ChannelGrantData(),
                )
            ]
        )

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage hello", space_kind=ChannelSpaceKind.PRIVATE)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_called()
        _, kwargs = dao.query_matching_grants.call_args
        assert kwargs["kind"] == ChannelSpaceKind.PRIVATE

    async def test_id_deny_beats_kind_allow_in_resolve(self):
        """A narrow id-scoped DENY refuses even where a broader kind-level
        ALLOW would otherwise admit -- deny wins regardless of specificity."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.query_matching_grants = AsyncMock(
            return_value=[
                ChannelGrant(
                    id=uuid4(),
                    agent_id=agent.id,
                    effect=ChannelGrantEffect.ALLOW,
                    kind=ChannelSpaceKind.GROUP,
                    data=ChannelGrantData(),
                ),
                ChannelGrant(
                    id=uuid4(),
                    agent_id=agent.id,
                    effect=ChannelGrantEffect.DENY,
                    space_id=space.id,
                    data=ChannelGrantData(),
                ),
            ]
        )

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage do the thing")

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_called()

    async def test_no_matching_rule_with_grants_elsewhere_refuses(self):
        """No rule names this space or this kind, and the agent has grants
        for OTHER spaces -- refused, not treated as unrestricted."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.query_matching_grants = AsyncMock(return_value=[])
        dao.count_grants = AsyncMock(return_value=3)  # grants exist, elsewhere

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage do the thing")

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_called()

    async def test_no_sigil_no_default_grant_no_default_agent_returns_none(self):
        """Nobody addressed: sigil absent, no default grant, no default
        agent — resolve() returns None, same as an unconfigured space from
        the caller's point of view."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="no sigil here")

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_called()

    async def test_sigil_resolves_named_agent_and_creates_thread(self):
        """An explicit sigil names one agent; grants unrestricted (zero rows)
        -> resolve() returns a Resolution with that agent and a new thread."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.count_grants = AsyncMock(return_value=0)  # unrestricted

        created_thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(external_locator=_LOCATOR),
            flags=ChannelThreadFlags(),
        )
        dao.create_thread = AsyncMock(return_value=created_thread)

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage do the thing")

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == agent.id
        assert result.space.id == space.id
        assert result.thread.id == created_thread.id
        dao.fetch_agent_by_slug.assert_awaited_once()

    async def test_agent_with_grants_not_among_them_refuses_silently(self):
        """An agent with grants rows, addressed in a space not among them,
        refuses exactly like an unknown agent — resolve() returns None
        either way, and the worker cannot tell the two apart."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.fetch_grant = AsyncMock(return_value=None)  # not granted here
        dao.count_grants = AsyncMock(return_value=3)  # but has grants elsewhere

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage do the thing")

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_called()

    async def test_default_grant_used_when_no_sigil(self):
        """No sigil in the message -> the space's default grant names the
        agent."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="deploy")

        default_grant = ChannelGrant(
            id=uuid4(),
            agent_id=agent.id,
            effect=ChannelGrantEffect.ALLOW,
            space_id=space.id,
            data=ChannelGrantData(),
            flags=ChannelGrantFlags(is_default=True),
        )

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_grant = AsyncMock(return_value=default_grant)
        dao.fetch_agent = AsyncMock(return_value=agent)
        dao.fetch_grant = AsyncMock(return_value=default_grant)
        dao.create_thread = AsyncMock(
            return_value=ChannelThread(
                id=uuid4(),
                space_id=space.id,
                agent_id=agent.id,
                external_key=uuid4(),
                session_id="sess-1",
                data=ChannelThreadData(),
                flags=ChannelThreadFlags(),
            )
        )

        service = _make_service(dao=dao, adapter=adapter)
        # addressed by the platform (an app_mention) with no sigil naming an agent:
        # the default grant picks one. An unaddressed channel message would not
        # open a turn at all -- see TestTriggerGate.
        event = _make_event(text="no sigil, just talk", addressed=True)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == agent.id

    async def test_message_scope_mints_a_fresh_thread_per_event(self):
        """A policy resolving to MESSAGE scope keys the thread on the
        event's own id, not the platform thread key — every message gets
        its own session."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(
            slug="triage",
            policy=ChannelPolicy(session_scope=ChannelSessionScope.MESSAGE),
        )

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.count_grants = AsyncMock(return_value=0)

        created = {}

        async def _create_thread(*, project_id, user_id, thread):
            created["thread"] = thread
            return ChannelThread(
                id=uuid4(),
                space_id=thread.space_id,
                agent_id=thread.agent_id,
                external_key=thread.external_key,
                session_id=thread.session_id,
                data=thread.data,
                flags=thread.flags,
            )

        dao.create_thread = AsyncMock(side_effect=_create_thread)

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage do it")

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert created["thread"].external_key == event.id
        # the lookup runs under the event's own key, so a redelivery of this
        # event finds this thread instead of minting another
        assert dao.fetch_current_thread.call_args.kwargs["external_key"] == event.id

    async def test_message_scope_redelivery_reuses_the_events_own_thread(self):
        """The trigger ledger deduplicates on (thread, event); a redelivered
        event that minted a second thread row would slip past it and run the
        turn twice."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(
            slug="triage",
            policy=ChannelPolicy(session_scope=ChannelSessionScope.MESSAGE),
        )
        event = _make_event(text="~triage do it")
        existing = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=event.id,
            session_id=str(uuid4()),
            data=ChannelThreadData(external_locator={}),
            flags=ChannelThreadFlags(),
        )

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        dao.count_grants = AsyncMock(return_value=0)
        dao.fetch_current_thread = AsyncMock(return_value=existing)

        service = _make_service(dao=dao, adapter=adapter)
        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.thread.id == existing.id
        dao.create_thread.assert_not_called()


def _pending_choice(*pairs):
    return ChannelPendingChoice(
        choices=[ChannelPendingChoiceItem(label=lbl, token=t) for lbl, t in pairs],
        posted_at=datetime.now(timezone.utc),
    )


class TestActionResolution:
    """`resolve()`'s wiring of `resolve_pending_choice` -- a click and a
    numbered reply converging on the identical resolution, and an unresolved
    action being ignored rather than refused. Neither path ever rewrites the
    event each one already logged."""

    async def test_click_and_numbered_reply_resolve_to_the_same_choice(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")
        pending = _pending_choice(("Approve", "approve"), ("Deny", "deny"))
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(),
        )

        for kind, text in (
            (ChannelEventKind.ACTION, "approve"),
            (ChannelEventKind.MESSAGE, "1"),
        ):
            dao = _make_fake_dao()
            dao.fetch_space_by_key = AsyncMock(return_value=space)
            dao.fetch_default_agent = AsyncMock(return_value=agent)
            dao.fetch_current_thread = AsyncMock(return_value=thread)
            dao.count_grants = AsyncMock(return_value=0)

            service = _make_service(dao=dao, adapter=adapter)
            event = _make_event(text=text)
            event.kind = kind

            result = await service.resolve(
                project_id=uuid4(), connection_id=uuid4(), event=event
            )

            assert result is not None
            # both arrivals converge on the same choice -- its label, which
            # is the agent's own words, not the internal token
            assert result.resolved_choice == "Approve"
            dao.create_thread.assert_not_called()

    async def test_resolving_a_pending_choice_never_mutates_the_logged_event(self):
        """The point of this package: the row stays exactly what arrived.
        A click keeps its own kind and token content; a numbered reply keeps
        `MESSAGE` and the literal `"1"` it was sent as."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")
        pending = _pending_choice(("Approve", "approve"), ("Deny", "deny"))
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(),
        )

        for kind, text in (
            (ChannelEventKind.ACTION, "approve"),
            (ChannelEventKind.MESSAGE, "1"),
        ):
            dao = _make_fake_dao()
            dao.fetch_space_by_key = AsyncMock(return_value=space)
            dao.fetch_default_agent = AsyncMock(return_value=agent)
            dao.fetch_current_thread = AsyncMock(return_value=thread)
            dao.count_grants = AsyncMock(return_value=0)

            service = _make_service(dao=dao, adapter=adapter)
            event = _make_event(text=text)
            event.kind = kind
            before = event.model_dump(mode="json")

            result = await service.resolve(
                project_id=uuid4(), connection_id=uuid4(), event=event
            )

            assert result is not None
            assert event.model_dump(mode="json") == before
            assert event.kind == kind
            assert event.data.processed.content == [{"type": "text", "text": text}]

    async def test_unknown_action_token_is_ignored_not_refused(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")
        pending = _pending_choice(("Approve", "approve"), ("Deny", "deny"))
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(),
        )

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_current_thread = AsyncMock(return_value=thread)
        dao.count_grants = AsyncMock(return_value=0)

        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="tok_bogus")
        event.kind = ChannelEventKind.ACTION

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_called()

    @pytest.mark.parametrize("candidate", ["approve", "old:approve", "1", "Approve"])
    async def test_a_token_from_a_superseded_choice_is_ignored(self, candidate):
        """A newer choice already replaced the thread's pending_choice
        field wholesale -- the old token from an hour-old question is
        simply absent from it now, and this must not answer anything."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")
        current_pending = _pending_choice(
            ("Approve", "new:approve"), ("Deny", "new:deny")
        )
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(pending_choice=current_pending),
            flags=ChannelThreadFlags(),
        )

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_current_thread = AsyncMock(return_value=thread)
        dao.count_grants = AsyncMock(return_value=0)

        service = _make_service(dao=dao, adapter=adapter)
        # ACTION callbacks cannot fall back to a label or numbered text answer.
        event = _make_event(text=candidate)
        event.kind = ChannelEventKind.ACTION

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None

    async def test_a_message_that_fails_to_match_stays_an_ordinary_message(self):
        """kind stays MESSAGE when there is nothing to resolve against --
        unlike a click, plain text is only ever an answer attempt when it
        actually matches, never ignored outright."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")
        pending = _pending_choice(("Approve", "approve"), ("Deny", "deny"))
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(),
        )

        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_current_thread = AsyncMock(return_value=thread)
        dao.count_grants = AsyncMock(return_value=0)

        service = _make_service(dao=dao, adapter=adapter)
        # addressed: an unaddressed miss opens no turn at all (see TestTriggerGate)
        event = _make_event(text="what time is the meeting", addressed=True)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.resolved_choice is None


class TestComposeInput:
    async def _make_resolution(
        self, *, forwardfill, dao, capabilities, resolved_choice=None
    ):
        space = _make_space(capabilities=capabilities)
        agent = _make_agent()
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            # keyed the way resolve() keys a real thread: from the locator
            external_key=compose_external_key(
                capabilities, ChannelKeyGrain.THREAD, _LOCATOR
            ),
            session_id="sess-1",
            data=ChannelThreadData(),
            flags=ChannelThreadFlags(),
        )
        from oss.src.core.channels.dtos import (
            ChannelEffectivePolicy,
            ChannelPolicyLevel,
            ChannelTriggerKind,
        )

        policy = ChannelEffectivePolicy(
            triggers={ChannelTriggerKind.MENTION},
            session_scope=ChannelSessionScope.THREAD,
            backfill=True,
            forwardfill=forwardfill,
            decided_by={
                "triggers": ChannelPolicyLevel.CHANNEL,
                "session_scope": ChannelPolicyLevel.CHANNEL,
                "backfill": ChannelPolicyLevel.CHANNEL,
                "forwardfill": ChannelPolicyLevel.CHANNEL,
            },
        )
        from oss.src.core.channels.dtos import ChannelResolution

        return ChannelResolution(
            space=space,
            agent=agent,
            thread=thread,
            policy=policy,
            resolved_choice=resolved_choice,
        )

    async def test_no_trigger_yet_reads_whole_log(self):
        """No trigger row yet reads as "from the beginning" — after_event_id
        is None."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        dao = _make_fake_dao()
        service = _make_service(dao=dao, adapter=adapter)

        resolution = await self._make_resolution(
            forwardfill=True, dao=dao, capabilities=capabilities
        )
        event = _make_event()
        dao.query_events_since = AsyncMock(
            return_value=[
                ChannelInboxEvent(
                    id=event.id,
                    connection_id=event.connection_id,
                    external_id="evt-1",
                    kind=ChannelEventKind.MESSAGE,
                    origin=ChannelEventOrigin.PUSHED,
                    space_id=resolution.space.id,
                    data=event.data,
                )
            ]
        )

        await service.compose_input(
            project_id=uuid4(), resolution=resolution, event_id=event.id
        )

        _, kwargs = dao.query_events_since.call_args
        assert kwargs["after_event_id"] is None

    async def test_forwardfill_off_returns_addressing_event_alone(self):
        """Forwardfill off: the turn takes only the addressing event, even
        though the log holds more (the read is skipped, not the write)."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        dao = _make_fake_dao()
        service = _make_service(dao=dao, adapter=adapter)

        resolution = await self._make_resolution(
            forwardfill=False, dao=dao, capabilities=capabilities
        )
        addressing_event = _make_event()
        older_event = _make_event()

        dao.query_events_since = AsyncMock(
            return_value=[
                ChannelInboxEvent(
                    id=older_event.id,
                    connection_id=older_event.connection_id,
                    external_id="evt-older",
                    kind=ChannelEventKind.MESSAGE,
                    origin=ChannelEventOrigin.PUSHED,
                    space_id=resolution.space.id,
                    data=ChannelInboxEventData(
                        external_locator=_LOCATOR,
                        processed=ChannelInboxEventProcessed(
                            content=[{"type": "text", "text": "older, unread"}],
                            sender={"id": "U1"},
                        ),
                    ),
                ),
                ChannelInboxEvent(
                    id=addressing_event.id,
                    connection_id=addressing_event.connection_id,
                    external_id="evt-addr",
                    kind=ChannelEventKind.MESSAGE,
                    origin=ChannelEventOrigin.PUSHED,
                    space_id=resolution.space.id,
                    data=addressing_event.data,
                ),
            ]
        )

        turn_input = await service.compose_input(
            project_id=uuid4(),
            resolution=resolution,
            event_id=addressing_event.id,
        )

        assert (
            _without_attribution(turn_input.content)
            == addressing_event.data.processed.content
        )

    async def test_resolved_choice_reaches_the_agent_without_touching_the_log(self):
        """The seam this package moved: `resolve()` no longer rewrites the
        addressing event, so `compose_input` substitutes the resolved label
        into the turn -- but only for the addressing event. A forwardfilled
        neighbour still carries its own, untouched content."""

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        dao = _make_fake_dao()
        service = _make_service(dao=dao, adapter=adapter)

        resolution = await self._make_resolution(
            forwardfill=True,
            dao=dao,
            capabilities=capabilities,
            resolved_choice="Approve",
        )
        neighbour_event = _make_event(text="hey")
        addressing_event = _make_event(text="1")

        stored_addressing_content = list(addressing_event.data.processed.content)

        dao.query_events_since = AsyncMock(
            return_value=[
                ChannelInboxEvent(
                    id=neighbour_event.id,
                    connection_id=neighbour_event.connection_id,
                    external_id="evt-neighbour",
                    kind=ChannelEventKind.MESSAGE,
                    origin=ChannelEventOrigin.PUSHED,
                    space_id=resolution.space.id,
                    data=neighbour_event.data,
                ),
                ChannelInboxEvent(
                    id=addressing_event.id,
                    connection_id=addressing_event.connection_id,
                    external_id="evt-addr",
                    kind=ChannelEventKind.MESSAGE,
                    origin=ChannelEventOrigin.PUSHED,
                    space_id=resolution.space.id,
                    data=addressing_event.data,
                ),
            ]
        )

        turn_input = await service.compose_input(
            project_id=uuid4(),
            resolution=resolution,
            event_id=addressing_event.id,
        )

        assert _without_attribution(turn_input.content) == [
            {"type": "text", "text": "hey"},
            {"type": "text", "text": "Approve"},
        ]
        # the logged row itself, as returned by the DAO, was never rewritten
        assert addressing_event.data.processed.content == stored_addressing_content


class TestOpenTurnAndSettleTurn:
    async def test_open_turn_writes_started_row(self):
        dao = _make_fake_dao()
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)

        thread_id = uuid4()
        event_id = uuid4()

        written = ChannelInboxTrigger(
            id=uuid4(),
            thread_id=thread_id,
            event_id=event_id,
            turn_id="turn-1",
            state=ChannelTriggerState.STARTED,
            flags=ChannelInboxTriggerFlags(),
        )
        dao.record_inbox_trigger = AsyncMock(return_value=written)

        from oss.src.core.channels.dtos import (
            ChannelEffectivePolicy,
            ChannelPolicyLevel,
            ChannelResolution,
            ChannelTriggerKind,
        )

        resolution = ChannelResolution(
            space=_make_space(capabilities=await adapter.fetch_capabilities()),
            agent=_make_agent(),
            thread=ChannelThread(
                id=thread_id,
                space_id=uuid4(),
                agent_id=uuid4(),
                external_key=uuid4(),
                session_id="sess-1",
                data=ChannelThreadData(),
                flags=ChannelThreadFlags(),
            ),
            policy=ChannelEffectivePolicy(
                triggers={ChannelTriggerKind.MENTION},
                session_scope=ChannelSessionScope.THREAD,
                backfill=True,
                forwardfill=True,
                decided_by={
                    "triggers": ChannelPolicyLevel.CHANNEL,
                    "session_scope": ChannelPolicyLevel.CHANNEL,
                    "backfill": ChannelPolicyLevel.CHANNEL,
                    "forwardfill": ChannelPolicyLevel.CHANNEL,
                },
            ),
        )

        result = await service.open_turn(
            project_id=uuid4(),
            resolution=resolution,
            turn_id="turn-1",
            event_id=event_id,
        )

        assert result is written
        _, kwargs = dao.record_inbox_trigger.call_args
        assert kwargs["trigger"].state == ChannelTriggerState.STARTED
        assert kwargs["trigger"].event_id == event_id
        assert kwargs["trigger"].thread_id == thread_id
        assert kwargs["trigger"].turn_id == "turn-1"

    async def test_open_turn_returns_none_on_concurrent_claim_loss(self):
        """Two workers racing the same addressing collide on
        `(thread_id, event_id)`; the DAO's `ON CONFLICT DO NOTHING` returns
        None and `open_turn` propagates it unchanged."""

        dao = _make_fake_dao()
        dao.record_inbox_trigger = AsyncMock(return_value=None)
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)

        from oss.src.core.channels.dtos import (
            ChannelEffectivePolicy,
            ChannelPolicyLevel,
            ChannelResolution,
            ChannelTriggerKind,
        )

        resolution = ChannelResolution(
            space=_make_space(capabilities=await adapter.fetch_capabilities()),
            agent=_make_agent(),
            thread=ChannelThread(
                id=uuid4(),
                space_id=uuid4(),
                agent_id=uuid4(),
                external_key=uuid4(),
                session_id="sess-1",
                data=ChannelThreadData(),
                flags=ChannelThreadFlags(),
            ),
            policy=ChannelEffectivePolicy(
                triggers={ChannelTriggerKind.MENTION},
                session_scope=ChannelSessionScope.THREAD,
                backfill=True,
                forwardfill=True,
                decided_by={
                    "triggers": ChannelPolicyLevel.CHANNEL,
                    "session_scope": ChannelPolicyLevel.CHANNEL,
                    "backfill": ChannelPolicyLevel.CHANNEL,
                    "forwardfill": ChannelPolicyLevel.CHANNEL,
                },
            ),
        )

        result = await service.open_turn(
            project_id=uuid4(),
            resolution=resolution,
            turn_id="turn-1",
            event_id=uuid4(),
        )

        assert result is None

    async def test_settle_turn_transitions_in_place(self):
        dao = _make_fake_dao()
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)

        trigger_id = uuid4()
        await service.settle_turn(
            project_id=uuid4(),
            trigger_id=trigger_id,
            state=ChannelTriggerState.SETTLED,
        )

        dao.transition_inbox_trigger.assert_awaited_once()
        _, kwargs = dao.transition_inbox_trigger.call_args
        assert kwargs["trigger_id"] == trigger_id
        assert kwargs["state"] == ChannelTriggerState.SETTLED


class TestBridgeChannelKey:
    """`bridge` is a plain channel key now, not a `ConnectionProviderKind`
    member — a third party cannot add a member to a Python enum, which is
    why every bridge shares this one string instead."""

    def test_bridge_channel_connection_constructs_with_a_plain_string_channel(self):
        connection = ChannelConnection(
            id=uuid4(),
            slug="acme-wecom",
            channel="bridge",
            external_key=uuid4(),
        )

        assert connection.channel == "bridge"

    async def test_bridge_connection_resolves_through_the_real_adapter_registry(self):
        adapter = WellBehavedFakeAdapter()
        registry = ChannelAdapterRegistry(adapters={"bridge": adapter})

        connection = ChannelConnection(
            id=uuid4(),
            slug="acme-wecom",
            channel="bridge",
            external_key=uuid4(),
        )

        resolved = registry.get(connection.channel)

        assert resolved is adapter

    def test_bridge_is_no_longer_a_connection_provider_kind_member(self):
        """The gateway's own connections enum returns to the two it
        actually has -- composio and agenta -- confirming bridge/slack were
        removed rather than merely unused."""

        from oss.src.core.gateway.connections.dtos import ConnectionProviderKind

        assert {member.value for member in ConnectionProviderKind} == {
            "composio",
            "agenta",
        }


class TestConnectionReadsStayOnChannelConnections:
    """The merge point's own regression guard: every connection read in the
    domain must resolve through `channels_dao.fetch_connection`
    (`channel_connections`), never a gateway connections service."""

    async def test_channels_service_carries_no_gateway_connections_attribute(self):
        dao = _make_fake_dao()
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)

        assert not hasattr(service, "connections_service")

    async def test_a_row_missing_from_channel_connections_is_not_found(self):
        """A miss in the DAO's own `fetch_connection` must surface as
        `ChannelConnectionNotFound` -- if the read instead fell through to a
        gateway connection service, this miss would go unnoticed."""

        dao = _make_fake_dao()
        dao.fetch_connection = AsyncMock(return_value=None)
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)

        connection_id = uuid4()
        with pytest.raises(ChannelConnectionNotFound):
            await service.create_agent(
                project_id=uuid4(),
                user_id=uuid4(),
                guard_user_id=None,
                agent=ChannelAgentCreate(
                    slug="triage",
                    connection_id=connection_id,
                    data=ChannelAgentData(
                        references={"workflow_revision": {"id": str(uuid4())}}
                    ),
                ),
            )

        dao.fetch_connection.assert_awaited_once()
        _, kwargs = dao.fetch_connection.call_args
        assert kwargs["connection_id"] == connection_id


class TestChannelDefaultsGrainToScope:
    """A platform with no threads must not be handed a grain the scope
    vocabulary has no member for."""

    @staticmethod
    def _capabilities(default_grain):
        return ChannelCapabilities(
            channel="fake",
            conversation=ChannelConversation(
                units=[default_grain], default=default_grain
            ),
        )

    def test_a_thread_grain_becomes_the_thread_scope(self):
        defaults = _channel_defaults(self._capabilities(ChannelKeyGrain.THREAD))

        assert defaults.session_scope is ChannelSessionScope.THREAD

    def test_a_space_grain_degrades_to_the_message_scope(self):
        defaults = _channel_defaults(self._capabilities(ChannelKeyGrain.SPACE))

        assert defaults.session_scope is ChannelSessionScope.MESSAGE

    def test_a_connection_grain_degrades_to_the_message_scope(self):
        defaults = _channel_defaults(self._capabilities(ChannelKeyGrain.CONNECTION))

        assert defaults.session_scope is ChannelSessionScope.MESSAGE


class TestLifecycleRefusals:
    """Every switched-off row refuses exactly like an absent one: `None`, with
    no way for a sender to tell which of the two it hit."""

    async def test_inactive_connection_refuses_before_provisioning_a_space(self):
        dao = _make_fake_dao()
        dao.fetch_connection = AsyncMock(
            return_value=ChannelConnection(
                id=uuid4(),
                slug="conn-1",
                channel="agenta",
                external_key=uuid4(),
                flags=ChannelConnectionFlags(is_active=False, is_verified=True),
            )
        )
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=_make_event()
        )

        assert result is None
        dao.get_or_create_space.assert_not_awaited()

    async def test_unverified_connection_refuses(self):
        dao = _make_fake_dao()
        dao.fetch_connection = AsyncMock(
            return_value=ChannelConnection(
                id=uuid4(),
                slug="conn-1",
                channel="agenta",
                external_key=uuid4(),
                flags=ChannelConnectionFlags(is_verified=False),
            )
        )
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=_make_event()
        )

        assert result is None
        dao.get_or_create_space.assert_not_awaited()

    async def test_inactive_space_refuses(self):
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(
            return_value=ChannelSpace(
                id=uuid4(),
                connection_id=uuid4(),
                kind=ChannelSpaceKind.TOPIC,
                external_key=uuid4(),
                data=ChannelSpaceData(external_locator=_LOCATOR),
                flags=ChannelSpaceFlags(is_active=False),
            )
        )
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=_make_event()
        )

        assert result is None
        # stored for later context, never answered
        dao.attach_event_to_space.assert_awaited_once()
        dao.create_thread.assert_not_awaited()

    async def test_inactive_agent_refuses_like_an_absent_one(self):
        agent = _make_agent(slug="triage", flags=ChannelAgentFlags(is_active=False))
        dao = _make_fake_dao()
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=_make_event()
        )

        assert result is None
        # refused before any grant is consulted: the agent is gone, not denied
        dao.query_matching_grants.assert_not_awaited()

    async def test_archived_connection_refuses(self):
        dao = _make_fake_dao()
        dao.fetch_connection = AsyncMock(
            return_value=ChannelConnection(
                id=uuid4(),
                slug="conn-1",
                channel="agenta",
                external_key=uuid4(),
                deleted_at=datetime.now(timezone.utc),
                flags=ChannelConnectionFlags(is_verified=True),
            )
        )
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=_make_event()
        )

        assert result is None
        dao.get_or_create_space.assert_not_awaited()

    async def test_archiving_a_connection_stops_its_agents_answering(self):
        """Archiving cascades deleted_at onto the agents. Teardown has to be a
        teardown: the bot leaves the configuration surface AND stops replying."""

        agent = _make_agent(slug="triage")
        agent.deleted_at = datetime.now(timezone.utc)

        dao = _make_fake_dao()
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=_make_event()
        )

        assert result is None
        dao.query_matching_grants.assert_not_awaited()


def _active_thread(*, space, agent, external_key):
    return ChannelThread(
        id=uuid4(),
        space_id=space.id,
        agent_id=agent.id,
        external_key=external_key,
        session_id="sess-existing",
        data=ChannelThreadData(external_locator=_LOCATOR),
        flags=ChannelThreadFlags(is_active=True),
    )


class TestTriggerGate:
    """Every message is stored; only some open a turn. The channel defaults
    admit a mention, a command, or a button. A 1:1 DM and an answer to a
    pending choice are admitted by nature. A reply inside a thread the agent
    already answered in is not: it has to be addressed too."""

    def _dao_with_default_agent(self):
        dao = _make_fake_dao()
        agent = _make_agent(slug="triage", flags=ChannelAgentFlags(is_default=True))
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_agent = AsyncMock(return_value=agent)
        dao.create_thread = AsyncMock(
            side_effect=lambda **kw: ChannelThread(
                id=uuid4(),
                space_id=kw["thread"].space_id,
                agent_id=kw["thread"].agent_id,
                external_key=kw["thread"].external_key,
                session_id=kw["thread"].session_id,
                data=kw["thread"].data,
                flags=ChannelThreadFlags(),
            )
        )
        return dao, agent

    async def test_an_unaddressed_channel_message_is_stored_but_opens_no_turn(self):
        dao, _agent = self._dao_with_default_agent()
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())
        event = _make_event(text="just chatting", space_kind=ChannelSpaceKind.TOPIC)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.create_thread.assert_not_awaited()

    async def test_a_platform_mention_opens_a_turn(self):
        dao, agent = self._dao_with_default_agent()
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())
        event = _make_event(
            text="what is the status?",
            space_kind=ChannelSpaceKind.TOPIC,
            addressed=True,
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None and result.agent.id == agent.id

    async def test_a_command_opens_a_turn_without_a_mention(self):
        dao, _agent = self._dao_with_default_agent()
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())
        event = _make_event(text="!new", space_kind=ChannelSpaceKind.TOPIC)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None

    async def test_an_unaddressed_reply_in_a_thread_the_agent_holds_opens_no_turn(
        self,
    ):
        """The v0.121.0 bug: one mention used to make every later message in
        the thread a paid turn. The reply is stored (it was attached to its
        space) and waits as context for the next mention."""
        dao, agent = self._dao_with_default_agent()
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        thread_key = compose_external_key(
            capabilities, ChannelKeyGrain.THREAD, _LOCATOR
        )
        dao.fetch_current_thread = AsyncMock(
            return_value=_active_thread(
                space=space, agent=agent, external_key=thread_key
            )
        )
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(
            text="and one more thing", space_kind=ChannelSpaceKind.TOPIC
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is None
        dao.attach_event_to_space.assert_awaited_once()
        dao.create_thread.assert_not_awaited()

    async def test_a_mentioned_reply_in_a_thread_the_agent_holds_continues_it(self):
        dao, agent = self._dao_with_default_agent()
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        thread_key = compose_external_key(
            capabilities, ChannelKeyGrain.THREAD, _LOCATOR
        )
        held = _active_thread(space=space, agent=agent, external_key=thread_key)
        dao.fetch_current_thread = AsyncMock(return_value=held)
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(
            text="and one more thing",
            space_kind=ChannelSpaceKind.TOPIC,
            addressed=True,
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.thread.id == held.id
        dao.create_thread.assert_not_awaited()

    async def test_an_unaddressed_message_in_a_group_dm_opens_no_turn(self):
        """A group DM (Slack mpim) follows the channel rules, not the 1:1
        DM's: after an earlier mention, plain chatter still opens nothing."""
        dao, agent = self._dao_with_default_agent()
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        thread_key = compose_external_key(
            capabilities, ChannelKeyGrain.THREAD, _LOCATOR
        )
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_current_thread = AsyncMock(
            return_value=_active_thread(
                space=space, agent=agent, external_key=thread_key
            )
        )
        service = _make_service(dao=dao, adapter=adapter)

        unaddressed = await service.resolve(
            project_id=uuid4(),
            connection_id=uuid4(),
            event=_make_event(text="lunch?", space_kind=ChannelSpaceKind.GROUP),
        )
        addressed = await service.resolve(
            project_id=uuid4(),
            connection_id=uuid4(),
            event=_make_event(
                text="summarise this",
                space_kind=ChannelSpaceKind.GROUP,
                addressed=True,
            ),
        )

        assert space.kind is ChannelSpaceKind.GROUP
        assert unaddressed is None
        assert addressed is not None

    async def test_every_message_in_a_one_to_one_dm_opens_a_turn(self):
        dao, agent = self._dao_with_default_agent()
        adapter = WellBehavedFakeAdapter()
        service = _make_service(dao=dao, adapter=adapter)

        result = await service.resolve(
            project_id=uuid4(),
            connection_id=uuid4(),
            event=_make_event(
                text="no mention here", space_kind=ChannelSpaceKind.PRIVATE
            ),
        )

        assert result is not None

    async def test_a_typed_approve_without_a_mention_resolves_the_pending_choice(
        self,
    ):
        """The one unaddressed message a shared thread still admits: the
        answer to the question the agent is waiting on. Typed by label or by
        number, no mention needed."""
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="deployer")
        pending = ChannelPendingChoice(
            choices=[
                ChannelPendingChoiceItem(label="Approve", token="approve"),
                ChannelPendingChoiceItem(label="Deny", token="deny"),
            ],
            posted_at=datetime.now(timezone.utc),
            accepted_at=datetime.now(timezone.utc),
            interaction_id="int-9",
        )
        waiting = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=compose_external_key(
                capabilities, ChannelKeyGrain.THREAD, _LOCATOR
            ),
            session_id="sess-deployer",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(is_active=True),
        )

        for text, token in (("Approve", "approve"), ("2", "deny")):
            dao = _make_fake_dao()
            dao.fetch_space_by_key = AsyncMock(return_value=space)
            dao.fetch_threads_awaiting_choice = AsyncMock(return_value=[waiting])
            dao.fetch_threads_with_choice_since = AsyncMock(return_value=[waiting])
            dao.fetch_agent = AsyncMock(return_value=agent)
            dao.fetch_current_thread = AsyncMock(return_value=waiting)
            service = _make_service(dao=dao, adapter=adapter)
            event = _make_event(text=text, space_kind=ChannelSpaceKind.TOPIC)
            assert not event.data.addressed

            result = await service.resolve(
                project_id=uuid4(), connection_id=uuid4(), event=event
            )

            assert result is not None
            assert result.resolved_token == token
            assert result.answered_interaction_id == "int-9"

    async def test_a_dm_opens_a_turn_and_is_one_conversation(self):
        dao, _agent = self._dao_with_default_agent()
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())
        event = _make_event(text="hi there", space_kind=ChannelSpaceKind.PRIVATE)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        # keyed on the DM itself, so the next message continues this thread
        assert result.thread.external_key == result.space.external_key
        # and the reply goes out top-level, not under the message it answers
        assert "thread_ts" not in (result.thread.data.external_locator or {})
        _, kwargs = dao.fetch_current_thread.call_args
        assert kwargs["external_key"] == result.space.external_key


class TestForwardfillIsThreadScoped:
    async def test_a_fresh_thread_does_not_inherit_the_whole_channel(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        dao = _make_fake_dao()
        service = _make_service(dao=dao, adapter=adapter)
        resolution = await TestComposeInput()._make_resolution(
            forwardfill=True, dao=dao, capabilities=capabilities
        )
        addressing = _make_event(text="~triage now")
        same_thread = _make_event(text="earlier in this thread")
        other_thread = ChannelInboxEvent(
            id=uuid4(),
            connection_id=uuid4(),
            external_id="evt-other",
            kind=ChannelEventKind.MESSAGE,
            origin=ChannelEventOrigin.PUSHED,
            space_id=resolution.space.id,
            data=ChannelInboxEventData(
                external_locator={**_LOCATOR, "thread_ts": "9999.9"},
                processed=ChannelInboxEventProcessed(
                    content=[{"type": "text", "text": "unrelated thread"}],
                    sender={"id": "U2"},
                ),
            ),
        )
        dao.query_events_since = AsyncMock(
            return_value=[other_thread, same_thread, addressing]
        )

        turn_input = await service.compose_input(
            project_id=uuid4(), resolution=resolution, event_id=addressing.id
        )

        texts = [part["text"] for part in _without_attribution(turn_input.content)]
        assert texts == ["earlier in this thread", "~triage now"]


class TestDmConversation:
    """A DM is one conversation until `!new`, and `!new` really starts over."""

    def _dao(self):
        dao = _make_fake_dao()
        agent = _make_agent(slug="triage", flags=ChannelAgentFlags(is_default=True))
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_agent = AsyncMock(return_value=agent)
        created = []

        async def _create_thread(**kw):
            thread = ChannelThread(
                id=uuid4(),
                space_id=kw["thread"].space_id,
                agent_id=kw["thread"].agent_id,
                external_key=kw["thread"].external_key,
                session_id=kw["thread"].session_id,
                data=kw["thread"].data,
                flags=ChannelThreadFlags(is_active=True),
            )
            created.append(thread)
            return thread

        dao.create_thread = AsyncMock(side_effect=_create_thread)
        return dao, created

    async def test_a_second_dm_message_continues_the_same_thread(self):
        dao, created = self._dao()
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())
        first = _make_event(text="remember blue", space_kind=ChannelSpaceKind.PRIVATE)
        one = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=first
        )

        # the DAO now holds the thread the first message created
        dao.fetch_current_thread = AsyncMock(return_value=created[0])
        second = _make_event(text="what color?", space_kind=ChannelSpaceKind.PRIVATE)
        two = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=second
        )

        assert two.thread.id == one.thread.id
        assert two.thread.session_id == one.thread.session_id
        assert dao.create_thread.await_count == 1

    async def test_after_new_the_next_message_gets_a_fresh_session(self):
        dao, created = self._dao()
        service = _make_service(dao=dao, adapter=WellBehavedFakeAdapter())
        first = _make_event(text="hello", space_kind=ChannelSpaceKind.PRIVATE)
        one = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=first
        )

        # `!new` closed the thread: the current row for the key is inactive
        closed = created[0].model_copy(
            update={"flags": ChannelThreadFlags(is_active=False)}
        )
        dao.fetch_current_thread = AsyncMock(return_value=closed)
        again = _make_event(text="hello again", space_kind=ChannelSpaceKind.PRIVATE)
        two = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=again
        )

        assert two.thread.id != one.thread.id
        assert two.thread.session_id != one.thread.session_id
        # same key, so the next message after this one continues the NEW thread
        assert two.thread.external_key == one.thread.external_key

    async def test_a_mention_inside_a_thread_the_agent_holds_still_opens_a_turn(self):
        dao, _created = self._dao()
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = await dao.fetch_default_agent()
        # the sigil names this agent, so the slug lookup must find it
        dao.fetch_agent_by_slug = AsyncMock(return_value=agent)
        key = compose_external_key(capabilities, ChannelKeyGrain.THREAD, _LOCATOR)
        dao.fetch_current_thread = AsyncMock(
            return_value=_active_thread(space=space, agent=agent, external_key=key)
        )
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(
            text="~triage and this?", space_kind=ChannelSpaceKind.TOPIC, addressed=True
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        dao.create_thread.assert_not_awaited()


class TestForwardfillScopeOrder:
    async def test_message_scope_isolates_a_dm_message_too(self):
        """Message scope means one message per turn, whatever the space kind."""
        from datetime import datetime, timezone

        from oss.src.core.channels.dtos import (
            ChannelEffectivePolicy,
            ChannelPolicyLevel,
            ChannelResolution,
            ChannelThreadFlags,
        )
        from oss.src.core.channels.service import _filter_thread_events

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities).model_copy(
            update={"kind": ChannelSpaceKind.PRIVATE}
        )
        agent = _make_agent()
        addressing = _make_event(text="second")
        earlier = _make_event(text="first")
        now = datetime.now(timezone.utc)
        earlier = earlier.model_copy(update={"created_at": now})
        addressing = addressing.model_copy(update={"created_at": now})
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=addressing.id,
            session_id="s",
            data=ChannelThreadData(),
            flags=ChannelThreadFlags(),
            created_at=now,
        )
        policy = ChannelEffectivePolicy(
            triggers=set(),
            session_scope=ChannelSessionScope.MESSAGE,
            backfill=False,
            forwardfill=True,
            decided_by={
                "triggers": ChannelPolicyLevel.CHANNEL,
                "session_scope": ChannelPolicyLevel.CHANNEL,
                "backfill": ChannelPolicyLevel.CHANNEL,
                "forwardfill": ChannelPolicyLevel.CHANNEL,
            },
        )
        resolution = ChannelResolution(
            space=space, agent=agent, thread=thread, policy=policy
        )

        kept = _filter_thread_events(
            [earlier, addressing],
            event_id=addressing.id,
            resolution=resolution,
            capabilities=capabilities,
        )

        assert [e.id for e in kept] == [addressing.id]

    @pytest.mark.parametrize("restarted,expected", [(False, 2), (True, 1)])
    async def test_a_restarted_channel_thread_drops_the_old_conversation(
        self, restarted, expected
    ):
        """Live QA 2026-09-23: after `!new` in a Slack thread the new session
        still read the pre-`!new` messages under the same thread key."""
        from datetime import datetime, timedelta, timezone

        from oss.src.core.channels.dtos import (
            ChannelEffectivePolicy,
            ChannelPolicyLevel,
            ChannelResolution,
            ChannelThreadFlags,
        )
        from oss.src.core.channels.service import _filter_thread_events

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities).model_copy(
            update={"kind": ChannelSpaceKind.TOPIC}
        )
        agent = _make_agent()
        now = datetime.now(timezone.utc)
        before = _make_event(text="my favourite animal is the otter").model_copy(
            update={"created_at": now - timedelta(minutes=5)}
        )
        addressing = _make_event(text="do you know my animal?").model_copy(
            update={"created_at": now + timedelta(seconds=1)}
        )
        thread_key = compose_external_key(
            capabilities, ChannelKeyGrain.THREAD, addressing.data.external_locator
        )
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=thread_key,
            session_id="s",
            data=ChannelThreadData(),
            flags=ChannelThreadFlags(),
            created_at=now,
        )
        policy = ChannelEffectivePolicy(
            triggers=set(),
            session_scope=ChannelSessionScope.THREAD,
            backfill=False,
            forwardfill=True,
            decided_by={
                "triggers": ChannelPolicyLevel.CHANNEL,
                "session_scope": ChannelPolicyLevel.CHANNEL,
                "backfill": ChannelPolicyLevel.CHANNEL,
                "forwardfill": ChannelPolicyLevel.CHANNEL,
            },
        )
        resolution = ChannelResolution(
            space=space, agent=agent, thread=thread, policy=policy
        )

        kept = _filter_thread_events(
            [before, addressing],
            event_id=addressing.id,
            resolution=resolution,
            capabilities=capabilities,
            restarted=restarted,
        )

        assert len(kept) == expected
        assert kept[-1].id == addressing.id


class TestApprovalAnswers:
    """An approval card's answer goes back to the turn that parked, not into a
    new turn (F100/F101). The resolution names the interaction, and a typed
    answer reaches the agent whose question is open, not the room's default."""

    async def test_a_click_on_an_approval_names_the_parked_interaction(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        agent = _make_agent(slug="triage")
        pending = ChannelPendingChoice(
            choices=[
                ChannelPendingChoiceItem(label="Approve", token="approve"),
                ChannelPendingChoiceItem(label="Deny", token="deny"),
            ],
            posted_at=datetime.now(timezone.utc),
            accepted_at=datetime.now(timezone.utc),
            interaction_id="int-42",
        )
        thread = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=agent.id,
            external_key=uuid4(),
            session_id="sess-1",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(),
        )
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_current_thread = AsyncMock(return_value=thread)
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="deny")
        event.kind = ChannelEventKind.ACTION

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.answered_interaction_id == "int-42"
        assert result.resolved_token == "deny"
        assert result.resolved_choice == "Deny"

    async def test_a_typed_answer_reaches_the_agent_whose_question_is_open(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        default_agent = _make_agent(
            slug="default", flags=ChannelAgentFlags(is_default=True)
        )
        asking_agent = _make_agent(slug="deployer")
        pending = ChannelPendingChoice(
            choices=[
                ChannelPendingChoiceItem(label="Approve", token="approve"),
                ChannelPendingChoiceItem(label="Deny", token="deny"),
            ],
            posted_at=datetime.now(timezone.utc),
            accepted_at=datetime.now(timezone.utc),
            interaction_id="int-7",
        )
        waiting = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=asking_agent.id,
            external_key=compose_external_key(
                capabilities, ChannelKeyGrain.THREAD, _LOCATOR
            ),
            session_id="sess-deployer",
            data=ChannelThreadData(pending_choice=pending),
            flags=ChannelThreadFlags(is_active=True),
        )
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=default_agent)
        dao.fetch_threads_awaiting_choice = AsyncMock(return_value=[waiting])
        dao.fetch_threads_with_choice_since = AsyncMock(return_value=[waiting])
        dao.fetch_agent = AsyncMock(return_value=asking_agent)
        dao.fetch_current_thread = AsyncMock(return_value=waiting)
        service = _make_service(dao=dao, adapter=adapter)
        # a plain "Approve", no sigil: before, this went to the default agent
        event = _make_event(text="Approve", space_kind=ChannelSpaceKind.TOPIC)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == asking_agent.id
        assert result.answered_interaction_id == "int-7"
        dao.fetch_agent.assert_awaited_with(project_id=ANY, agent_id=asking_agent.id)
        dao.create_thread.assert_not_awaited()

    async def test_a_plain_reply_continues_the_specialists_thread(self):
        """`~deployer` opened this thread; a later mention with no sigil
        belongs to the deployer, not to the default agent, whose lookup under
        this key finds no thread and would drop the reply."""
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        default_agent = _make_agent(
            slug="default", flags=ChannelAgentFlags(is_default=True)
        )
        specialist = _make_agent(slug="deployer")
        key = compose_external_key(capabilities, ChannelKeyGrain.THREAD, _LOCATOR)
        held = _active_thread(space=space, agent=specialist, external_key=key)
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=default_agent)
        dao.fetch_active_thread = AsyncMock(return_value=held)
        dao.fetch_agent = AsyncMock(return_value=specialist)
        dao.fetch_current_thread = AsyncMock(return_value=held)
        service = _make_service(dao=dao, adapter=adapter)
        # a platform mention of the bot, no sigil naming an agent
        event = _make_event(
            text="and then deploy it",
            space_kind=ChannelSpaceKind.TOPIC,
            addressed=True,
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == specialist.id
        assert result.thread.id == held.id
        dao.fetch_agent.assert_awaited_with(project_id=ANY, agent_id=specialist.id)
        dao.create_thread.assert_not_awaited()

    async def test_a_sigil_switches_agents_inside_a_held_thread(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        specialist = _make_agent(slug="deployer")
        other = _make_agent(slug="triage")
        key = compose_external_key(capabilities, ChannelKeyGrain.THREAD, _LOCATOR)
        held = _active_thread(space=space, agent=specialist, external_key=key)
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_active_thread = AsyncMock(return_value=held)
        dao.fetch_agent_by_slug = AsyncMock(return_value=other)
        dao.count_grants = AsyncMock(return_value=0)
        dao.create_thread = AsyncMock(
            return_value=_active_thread(space=space, agent=other, external_key=key)
        )
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(text="~triage take over", space_kind=ChannelSpaceKind.TOPIC)

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == other.id
        dao.fetch_active_thread.assert_not_awaited()

    async def test_slack_tilde_text_in_a_held_thread_stays_with_its_agent(self):
        """An @-mentioned Slack thread reply with a pasted "~10x" was read as
        the sigil for agent "10", skipped the thread's agent and dropped the
        message. Slack declares no agent sigil, so the reply goes to the
        thread's agent."""
        adapter = WellBehavedFakeAdapter(
            capabilities_override={"addressing": SLACK_CAPABILITIES["addressing"]}
        )
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        specialist = _make_agent(slug="deployer")
        key = compose_external_key(capabilities, ChannelKeyGrain.THREAD, _LOCATOR)
        held = _active_thread(space=space, agent=specialist, external_key=key)
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_active_thread = AsyncMock(return_value=held)
        dao.fetch_agent = AsyncMock(return_value=specialist)
        dao.fetch_current_thread = AsyncMock(return_value=held)
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(
            text="@Agenta Results: ~10× faster renders",
            space_kind=ChannelSpaceKind.TOPIC,
            addressed=True,
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == specialist.id
        assert result.thread.id == held.id
        dao.fetch_agent_by_slug.assert_not_awaited()

    async def test_ordinary_text_does_not_hijack_the_asking_agent(self):
        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)
        default_agent = _make_agent(
            slug="default", flags=ChannelAgentFlags(is_default=True)
        )
        asking_agent = _make_agent(slug="deployer")
        waiting = ChannelThread(
            id=uuid4(),
            space_id=space.id,
            agent_id=asking_agent.id,
            external_key=compose_external_key(
                capabilities, ChannelKeyGrain.THREAD, _LOCATOR
            ),
            session_id="sess-deployer",
            data=ChannelThreadData(
                pending_choice=ChannelPendingChoice(
                    choices=[
                        ChannelPendingChoiceItem(label="Approve", token="approve")
                    ],
                    posted_at=datetime.now(timezone.utc),
                    accepted_at=datetime.now(timezone.utc),
                    interaction_id="int-7",
                )
            ),
            flags=ChannelThreadFlags(is_active=True),
        )
        dao = _make_fake_dao()
        dao.fetch_space_by_key = AsyncMock(return_value=space)
        dao.fetch_default_agent = AsyncMock(return_value=default_agent)
        dao.fetch_threads_awaiting_choice = AsyncMock(return_value=[waiting])
        dao.fetch_threads_with_choice_since = AsyncMock(return_value=[waiting])
        dao.fetch_current_thread = AsyncMock(
            return_value=_active_thread(
                space=space,
                agent=default_agent,
                external_key=compose_external_key(
                    capabilities, ChannelKeyGrain.THREAD, _LOCATOR
                ),
            )
        )
        service = _make_service(dao=dao, adapter=adapter)
        event = _make_event(
            text="what is the weather",
            space_kind=ChannelSpaceKind.TOPIC,
            addressed=True,
        )

        result = await service.resolve(
            project_id=uuid4(), connection_id=uuid4(), event=event
        )

        assert result is not None
        assert result.agent.id == default_agent.id
        assert result.answered_interaction_id is None


# --- who is speaking ---------------------------------------------------------- #


def test_attribution_names_the_sender_by_name_username_or_id():
    from oss.src.core.channels.service import _attribution_part

    assert _attribution_part(
        {"id": 1000001, "name": "Test User", "username": "testuser"},
        channel="telegram_hosted",
    ) == {
        "type": "text",
        "text": "From Test User (@testuser, Telegram id 1000001):\n\n",
    }
    assert _attribution_part(
        {"id": 42, "username": "testuser"}, channel="telegram"
    ) == {
        "type": "text",
        "text": "From @testuser (Telegram id 42):\n\n",
    }
    assert _attribution_part({"id": "U1"}, channel="slack") == {
        "type": "text",
        "text": "From user U1 (Slack id U1):\n\n",
    }
    # an adapter that names the source itself wins over the channel label
    assert _attribution_part(
        {"id": "ab12", "name": "Ana", "platform": "Support widget"},
        channel="embed",
    ) == {"type": "text", "text": "From Ana (Support widget id ab12):\n\n"}
    assert _attribution_part({}, channel="slack") is None
    assert _attribution_part({"id": ""}, channel="agenta") is None


class TestDiscoveryMarksConfiguredSpaces:
    async def test_a_space_first_met_through_a_message_reads_as_added(self):
        """Live QA 2026-09-23: a space created on first contact stores that
        message's locator (thread_ts included), so comparing locators never
        matched the bare channel discovery returns and the channel the bot
        answered in read as not added. Space keys match."""
        from oss.src.core.channels.dtos import ChannelSpaceCandidate

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        space = _make_space(capabilities=capabilities)  # locator has thread_ts
        dao = _make_fake_dao()
        dao.query_spaces = AsyncMock(return_value=[space])
        adapter.discover_spaces = AsyncMock(
            return_value=[
                ChannelSpaceCandidate(
                    kind=ChannelSpaceKind.TOPIC,
                    external_locator={"team": "T1", "channel": "C1"},
                    display_name="qa",
                ),
                ChannelSpaceCandidate(
                    kind=ChannelSpaceKind.TOPIC,
                    external_locator={"team": "T1", "channel": "C2"},
                    display_name="other",
                ),
            ]
        )
        service = _make_service(dao=dao, adapter=adapter)

        candidates = await service.discover_spaces(
            project_id=uuid4(), connection_id=uuid4()
        )

        assert {c.display_name: c.is_configured for c in candidates} == {
            "qa": True,
            "other": False,
        }

    async def test_member_only_lists_the_bots_channels_without_paging_the_workspace(
        self,
    ):
        from oss.src.core.channels.dtos import ChannelSpaceCandidate

        adapter = WellBehavedFakeAdapter()
        dao = _make_fake_dao()
        dao.query_spaces = AsyncMock(return_value=[])
        adapter.discover_spaces = AsyncMock(return_value=[])
        adapter.list_member_spaces = AsyncMock(
            return_value=[
                ChannelSpaceCandidate(
                    kind=ChannelSpaceKind.TOPIC,
                    external_locator={"team": "T1", "channel": "C1"},
                    display_name="qa",
                )
            ]
        )
        service = _make_service(dao=dao, adapter=adapter)

        candidates = await service.discover_spaces(
            project_id=uuid4(), connection_id=uuid4(), member_only=True
        )

        assert [c.display_name for c in candidates] == ["qa"]
        assert candidates[0].external_key is not None
        adapter.discover_spaces.assert_not_awaited()

    async def test_member_only_falls_back_to_discovery_where_membership_cannot_be_listed(
        self,
    ):
        from oss.src.core.channels.dtos import ChannelSpaceCandidate
        from oss.src.core.channels.types import ChannelNotSupported

        adapter = WellBehavedFakeAdapter()
        dao = _make_fake_dao()
        dao.query_spaces = AsyncMock(return_value=[])
        adapter.list_member_spaces = AsyncMock(
            side_effect=ChannelNotSupported(channel="telegram")
        )
        adapter.discover_spaces = AsyncMock(
            return_value=[
                ChannelSpaceCandidate(
                    kind=ChannelSpaceKind.GROUP,
                    external_locator={"chat": "1"},
                    display_name="team chat",
                ),
            ]
        )
        service = _make_service(dao=dao, adapter=adapter)

        candidates = await service.discover_spaces(
            project_id=uuid4(), connection_id=uuid4(), member_only=True
        )

        assert [c.display_name for c in candidates] == ["team chat"]


# --- context since the last turn -------------------------------------------- #


class TestContextSinceTheLastTurn:
    """What a mention carries: every message posted in the thread since the
    agent's LAST turn, and only those. Each message runs through `resolve`,
    `compose_input`, `open_turn` and `settle_turn` over the in-memory inbox;
    interleavings and failures are in test_channels_turn_context.py."""

    async def test_each_mention_receives_exactly_the_messages_since_the_last_turn(
        self,
    ):
        """Mahmoud's spec (2026-09-24): M1, five unaddressed messages, M2,
        three unaddressed messages, M3. M2's turn gets the five plus M2;
        M3's turn gets the three plus M3 -- none of the five, not M1, not M2."""
        log = InMemoryChannels()

        first = await log.post("M1", addressed=True)
        between_one_and_two = [f"a{i}" for i in range(1, 6)]
        for text in between_one_and_two:
            assert await log.post(text) is None
        second = await log.post("M2", addressed=True)
        between_two_and_three = [f"b{i}" for i in range(1, 4)]
        for text in between_two_and_three:
            assert await log.post(text) is None
        third = await log.post("M3", addressed=True)

        assert first == ["M1"]
        assert second == [*between_one_and_two, "M2"]
        assert third == [*between_two_and_three, "M3"]
        # one thread, one session: three turns, not eleven
        assert len(log.threads) == 1
        assert len(log.triggers) == 3

    @pytest.mark.parametrize(
        "fate,code",
        [
            (ChannelTriggerState.REFUSED, "409"),
            (ChannelTriggerState.FAILED, CHANNEL_TRIGGER_NEVER_SENT),
        ],
    )
    async def test_a_turn_that_never_ran_leaves_its_context_for_the_next(
        self, fate, code
    ):
        """A REFUSED turn, or one whose start never reached the workflow
        service, never reached the agent: the next mention still carries
        what came before it."""
        log = InMemoryChannels()

        assert await log.post("M1", addressed=True) == ["M1"]
        assert await log.post("before the failure") is None
        m2 = log.store("M2", addressed=True)
        resolution = await log.resolve(m2)
        assert texts((await log.compose(resolution, m2)).content) == [
            "before the failure",
            "M2",
        ]
        await log.open_and_settle(resolution, m2, state=fate, status=Status(code=code))
        assert await log.post("after the failure") is None
        third = await log.post("M3", addressed=True)

        assert third == ["before the failure", "M2", "after the failure", "M3"]

    async def test_a_failure_that_may_have_run_moves_the_offset(self):
        """A FAILED turn without the never-sent code may have reached the
        runner (a response lost after the POST landed). Replaying its input
        could repeat what the agent did, so the next turn starts after it."""
        log = InMemoryChannels()

        await log.post("M1", addressed=True)
        await log.post("a")
        m2 = log.store("M2", addressed=True)
        resolution = await log.resolve(m2)
        await log.compose(resolution, m2)
        await log.open_and_settle(
            resolution, m2, state=ChannelTriggerState.FAILED, status=Status(code="500")
        )
        await log.post("b")

        assert await log.post("M3", addressed=True) == ["b", "M3"]

    async def test_a_group_dm_carries_the_unaddressed_messages_as_context(self):
        log = InMemoryChannels(space_kind=ChannelSpaceKind.GROUP)

        assert await log.post("M1", addressed=True) == ["M1"]
        assert await log.post("side chatter") is None
        assert await log.post("M2", addressed=True) == ["side chatter", "M2"]


class TestTelegramGroupsAreMentionOnly:
    """The same gate on Telegram, fed by the real adapter's parse: in a group
    only a mention, a reply to the bot, or a command opens a turn, even after
    an earlier turn; a private chat answers everything."""

    _BOT_ID = 4242
    _CHAT_ID = -100123

    def _setup(self):
        from oss.src.core.channels.adapters.telegram.adapter import TelegramAdapter

        adapter = TelegramAdapter(http_client=MagicMock())
        connection = ChannelConnection(
            id=uuid4(),
            slug="telegram-connection",
            channel="telegram",
            external_key=uuid4(),
            data={"bot_id": self._BOT_ID, "bot_username": "agenta_bot"},
            flags=ChannelConnectionFlags(is_verified=True),
        )
        agent = _make_agent(slug="triage", flags=ChannelAgentFlags(is_default=True))
        threads = []

        async def _current_thread(**kw):
            return threads[-1] if threads else None

        async def _create_thread(**kw):
            thread = ChannelThread(
                id=uuid4(),
                space_id=kw["thread"].space_id,
                agent_id=kw["thread"].agent_id,
                external_key=kw["thread"].external_key,
                session_id=kw["thread"].session_id,
                data=kw["thread"].data,
                flags=ChannelThreadFlags(is_active=True),
            )
            threads.append(thread)
            return thread

        dao = _make_fake_dao()
        dao.fetch_connection = AsyncMock(return_value=connection)
        dao.fetch_default_agent = AsyncMock(return_value=agent)
        dao.fetch_agent = AsyncMock(return_value=agent)
        dao.fetch_current_thread = AsyncMock(side_effect=_current_thread)
        dao.fetch_active_thread = AsyncMock(side_effect=_current_thread)
        dao.create_thread = AsyncMock(side_effect=_create_thread)
        service = ChannelsService(
            channels_dao=dao,
            adapter_registry=ChannelAdapterRegistry(adapters={"telegram": adapter}),
        )
        return adapter, connection, service, threads

    async def _resolve(self, adapter, connection, service, message):
        import json

        message = {
            "message_id": len(json.dumps(message)),
            "from": {"id": 7, "is_bot": False, "first_name": "Ada"},
            **message,
        }
        parsed = await adapter.parse_event(
            body=json.dumps({"update_id": 1, "message": message}).encode(),
            connection=connection,
        )
        event = ChannelInboxEvent(
            id=uuid4(),
            connection_id=connection.id,
            external_id=parsed.external_id,
            kind=parsed.kind,
            origin=ChannelEventOrigin.PUSHED,
            space_id=None,
            data=ChannelInboxEventData(
                external_locator=parsed.external_locator,
                processed=parsed.processed,
                space_kind=parsed.space_kind,
                addressed=parsed.addressed,
            ),
        )
        return await service.resolve(
            project_id=uuid4(), connection_id=connection.id, event=event
        )

    async def test_only_an_addressed_group_message_opens_a_turn(self):
        adapter, connection, service, threads = self._setup()
        group = {"id": self._CHAT_ID, "type": "supergroup"}

        mention = await self._resolve(
            adapter,
            connection,
            service,
            {"chat": group, "text": "@agenta_bot what changed?"},
        )
        assert mention is not None
        assert len(threads) == 1

        chatter = await self._resolve(
            adapter, connection, service, {"chat": group, "text": "nice, thanks"}
        )
        reply_to_bot = await self._resolve(
            adapter,
            connection,
            service,
            {
                "chat": group,
                "text": "and the tests?",
                "reply_to_message": {"message_id": 1, "from": {"id": self._BOT_ID}},
            },
        )
        command = await self._resolve(
            adapter,
            connection,
            service,
            {
                "chat": group,
                "text": "/new",
                "entities": [{"type": "bot_command", "offset": 0, "length": 4}],
            },
        )

        assert chatter is None
        assert reply_to_bot is not None
        assert command is not None
        # the earlier turn's thread is still the one the addressed messages use
        assert len(threads) == 1

    async def test_a_private_chat_answers_every_message(self):
        adapter, connection, service, _threads = self._setup()
        private = {"id": 55, "type": "private"}

        first = await self._resolve(
            adapter, connection, service, {"chat": private, "text": "hello"}
        )
        second = await self._resolve(
            adapter, connection, service, {"chat": private, "text": "and again"}
        )

        assert first is not None
        assert second is not None

    async def test_candidates_carry_their_space_key_for_the_readable_list(self):
        """The Advanced section's readable-channels list stores space keys, and
        a member channel with no space row yet still needs one to be picked."""
        from oss.src.core.channels.dtos import ChannelSpaceCandidate
        from oss.src.core.channels.utils import compose_external_key

        adapter = WellBehavedFakeAdapter()
        capabilities = await adapter.fetch_capabilities()
        dao = _make_fake_dao()
        dao.query_spaces = AsyncMock(return_value=[])
        locator = {"team": "T1", "channel": "C9"}
        adapter.discover_spaces = AsyncMock(
            return_value=[
                ChannelSpaceCandidate(
                    kind=ChannelSpaceKind.TOPIC, external_locator=locator
                )
            ]
        )
        service = _make_service(dao=dao, adapter=adapter)

        [candidate] = await service.discover_spaces(
            project_id=uuid4(), connection_id=uuid4()
        )

        assert candidate.external_key == compose_external_key(
            capabilities, ChannelKeyGrain.SPACE, locator
        )
