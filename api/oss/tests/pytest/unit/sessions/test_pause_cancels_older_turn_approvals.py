"""A turn that pauses for approval cancels the approvals still open from older turns.

The approval inbox then holds one turn only, so "Approve all" answers one execution. The
cancel is a cancel (status `cancelled`, an `interaction_response` record with outcome
`cancelled`), never a deny. It spares the pausing turn's own gates, other kinds of gates,
gates a live resume carried into the pausing turn, and every gate of another session (a child
session has its own session id).

The sweep cases run the real DAO against Postgres, because the filter IS the SQL.
"""

import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import text

import oss.src.dbs.postgres.shared.engine as engine_module
import oss.src.models.db_models  # noqa: F401
from oss.src.apis.fastapi.sessions import router as router_module
from oss.src.core.sessions.interactions.dtos import (
    SessionInteraction,
    SessionInteractionCreate,
    SessionInteractionKind,
    SessionInteractionQuery,
    SessionInteractionStatus,
)
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.dbs.postgres.sessions.interactions.dao import SessionInteractionsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.tests.pytest.utils.principals import make_envelope


class _RecordingPublisher:
    def __init__(self):
        self.statuses = []

    async def interaction(self, *, project_id, session_id, status, interactions=None):
        self.statuses.append((session_id, status))


class _RecordingRecords:
    def __init__(self):
        self.events = []

    async def append_many(self, *, events):
        self.events.extend(events)
        return []


@pytest.fixture
async def _fresh_engine():
    if engine_module._transactions_engine is not None:
        await engine_module._transactions_engine.close()
    engine_module._transactions_engine = None
    yield
    if engine_module._transactions_engine is not None:
        await engine_module._transactions_engine.close()
        engine_module._transactions_engine = None


@pytest.fixture
async def scope(_fresh_engine):
    engine = get_transactions_engine()
    user_id = uuid.uuid4()
    organization_id = uuid.uuid4()
    workspace_id = uuid.uuid4()
    project_id = uuid.uuid4()
    async with engine.session() as session:
        await session.execute(
            text(
                "INSERT INTO users (id, uid, username, email) "
                "VALUES (:id, :uid, :username, :email)"
            ),
            {
                "id": user_id,
                "uid": str(user_id),
                "username": "pause-sweep-test",
                "email": f"pause-sweep-{user_id.hex[:8]}@example.com",
            },
        )
        await session.execute(
            text(
                "INSERT INTO organizations (id, name, owner_id) "
                "VALUES (:id, :name, :owner_id)"
            ),
            {"id": organization_id, "name": "pause-sweep-org", "owner_id": user_id},
        )
        await session.execute(
            text(
                "INSERT INTO workspaces (id, name, organization_id) "
                "VALUES (:id, :name, :organization_id)"
            ),
            {
                "id": workspace_id,
                "name": "pause-sweep-workspace",
                "organization_id": organization_id,
            },
        )
        await session.execute(
            text(
                "INSERT INTO projects "
                "(id, project_name, workspace_id, organization_id) "
                "VALUES (:id, :project_name, :workspace_id, :organization_id)"
            ),
            {
                "id": project_id,
                "project_name": "pause-sweep-project",
                "workspace_id": workspace_id,
                "organization_id": organization_id,
            },
        )
        await session.commit()

    publisher = _RecordingPublisher()
    records = _RecordingRecords()
    service = SessionInteractionsService(
        interactions_dao=SessionInteractionsDAO(engine=engine),
        watch_publisher=publisher,
        records_service=records,
    )
    yield SimpleNamespace(
        project_id=project_id,
        session_id=f"pause-sweep-{project_id.hex[:12]}",
        child_session_id=f"pause-sweep-child-{project_id.hex[:12]}",
        service=service,
        publisher=publisher,
        records=records,
    )


async def _gate(
    scope,
    *,
    token,
    turn_id,
    session_id=None,
    kind=SessionInteractionKind.user_approval,
    supersede=False,
):
    return await scope.service.create_interaction(
        project_id=scope.project_id,
        interaction=SessionInteractionCreate(
            project_id=scope.project_id,
            session_id=session_id or scope.session_id,
            turn_id=turn_id,
            token=token,
            kind=kind,
        ),
        envelope=make_envelope(),
        supersede_older_turns=supersede,
    )


async def _statuses(scope, session_id=None):
    rows = await scope.service.query_interactions(
        project_id=scope.project_id,
        query=SessionInteractionQuery(session_id=session_id or scope.session_id),
    )
    return {row.token: row.status for row in rows}


@pytest.mark.integration
@pytest.mark.asyncio
async def test_a_paused_turn_cancels_older_turn_approvals_and_spares_the_rest(scope):
    await _gate(scope, token="old-approval", turn_id="turn-1")
    await _gate(
        scope,
        token="old-input",
        turn_id="turn-1",
        kind=SessionInteractionKind.user_input,
    )
    await _gate(
        scope,
        token="child-approval",
        turn_id="turn-1",
        session_id=scope.child_session_id,
    )

    await _gate(scope, token="new-approval-1", turn_id="turn-2", supersede=True)
    await _gate(scope, token="new-approval-2", turn_id="turn-2", supersede=True)

    assert await _statuses(scope) == {
        "old-approval": SessionInteractionStatus.cancelled,
        "old-input": SessionInteractionStatus.pending,
        "new-approval-1": SessionInteractionStatus.pending,
        "new-approval-2": SessionInteractionStatus.pending,
    }
    assert await _statuses(scope, scope.child_session_id) == {
        "child-approval": SessionInteractionStatus.pending,
    }

    # Recorded as cancelled, never as a verdict, and only for the superseded gate.
    assert [event.attributes["id"] for event in scope.records.events] == [
        "old-approval"
    ]
    payload = scope.records.events[0].attributes["payload"]
    assert payload["outcome"] == "cancelled"
    assert payload["turnId"] == "turn-1"
    assert "commandId" not in payload
    assert (scope.session_id, "resolved") in scope.publisher.statuses
    assert (scope.child_session_id, "resolved") not in scope.publisher.statuses


@pytest.mark.integration
@pytest.mark.asyncio
async def test_gates_a_live_resume_carried_into_the_turn_stay_open(scope):
    await _gate(scope, token="answered", turn_id="turn-1")
    await _gate(scope, token="carried", turn_id="turn-1")
    await _gate(scope, token="abandoned", turn_id="turn-0")

    # Turn start: the live resume of turn-2 owns turn-1's parked set.
    await scope.service.cancel_session_pending(
        project_id=scope.project_id,
        session_id=scope.session_id,
        except_turn_id="turn-2",
        except_tokens=["answered", "carried"],
    )
    assert (await _statuses(scope))["abandoned"] == SessionInteractionStatus.cancelled

    await _gate(scope, token="new-approval", turn_id="turn-2", supersede=True)

    statuses = await _statuses(scope)
    assert statuses["carried"] == SessionInteractionStatus.pending
    assert statuses["answered"] == SessionInteractionStatus.pending
    assert statuses["new-approval"] == SessionInteractionStatus.pending

    # A later turn that does not carry them supersedes them.
    await _gate(scope, token="newest-approval", turn_id="turn-3", supersede=True)

    statuses = await _statuses(scope)
    assert statuses["carried"] == SessionInteractionStatus.cancelled
    assert statuses["new-approval"] == SessionInteractionStatus.cancelled
    assert statuses["newest-approval"] == SessionInteractionStatus.pending


@pytest.mark.integration
@pytest.mark.asyncio
async def test_without_supersede_a_create_cancels_nothing(scope):
    await _gate(scope, token="old-approval", turn_id="turn-1")
    await _gate(scope, token="late-approval", turn_id="turn-2")

    assert await _statuses(scope) == {
        "old-approval": SessionInteractionStatus.pending,
        "late-approval": SessionInteractionStatus.pending,
    }


def _created(kind):
    return SessionInteraction(
        id=uuid.uuid4(),
        session_id="s",
        turn_id="turn-2",
        token="tok",
        kind=kind,
        status=SessionInteractionStatus.pending,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind, swept",
    [
        (SessionInteractionKind.user_approval, True),
        (SessionInteractionKind.user_input, False),
        (SessionInteractionKind.client_tool, False),
    ],
)
async def test_only_an_approval_gate_starts_the_sweep(kind, swept):
    dao = AsyncMock()
    dao.create_interaction = AsyncMock(return_value=_created(kind))
    dao.cancel_session_pending = AsyncMock(return_value=[])
    service = SessionInteractionsService(interactions_dao=dao)

    await service.create_interaction(
        project_id=uuid.uuid4(),
        interaction=SessionInteractionCreate(
            project_id=uuid.uuid4(),
            session_id="s",
            turn_id="turn-2",
            token="tok",
            kind=kind,
        ),
        envelope=make_envelope(),
        supersede_older_turns=True,
    )

    assert dao.cancel_session_pending.await_count == (1 if swept else 0)
    if swept:
        kwargs = dao.cancel_session_pending.await_args.kwargs
        assert kwargs["session_id"] == "s"
        assert kwargs["except_turn_id"] == "turn-2"
        assert kwargs["except_carried_into_turn_id"] == "turn-2"
        assert kwargs["kinds"] == [SessionInteractionKind.user_approval]


@pytest.mark.asyncio
async def test_a_failed_sweep_does_not_fail_the_create():
    dao = AsyncMock()
    created = _created(SessionInteractionKind.user_approval)
    dao.create_interaction = AsyncMock(return_value=created)
    dao.cancel_session_pending = AsyncMock(side_effect=RuntimeError("db down"))
    service = SessionInteractionsService(interactions_dao=dao)

    result = await service.create_interaction(
        project_id=uuid.uuid4(),
        interaction=SessionInteractionCreate(
            project_id=uuid.uuid4(),
            session_id="s",
            turn_id="turn-2",
            token="tok",
            kind=SessionInteractionKind.user_approval,
        ),
        envelope=make_envelope(),
        supersede_older_turns=True,
    )

    assert result is created


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "owner, turn_id, current",
    [
        ("turn-2", "turn-2", True),
        (None, "turn-2", True),
        # A late create from a replaced turn must not sweep the newer turn's gates.
        ("turn-3", "turn-2", False),
        ("turn-2", None, False),
    ],
)
async def test_only_the_alive_turn_supersedes(owner, turn_id, current):
    router = object.__new__(router_module.InteractionsRouter)
    with (
        patch.object(router_module, "get_alive_owner", AsyncMock(return_value=owner)),
        patch.object(router_module, "get_lock_engine", lambda: None),
    ):
        assert (
            await router._is_session_current_turn(
                project_id=uuid.uuid4(), session_id="s", turn_id=turn_id
            )
            is current
        )


@pytest.mark.asyncio
async def test_a_redis_error_does_not_supersede():
    router = object.__new__(router_module.InteractionsRouter)
    with (
        patch.object(
            router_module,
            "get_alive_owner",
            AsyncMock(side_effect=ConnectionError("redis down")),
        ),
        patch.object(router_module, "get_lock_engine", lambda: None),
    ):
        assert (
            await router._is_session_current_turn(
                project_id=uuid.uuid4(), session_id="s", turn_id="turn-2"
            )
            is False
        )
