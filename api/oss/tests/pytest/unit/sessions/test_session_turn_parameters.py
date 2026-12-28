"""SessionTurn effective parameters boundary (#8902): runner-only, redacted, excluded."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from starlette.requests import Request

from agenta.sdk.agents.utils.effective_config import MAX_STAMPED_BYTES

from oss.src.apis.fastapi.sessions import router as sessions_router
from oss.src.apis.fastapi.sessions.models import (
    SessionTurnAppendRequest,
    SessionTurnResponse,
)
from oss.src.core.sessions.turns.dtos import HarnessKind, SessionTurn
from oss.tests.pytest.utils.principals import make_envelope


PROJECT_ID = uuid4()
USER_ID = uuid4()
STREAM_ID = uuid4()
TURN_ID = uuid4()


def _make_request() -> Request:
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/sessions/turns/",
        "headers": [],
        "query_string": b"",
    }
    request = Request(scope)
    request.state.project_id = PROJECT_ID
    request.state.user_id = USER_ID
    return request


def _sample_turn(parameters=None) -> SessionTurn:
    return SessionTurn(
        id=uuid4(),
        project_id=PROJECT_ID,
        session_id="sess-1",
        turn_id=TURN_ID,
        stream_id=STREAM_ID,
        turn_index=0,
        harness_kind=HarnessKind.PI,
        parameters=parameters,
    )


def _body(parameters=None) -> SessionTurnAppendRequest:
    return SessionTurnAppendRequest(
        session_id="sess-1",
        turn_id=TURN_ID,
        stream_id=STREAM_ID,
        turn_index=0,
        harness_kind=HarnessKind.PI,
        parameters=parameters,
    )


def _patch_router_guards(monkeypatch, *, runner_verified: bool):
    monkeypatch.setattr(
        sessions_router, "check_action_access", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        sessions_router, "allow_session_write", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(sessions_router, "session_was_missing", lambda **_: False)
    monkeypatch.setattr(
        sessions_router, "has_valid_runner_token", lambda _req: runner_verified
    )
    monkeypatch.setattr(
        sessions_router,
        "request_run_envelope",
        lambda _req: make_envelope(project_id=PROJECT_ID, principal_id=USER_ID),
    )


def test_session_turn_excludes_parameters_from_responses():
    turn = _sample_turn(parameters={"agent": {"llm": {"model": "openai/gpt-5"}}})
    assert "parameters" not in turn.model_dump()
    assert "parameters" not in turn.model_dump(mode="json")

    response = SessionTurnResponse(count=1, turn=turn)
    assert "parameters" not in response.model_dump(mode="json")["turn"]


@pytest.mark.asyncio
async def test_append_turn_stores_redacted_parameters_for_verified_runner(monkeypatch):
    _patch_router_guards(monkeypatch, runner_verified=True)
    turns_service = SimpleNamespace(append_turn=AsyncMock(return_value=_sample_turn()))
    router = sessions_router.SessionTurnsRouter(turns_service=turns_service)

    raw_params = {
        "agent": {
            "llm": {"model": "openai/gpt-5"},
            "mcps": [
                {
                    "name": "docs",
                    "connection": {
                        "url": "https://mcp.example.com",
                        "headers": {"Authorization": "Bearer secret"},
                        "credentials": {"token": "MY_VAULT_KEY"},
                    },
                }
            ],
        }
    }
    await router.append_turn(_make_request(), _body(parameters=raw_params))

    saved = turns_service.append_turn.await_args.kwargs["turn"].parameters
    assert saved["agent"]["llm"] == {"model": "openai/gpt-5"}
    connection = saved["agent"]["mcps"][0]["connection"]
    assert "headers" not in connection
    assert connection["credentials"] == {"token": "MY_VAULT_KEY"}


@pytest.mark.asyncio
async def test_append_turn_drops_parameters_for_non_runner_caller(monkeypatch):
    _patch_router_guards(monkeypatch, runner_verified=False)
    turns_service = SimpleNamespace(append_turn=AsyncMock(return_value=_sample_turn()))
    router = sessions_router.SessionTurnsRouter(turns_service=turns_service)

    await router.append_turn(
        _make_request(), _body(parameters={"agent": {"llm": {"model": "openai/gpt-5"}}})
    )

    assert turns_service.append_turn.await_args.kwargs["turn"].parameters is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "parameters",
    [
        {},
        {"agent": {"instructions": {"agents_md": "x" * (MAX_STAMPED_BYTES + 1)}}},
    ],
)
async def test_append_turn_drops_empty_or_oversized_parameters(monkeypatch, parameters):
    _patch_router_guards(monkeypatch, runner_verified=True)
    turns_service = SimpleNamespace(append_turn=AsyncMock(return_value=_sample_turn()))
    router = sessions_router.SessionTurnsRouter(turns_service=turns_service)

    await router.append_turn(_make_request(), _body(parameters=parameters))

    assert turns_service.append_turn.await_args.kwargs["turn"].parameters is None
