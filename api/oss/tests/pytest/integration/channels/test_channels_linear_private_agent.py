"""A private agent connected to Linear: it runs while its owner is an active member of
the project, and it stops when the owner is not. The adapter, the dispatcher, the
access rules, the admission and the approval commands are real, on Postgres."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from entrypoints.worker_queues import respond_to_interaction
from integration.channels.test_channels_linear_conversation import THINKING, _Session
from integration.sharing.test_admission_settlement import (
    _commands_service,
    _interaction,
    _private,
    _Project,
)
from oss.src.core.access.dtos import DecisionReason
from oss.src.core.access.permissions.types import Permission
from oss.src.core.sessions.commands.service import CancelAdmission
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.dbs.postgres.sessions.interactions.dao import SessionInteractionsDAO
from oss.src.tasks.asyncio.channels.inbox import InboxDispatcher
from oss.src.tasks.asyncio.sessions.interactions_dispatcher import (
    InteractionsDispatcher,
)
from oss.src.utils.env import env
from oss.tests.pytest.unit.channels.discord.socket_fakes import FakeLocks

pytestmark = pytest.mark.integration

NOT_STARTED = (
    "error",
    "The agent run could not be started. Check the agent's configuration in Agenta.",
)


class _PrivateSession(_Session):
    """Alice's private agent in Linear. Bob, an active member, writes to it, so only
    the rule about the owner can refuse a run."""

    def __init__(self, scope, monkeypatch):
        super().__init__(scope)
        self.agenta = _Project(project_id=scope["project_id"], monkeypatch=monkeypatch)
        self.agenta.principals.fetch_project_organization_id = AsyncMock(
            return_value=self.agenta.organization_id
        )
        self.resumed = AsyncMock(return_value="continued")
        self.dispatcher = InboxDispatcher(
            channels_service=self.service,
            run_admission=self.agenta.admission,
            workflows_service=self.agenta.workflows,
            identity_service=SimpleNamespace(
                resolve_link=AsyncMock(
                    return_value=SimpleNamespace(user_id=self.agenta.bob)
                )
            ),
            respond_interaction_fn=self._respond,
            commands_service=self.commands,
            session_queue=self.queue,
        )

    async def connect(self):
        await super().connect(references={"workflow": {"slug": "alice-agent"}})
        [binding] = await self.dao.query_agents(**self.project)
        self.agenta.principals.installation(
            project_id=self.scope["project_id"],
            created_by_id=self.agenta.alice,
            binding_id=binding.id,
        )
        return self

    def owner_leaves(self):
        self.agenta.world.remove_member(self.agenta.alice)

    @property
    def started(self):
        return self.agenta.invoked

    async def park(self):
        """The run of the first message waits for an approval."""
        [run] = self.started
        rows = {**self.scope, "session_id": self.thread.session_id}
        self.agenta.world.add_session(
            policy=_private(self.agenta.alice),
            session_id=self.thread.session_id,
            channel_binding_id=run["envelope"].authority.principal.id,
        )
        interaction_id = await _interaction(
            rows, envelope=run["envelope"], agent="alice-agent", token="turn-A"
        )
        self.approvals = _commands_service(
            rows,
            self.agenta,
            interactions_dispatcher=InteractionsDispatcher(
                run_admission=self.agenta.admission,
                workflows_service=self.agenta.workflows,
                interactions_service=SessionInteractionsService(
                    interactions_dao=SessionInteractionsDAO(engine=rows["engine"])
                ),
                dispatch_fn=self.resumed,
            ),
        )
        await self.ask("turn-A", interaction_id=str(interaction_id))

    async def _respond(self, **answer):
        return await respond_to_interaction(self.approvals, **answer)


@pytest.fixture
async def session(channels_scope, monkeypatch):
    monkeypatch.setattr(env.agenta.api.caching, "enabled", False, raising=False)
    FakeLocks().install(monkeypatch)
    session = await _PrivateSession(channels_scope, monkeypatch).connect()
    session.service.inbox_dispatch_task = SimpleNamespace(kiq=AsyncMock())
    return session


async def test_it_answers_while_the_owner_is_active(session):
    await session.mention()
    await session.prompt("and this one?")

    assert session.shown() == [THINKING, THINKING]
    assert [run["admitted_agent_id"] for run in session.started] == [
        session.agenta.alice_agent
    ] * 2


async def test_a_new_session_does_not_start_after_the_owner_left(session):
    session.owner_leaves()
    await session.mention()

    assert (session.started, session.shown()) == ([], [THINKING, NOT_STARTED])


async def test_a_reply_does_not_start_after_the_owner_left(session):
    await session.mention()
    session.shown()
    session.owner_leaves()
    await session.prompt("and this one?")

    assert len(session.started) == 1
    assert session.shown() == [THINKING, NOT_STARTED]


async def test_an_approval_continues_the_run_while_the_owner_is_active(session):
    await session.mention()
    await session.park()
    session.shown()
    await session.prompt("Approve")

    session.resumed.assert_awaited_once()
    assert session.shown() == [THINKING]


async def test_an_approval_does_not_continue_the_run_after_the_owner_left(session):
    await session.mention()
    await session.park()
    session.shown()
    session.owner_leaves()
    await session.prompt("Approve")

    session.resumed.assert_not_awaited()
    assert session.shown() == [NOT_STARTED]


async def test_a_stop_still_works_after_the_owner_left(session):
    await session.mention()
    session.shown()
    session.owner_leaves()
    session.commands.cancel_current_turn.return_value = CancelAdmission(
        command=None, execution_id="turn-A", accepted=True, was_parked=True
    )
    await session.prompt("stop", signal="stop")

    session.commands.cancel_current_turn.assert_awaited_once()
    assert session.shown() == [("response", "Stopped.")]


async def test_an_active_run_may_not_go_on_after_the_owner_left(session):
    """The check that the heartbeat route and the record route apply to every request
    of the runner. A person in Linear has no linked Agenta account, so the run acts
    for the owner. The runner stops at the refusal."""
    session.dispatcher.identity_service.resolve_link.return_value = None
    await session.mention()
    [run] = session.started
    authority = run["envelope"].authority

    async def may_go_on():
        return await session.agenta.access.decide(
            authority=authority,
            principal=authority.principal,
            action=Permission.RUN_SESSIONS,
        )

    assert (await may_go_on()).allowed
    session.owner_leaves()
    refused = await may_go_on()
    assert (refused.allowed, refused.reason) == (False, DecisionReason.NOT_MEMBER)
