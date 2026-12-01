"""`POST /sessions/feedback/query` checks the session's view access, never
`VIEW_SPANS`, and answers a hidden session as an unknown one."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException, Request

import oss.src.apis.fastapi.sessions.router as router_module
from oss.src.apis.fastapi.sessions.models import SessionFeedbackQueryRequest
from oss.src.apis.fastapi.sessions.router import SessionFeedbackRouter
from oss.src.core.access.context import _request_memo
from oss.src.core.access.permissions.types import Permission

_PROJECT = uuid4()
_USER = uuid4()


@pytest.fixture
def memo():
    token = _request_memo.set({})
    yield
    _request_memo.reset(token)


def _request() -> Request:
    request = Request({"type": "http", "method": "POST", "path": "/", "headers": []})
    request.state.project_id = str(_PROJECT)
    request.state.user_id = str(_USER)
    request.state.organization_id = str(uuid4())
    return request


@pytest.fixture
def checked(monkeypatch) -> list:
    permissions: list = []

    async def check(**kwargs):
        permissions.append(kwargs["permission"])
        return True

    monkeypatch.setattr(router_module, "check_action_access", check)
    return permissions


async def test_a_viewer_of_the_session_reads_their_feedback(monkeypatch, memo, checked):
    allow = AsyncMock(return_value=True)
    monkeypatch.setattr(router_module, "allow_resource", allow)
    service = AsyncMock()
    service.query_session_feedback.return_value = []
    router = SessionFeedbackRouter(simple_traces_service=service)

    response = await router.query_session_feedback(
        _request(), SessionFeedbackQueryRequest(session_id="s-lea")
    )

    assert response.count == 0 and response.annotations == []
    assert checked == [Permission.VIEW_SESSIONS]
    assert allow.await_args.kwargs["action"] == Permission.VIEW_SESSIONS
    service.query_session_feedback.assert_awaited_once_with(
        project_id=_PROJECT, user_id=_USER, session_id="s-lea"
    )


async def test_a_hidden_session_reads_an_unknown_id(monkeypatch, memo, checked):
    monkeypatch.setattr(router_module, "allow_resource", AsyncMock(return_value=False))
    service = AsyncMock()
    service.query_session_feedback.return_value = []
    router = SessionFeedbackRouter(simple_traces_service=service)

    response = await router.query_session_feedback(
        _request(), SessionFeedbackQueryRequest(session_id="s-lea")
    )

    assert response.count == 0
    session_id = service.query_session_feedback.await_args.kwargs["session_id"]
    assert session_id != "s-lea" and session_id.startswith("hidden-")


async def test_no_view_sessions_capability_is_forbidden(monkeypatch, memo):
    monkeypatch.setattr(
        router_module, "check_action_access", AsyncMock(return_value=False)
    )
    service = AsyncMock()
    router = SessionFeedbackRouter(simple_traces_service=service)

    with pytest.raises(HTTPException) as error:
        await router.query_session_feedback(
            _request(), SessionFeedbackQueryRequest(session_id="s-lea")
        )

    assert error.value.status_code == 403
    service.query_session_feedback.assert_not_awaited()
