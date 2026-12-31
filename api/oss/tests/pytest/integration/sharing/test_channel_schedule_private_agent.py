# ruff: noqa: F811  (the imported `world` fixture is a test parameter)
"""A repeating schedule that a private agent creates from a channel (AGE-4817).

The schedule is stored with the channel binding as its principal. Each fire starts a new
session. The run is allowed when the binding was created by the agent's owner, the owner
is an active member, and the schedule runs the agent that the binding serves. The new
session is private to the owner, and only the binding's `schedule` runs act in it.

Every case goes through the real dispatcher, the real heartbeat and the real rules over
Postgres and Redis. Run with a throwaway Redis, like the statement-count tests.
"""

import json
from types import SimpleNamespace
from typing import Optional
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    ResourceKind,
    ResourceRef,
    RunOrigin,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.prefetch import request_memo_scope
from oss.src.core.access.principals import child_envelope
from oss.src.core.sessions.streams.dtos import SessionHeartbeatRequest
from oss.src.core.sharing.admission import bind_run_session
from oss.src.core.sharing.dtos import OWNERLESS_PROJECT_POLICY, Visibility
from oss.src.core.sharing.types import AdmissionDenied
from oss.src.core.triggers.dtos import TriggerScheduleCreate, TriggerScheduleData
from oss.src.dbs.postgres.channels.dao import ChannelsDAO
from oss.src.dbs.postgres.sessions.streams.dao import SessionStreamsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.dbs.postgres.triggers.dao import TriggersDAO
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.tests.pytest.integration.sharing.test_sharing_query_counts_postgres import (  # noqa: F401
    _seed_agent,
    redis_commands,
    world,
)
from oss.tests.pytest.utils.membership_seed import (
    delete_seeded_organization,
    execute,
    fetch_all,
    seed_organization,
)
from oss.tests.pytest.utils.principals import make_envelope

pytestmark = pytest.mark.integration


async def _binding(
    world, *, creator: UUID, agent: UUID, project_id: Optional[UUID] = None
) -> PrincipalRef:
    """A Telegram connection and its binding to `agent`, created by `creator`."""
    project_id = project_id or world.project_id
    connection_id, binding_id = uuid4(), uuid4()
    await execute(
        "INSERT INTO channel_connections (id, project_id, channel, external_key, slug) "
        "VALUES (:id, :p, 'telegram', :ek, :slug)",
        {
            "id": connection_id,
            "p": project_id,
            "ek": str(uuid4()),
            "slug": f"c-{connection_id.hex[:8]}",
        },
    )
    await execute(
        "INSERT INTO channel_agents (id, project_id, connection_id, slug, data, "
        "created_by_id) VALUES (:id, :p, :c, :slug, CAST(:data AS json), :u)",
        {
            "id": binding_id,
            "p": project_id,
            "c": connection_id,
            "slug": f"a-{binding_id.hex[:8]}",
            "data": json.dumps({"references": {"workflow": {"id": str(agent)}}}),
            "u": creator,
        },
    )
    return PrincipalRef(kind=PrincipalKind.INSTALLATION, id=binding_id)


async def _schedule(world, *, principal: PrincipalRef, agent: UUID, creator=None):
    return await TriggersDAO(engine=get_transactions_engine()).create_schedule(
        project_id=world.project_id,
        user_id=creator or world.alice,
        schedule=TriggerScheduleCreate(
            name="daily",
            data=TriggerScheduleData(
                event_key="cron.tick",
                schedule="* * * * *",
                references={"workflow": {"id": str(agent)}},
            ),
        ),
        principal=principal,
        artifact_id=agent,
    )


async def _fire(world, schedule):
    """One tick of the stored schedule. The run that was dispatched (its envelope and
    its session id), or None, and the schedule after the tick."""
    engine = get_transactions_engine()
    triggers = TriggersDAO(engine=engine)
    dispatch = AsyncMock(return_value="run-1")
    await TriggersDispatcher(
        run_admission=world.admission,
        triggers_dao=triggers,
        session_claims_dao=SessionStreamsDAO(engine=engine),
        workflows_service=world.workflows,
        channels_dao=ChannelsDAO(engine=engine),
        dispatch_fn=dispatch,
        access_service=world.access,
    ).dispatch_schedule(
        project_id=world.project_id,
        schedule=schedule,
        event_id=f"tick-{uuid4().hex[:8]}",
        event={},
    )
    after = await triggers.fetch_schedule(
        project_id=world.project_id, schedule_id=schedule.id
    )
    if not dispatch.await_count:
        return None, after
    sent = dispatch.await_args.kwargs
    envelope = sent["envelope"]
    envelope = envelope.model_copy(
        update={"context": envelope.context.model_copy(update={"run_id": str(uuid4())})}
    )
    return (
        SimpleNamespace(envelope=envelope, session_id=sent["request"].session_id),
        after,
    )


async def _beat(world, envelope, session_id, agent, *, turn_id=None, running=True):
    return await world.streams.heartbeat(
        project_id=world.project_id,
        request=SessionHeartbeatRequest(
            session_id=session_id,
            replica_id="r",
            turn_id=turn_id or str(uuid4()),
            is_running=running,
            references=world.refs[agent],
        ),
        runner_verified=False,
        envelope=envelope,
        access=OWNERLESS_PROJECT_POLICY,
        run_admission=world.admission,
        admission_envelope=envelope,
    )


async def _may(world, principal, action, session_id, *, context=None, authority=None):
    with request_memo_scope():
        decision = await world.access.decide(
            authority=authority,
            principal=principal,
            action=action,
            project_id=world.project_id,
            resource=ResourceRef(kind=ResourceKind.SESSION, id=session_id),
            context=context,
        )
    return decision.allowed


async def _claims(world, run, agent):
    """The session and agent claims of the run credential, as the invoke mints them."""
    with request_memo_scope():
        run_agent_id = await world.workflows.resolve_run_agent_id(
            project_id=world.project_id,
            envelope=run.envelope,
            references=None,
            admitted_agent_id=agent,
            session_id=run.session_id,
        )
        run_session_id = await bind_run_session(
            envelope=run.envelope, session_id=run.session_id
        )
    return run_agent_id, run_session_id


def _human(user_id: UUID) -> PrincipalRef:
    return PrincipalRef(kind=PrincipalKind.HUMAN, id=user_id)


def _envelope_of(world, principal: PrincipalRef, origin: str):
    return make_envelope(
        kind=principal.kind.value,
        principal_id=principal.id,
        origin=origin,
        origin_id=str(uuid4()),
        project_id=world.project_id,
        organization_id=world.organization_id,
    )


_SESSION_ACTIONS = (
    Permission.VIEW_SESSIONS,
    Permission.RUN_SESSIONS,
    Permission.EDIT_SESSIONS,
)


async def _assert_refused_and_paused(world, schedule):
    run, after = await _fire(world, schedule)
    assert run is None
    assert after.flags.is_active is False
    assert after.meta["paused_reason"] == "access_denied"
    rows = await fetch_all(
        "SELECT session_id FROM session_streams WHERE project_id = :p",
        {"p": world.project_id},
    )
    assert rows == []  # a refused fire claims no session


# -- the allowed case ----------------------------------------------------------------------


async def test_the_schedule_runs_at_each_tick_and_stays_on(world):
    agent = world.private_agent
    binding = await _binding(world, creator=world.alice, agent=agent)
    schedule = await _schedule(world, principal=binding, agent=agent)

    sessions = []
    for _ in range(2):
        run, schedule = await _fire(world, schedule)
        assert run is not None
        assert schedule.flags.is_active is True
        assert run.envelope.authority.principal == binding
        assert run.envelope.context.origin == RunOrigin.SCHEDULE
        # The run credential names the session and the agent, so the agent's session
        # tools, files and drives work in the run.
        assert await _claims(world, run, agent) == (agent, run.session_id)
        turn = str(uuid4())
        beat = await _beat(world, run.envelope, run.session_id, agent, turn_id=turn)
        assert beat.is_current_turn
        await _beat(
            world, run.envelope, run.session_id, agent, turn_id=turn, running=False
        )
        sessions.append(run.session_id)
    assert len(set(sessions)) == 2


async def test_only_the_owner_reads_the_chat_of_a_scheduled_run(world):
    agent = world.private_agent
    binding = await _binding(world, creator=world.alice, agent=agent)
    other = await _binding(world, creator=world.alice, agent=agent)
    run, _ = await _fire(world, await _schedule(world, principal=binding, agent=agent))
    session_id = run.session_id

    stream = await SessionStreamsDAO(
        engine=get_transactions_engine()
    ).get_by_session_id(project_id=world.project_id, session_id=session_id)
    assert stream.visibility == Visibility.PRIVATE
    assert stream.owner_user_id == world.alice
    assert stream.tags is None  # the stored binding never reaches a client

    for action in _SESSION_ACTIONS:
        assert await _may(world, _human(world.alice), action, session_id)
        assert not await _may(world, _human(world.bob), action, session_id)
        # The binding acts there only in a `schedule` run, never in a channel turn or a
        # child run. Another binding of the same owner never does.
        for principal, origin, allowed in (
            (binding, "schedule", True),
            (binding, "installation", False),
            (binding, "subscription", False),
            (binding, "child", False),
            (binding, "calling_session", False),
            (other, "schedule", False),
            (other, "installation", False),
        ):
            envelope = _envelope_of(world, principal, origin)
            assert (
                await _may(
                    world,
                    principal,
                    action,
                    session_id,
                    context=envelope.context,
                    authority=envelope.authority,
                )
                is allowed
            ), (principal, origin, action)


async def test_the_scheduled_run_gets_no_other_private_chat_of_the_owner(world):
    agent = world.private_agent
    binding = await _binding(world, creator=world.alice, agent=agent)
    run, _ = await _fire(world, await _schedule(world, principal=binding, agent=agent))
    # A chat of Alice in the app, and a chat that her own schedule started.
    web = _envelope_of(world, _human(world.alice), "web")
    in_app = str(uuid4())
    await world.streams.heartbeat(
        project_id=world.project_id,
        request=SessionHeartbeatRequest(
            session_id=in_app,
            replica_id="r",
            turn_id=str(uuid4()),
            is_running=True,
            references=world.refs[agent],
        ),
        runner_verified=False,
        envelope=web,
        access=world.private_policy(world.alice),
        run_admission=world.admission,
        admission_envelope=web,
    )
    own, _ = await _fire(
        world, await _schedule(world, principal=_human(world.alice), agent=agent)
    )
    for session_id in (in_app, own.session_id):
        for action in _SESSION_ACTIONS:
            assert not await _may(
                world,
                binding,
                action,
                session_id,
                context=run.envelope.context,
                authority=run.envelope.authority,
            )
        other = SimpleNamespace(envelope=run.envelope, session_id=session_id)
        assert await _claims(world, other, agent) == (None, None)
        with pytest.raises(AdmissionDenied):
            await _beat(world, run.envelope, session_id, agent)


async def test_a_schedule_of_a_shared_agent_works_as_before(world):
    agent = world.shared_agent
    binding = await _binding(world, creator=world.bob, agent=agent)
    run, after = await _fire(
        world, await _schedule(world, principal=binding, agent=agent)
    )
    assert after.flags.is_active is True
    assert (await _beat(world, run.envelope, run.session_id, agent)).is_current_turn
    for user in (world.alice, world.bob):
        assert await _may(world, _human(user), Permission.VIEW_SESSIONS, run.session_id)
    [row] = await fetch_all(
        "SELECT visibility, owner_user_id, tags FROM session_streams "
        "WHERE session_id = :s",
        {"s": run.session_id},
    )
    assert (row["visibility"], row["owner_user_id"]) == ("project", None)
    assert "ag.trigger.channel_binding_id" not in row["tags"]


# -- the refused cases ---------------------------------------------------------------------


async def test_a_binding_of_another_creator_is_refused(world):
    agent = world.private_agent
    binding = await _binding(world, creator=world.bob, agent=agent)
    await _assert_refused_and_paused(
        world, await _schedule(world, principal=binding, agent=agent)
    )


async def test_another_private_agent_of_the_owner_is_refused(world):
    """The binding serves one agent. Its schedule cannot run another private agent of
    the same owner, which a message in the channel cannot reach either."""
    other_agent, _ = await _seed_agent(
        world.workflows,
        project_id=world.project_id,
        user_id=world.alice,
        owner=world.alice,
    )
    binding = await _binding(world, creator=world.alice, agent=world.private_agent)
    await _assert_refused_and_paused(
        world, await _schedule(world, principal=binding, agent=other_agent)
    )


async def test_a_binding_of_another_project_is_refused(world):
    """The owner created the binding, and it names the agent, but it is a row of another
    project. The dispatcher reads bindings of the schedule's own project only."""
    agent = world.private_agent
    elsewhere = await seed_organization(members={})
    try:
        [other_project] = elsewhere.project_ids
        binding = await _binding(
            world, creator=world.alice, agent=agent, project_id=other_project
        )
        channels = ChannelsDAO(engine=get_transactions_engine())
        for project_id, found in ((other_project, True), (world.project_id, False)):
            row = await channels.fetch_agent(project_id=project_id, agent_id=binding.id)
            assert (row is not None) is found
        await _assert_refused_and_paused(
            world, await _schedule(world, principal=binding, agent=agent)
        )
    finally:
        await delete_seeded_organization(elsewhere)


async def test_an_owner_who_left_the_project_is_refused(world):
    agent = world.private_agent
    binding = await _binding(world, creator=world.alice, agent=agent)
    schedule = await _schedule(world, principal=binding, agent=agent)
    for table, column, value in (
        ("project_members", "project_id", world.project_id),
        ("organization_members", "organization_id", world.organization_id),
    ):
        await execute(
            f"DELETE FROM {table} WHERE {column} = :v AND user_id = :u",
            {"v": value, "u": world.alice},
        )
    await _assert_refused_and_paused(world, schedule)


async def test_a_child_run_of_the_scheduled_run_is_refused_the_private_agent(world):
    agent = world.private_agent
    binding = await _binding(world, creator=world.alice, agent=agent)
    run, _ = await _fire(world, await _schedule(world, principal=binding, agent=agent))
    child = child_envelope(parent=run.envelope)
    for session_id in (None, run.session_id):
        with pytest.raises(AdmissionDenied):
            await world.admission.admit(
                envelope=child,
                session_id=session_id,
                agent_artifact_id=agent,
                boundary="child_run",
            )
