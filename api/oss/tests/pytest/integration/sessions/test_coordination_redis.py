"""Session ownership transitions using the production Redis scripts."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import pytest_asyncio
from agenta.sdk.models.workflows import WorkflowServiceRequestData
from oss.src.dbs.redis.sessions.coordination import RedisSessionCoordination
from oss.src.core.sessions.commands.service import SessionCommandsService
from oss.src.core.sessions.starts.service import SessionStartsService
from oss.src.core.sessions.starts.types import SessionStartNotDurable
from oss.src.core.sessions.streams.dtos import (
    SessionHeartbeatRequest,
    SessionStream,
    SessionStreamCommandRequest,
)
from oss.src.core.sessions.streams.service import SessionStreamsService
from oss.src.core.sessions.streams.types import SessionTurnInUse, SessionTurnMismatch
from oss.src.core.sharing.dtos import OWNERLESS_PROJECT_POLICY
from oss.src.dbs.redis.sessions import locks
from oss.src.utils.env import env
from oss.tests.pytest.utils.principals import make_envelope
from oss.tests.pytest.utils.sharing import NoopRunAdmission
from redis.asyncio import Redis

pytestmark = pytest.mark.asyncio


@pytest.fixture
def project_id():
    return uuid4()


@pytest_asyncio.fixture
async def redis(project_id):
    if not env.redis.uri_volatile:
        pytest.skip("Redis is not configured")
    async with Redis.from_url(env.redis.uri_volatile) as client:
        try:
            yield client
        finally:
            async for key in client.scan_iter(match=f"*:{project_id}:*"):
                await client.delete(key)


async def test_expired_request_holder_cannot_release_a_retry(redis, project_id):
    starts = SessionStartsService(
        inputs_service=AsyncMock(),
        executions_dao=AsyncMock(),
        workflows_service=AsyncMock(),
        run_admission=NoopRunAdmission(),
        coordination=RedisSessionCoordination(redis),
    )

    def claim():
        return starts._start_lock(project_id=project_id, lock_id="request", attempts=1)

    async with claim():
        with pytest.raises(SessionStartNotDurable):
            async with claim():
                pytest.fail("another holder entered")
        await redis.pexpire(f"agenta:session-start:{project_id}:request", 0)
        retry = claim()
        await retry.__aenter__()
    try:
        with pytest.raises(SessionStartNotDurable):
            async with claim():
                pytest.fail("stale release removed the retry")
    finally:
        await retry.__aexit__(None, None, None)
    async with claim():
        pass


@pytest.fixture
def streams(redis, project_id):
    dao = AsyncMock()
    row = SessionStream(id=uuid4(), project_id=project_id, session_id="test")
    dao.get_by_session_id.return_value = row
    dao.update.return_value = row
    return SessionStreamsService(
        streams_dao=dao, coordination=RedisSessionCoordination(redis)
    )


@pytest.fixture
def command(streams, project_id):
    user_id = uuid4()

    async def send(**kwargs):
        return await streams.command(
            project_id=project_id,
            user_id=user_id,
            envelope=None,
            access=OWNERLESS_PROJECT_POLICY,
            request=SessionStreamCommandRequest(session_id="test", **kwargs),
        )

    return send


async def test_competing_starts_then_recovery_and_delayed_stop(
    redis, project_id, streams, command
):
    data = WorkflowServiceRequestData(inputs={"message": "start"})
    results = await asyncio.gather(
        command(data=data), command(data=data), return_exceptions=True
    )
    (winner,) = [r for r in results if not isinstance(r, BaseException)]
    assert sum(isinstance(r, SessionTurnInUse) for r in results) == 1
    scope = {"project_id": str(project_id), "session_id": "test"}
    assert await locks.get_running_owner(redis, **scope) == winner.turn_id
    assert await locks.release_watchdog_turn(
        redis, **scope, turn_id=winner.turn_id
    ) == (True, True)
    retry = await command(data=data)
    assert retry.turn_id != winner.turn_id
    with pytest.raises(SessionTurnMismatch):
        await command(expected_execution_id=winner.turn_id)
    executions = AsyncMock()
    stale = {
        "project_id": project_id,
        "session_id": "test",
        "execution_id": winner.turn_id,
    }
    executions.list_redis_unreconciled.return_value = [SimpleNamespace(**stale)]
    commands = SessionCommandsService(
        commands_dao=AsyncMock(),
        streams_service=streams,
        interactions_service=AsyncMock(),
        delivery=AsyncMock(),
        executions_dao=executions,
        coordination=RedisSessionCoordination(redis),
    )
    assert await commands.repair_terminal_redis() == 1
    executions.mark_redis_reconciled.assert_awaited_once_with(**stale)
    assert await locks.get_alive_owner(redis, **scope) == retry.turn_id
    assert await locks.get_running_owner(redis, **scope) == retry.turn_id
    assert not await locks.is_turn_superseded(redis, **scope, turn_id=retry.turn_id)
    stopped = await command(expected_execution_id=retry.turn_id)
    assert stopped.cancelled_turn_ids == [retry.turn_id]


async def test_replaced_watcher_cannot_detach_the_new_one(
    redis, project_id, streams, command
):
    old = await command(force=True)
    current = await command(force=True)
    await streams.detach(
        project_id=project_id,
        user_id=None,
        session_id="test",
        watcher_id=old.watcher_id,
    )
    assert (
        await locks.get_attached_owner(
            redis, project_id=str(project_id), session_id="test"
        )
        == current.watcher_id
    )


async def test_approval_resume_rejects_displaced_heartbeat(redis, project_id, streams):
    envelope = make_envelope()

    async def beat(turn, running=True):
        return await streams.heartbeat(
            project_id=project_id,
            request=SessionHeartbeatRequest(
                session_id="test", replica_id="runner", turn_id=turn, is_running=running
            ),
            envelope=envelope,
            access=OWNERLESS_PROJECT_POLICY,
            run_admission=NoopRunAdmission(),
            admission_envelope=envelope,
        )

    await beat("old")
    await beat("old", False)
    await beat("approval")
    await beat("approval", False)
    scope = {"project_id": str(project_id), "session_id": "test"}
    assert await locks.get_running_owner(redis, **scope) is None
    assert not (await beat("old")).is_current_turn
    assert await locks.get_alive_owner(redis, **scope) == "approval"
    assert (await beat("resume")).is_current_turn
    assert await locks.get_running_owner(redis, **scope) == "resume"
