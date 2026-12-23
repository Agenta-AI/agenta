"""Tests for the edit permission on agent runs with the caller's own configuration."""

from __future__ import annotations

from types import SimpleNamespace
from typing import List
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from starlette.requests import Request

from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.engines.running.digest import run_configuration_digest
from agenta.sdk.engines.running.errors import (
    AgentConfigurationPermissionV0Error,
    NotAnAgentV0Error,
    PermissionCheckUnavailableV0Error,
    UnresolvedReferenceV0Error,
)
from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.middlewares.running import resolver as resolver_module
from agenta.sdk.middlewares.running.resolver import ResolverMiddleware
from agenta.sdk.models.workflows import WorkflowInvokeRequest, WorkflowRequestData

AGENT_URI = "agenta:builtin:agent:v0"
INLINE = {
    "sandbox": {"provider": "local"},
    "runner": {"permissions": {"default": "allow"}},
}


async def _agent_handler(**_kwargs):
    return "ran"


def _checker(allowed: bool, seen: List[str]):
    async def _check(action: str, *, configuration_digest=None) -> bool:
        seen.append(action)
        return allowed

    return _check


async def _run(request, *, checker=None, registered_uri=AGENT_URI):
    mw = ResolverMiddleware()
    call_next = AsyncMock(return_value="ran")
    with (
        routing_context_manager(RoutingContext(check_permission=checker)),
        running_context_manager(
            RunningContext(
                handler=_agent_handler,
                revision={"data": {"uri": registered_uri}},
            )
        ),
        tracing_context_manager(TracingContext()),
    ):
        await mw(request, call_next)
    return call_next


@pytest.fixture(autouse=True)
def _auth_on(monkeypatch):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_SERVES_REQUESTS", True)


@pytest.mark.asyncio
async def test_viewer_inline_agent_parameters_returns_403():
    seen: List[str] = []
    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=INLINE))
    with pytest.raises(AgentConfigurationPermissionV0Error) as exc_info:
        await _run(request, checker=_checker(False, seen))
    assert exc_info.value.code == 403
    assert seen == ["edit_workflows"]


@pytest.mark.asyncio
async def test_request_body_revision_with_another_uri_is_not_an_agent():
    """The agent route runs agent revisions only: another URI gets `NotAnAgentV0Error`."""
    request = WorkflowInvokeRequest(
        data=WorkflowRequestData(
            revision={"data": {"uri": "agenta:custom:other:v0", "parameters": INLINE}}
        )
    )
    with pytest.raises(NotAnAgentV0Error):
        await _run(request, checker=_checker(False, []))


@pytest.mark.asyncio
async def test_editor_inline_agent_parameters_runs():
    seen: List[str] = []
    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=INLINE))
    call_next = await _run(request, checker=_checker(True, seen))
    call_next.assert_awaited_once()
    assert seen == ["edit_workflows"]


@pytest.mark.asyncio
async def test_viewer_saved_revision_by_reference_runs(monkeypatch):
    async def _fake_resolve(**_kwargs):
        from agenta.sdk.models.workflows import WorkflowRevisionData

        return WorkflowRevisionData(uri=AGENT_URI, parameters=INLINE), {}, None

    monkeypatch.setattr(resolver_module, "resolve_references_with_info", _fake_resolve)
    seen: List[str] = []
    request = WorkflowInvokeRequest(
        references={"application": {"slug": "my-agent"}},
        data=WorkflowRequestData(inputs={}),
    )
    call_next = await _run(request, checker=_checker(False, seen))
    call_next.assert_awaited_once()
    assert "edit_workflows" not in seen


@pytest.mark.asyncio
async def test_missing_checker_fails_closed():
    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=INLINE))
    with pytest.raises(AgentConfigurationPermissionV0Error):
        await _run(request, checker=None)


@pytest.mark.asyncio
async def test_a_check_without_an_answer_is_refused_with_its_own_error():
    async def _broken(_action: str, **_kwargs) -> bool:
        raise RuntimeError("unreachable")

    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=INLINE))
    with pytest.raises(PermissionCheckUnavailableV0Error) as refused:
        await _run(request, checker=_broken)
    assert refused.value.code == 503


@pytest.mark.asyncio
async def test_non_agent_inline_parameters_are_not_checked():
    seen: List[str] = []
    request = WorkflowInvokeRequest(
        data=WorkflowRequestData(parameters={"prompt": {"messages": []}})
    )
    call_next = await _run(
        request,
        checker=_checker(False, seen),
        registered_uri="agenta:builtin:completion:v0",
    )
    call_next.assert_awaited_once()
    assert seen == []


# Every form `parse_uri` accepts for the managed agent: each one runs the same handler.
AGENT_URI_FORMS = [
    "agent",
    "builtin:agent",
    "agenta:builtin:agent",
    "agenta:builtin:agent:latest",
    AGENT_URI,
]


@pytest.mark.asyncio
@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
@pytest.mark.parametrize("registered_uri", ["agenta:builtin:completion:v0", None])
async def test_every_form_of_the_agent_uri_is_checked(uri, registered_uri):
    seen: List[str] = []
    request = WorkflowInvokeRequest(
        data=WorkflowRequestData(
            revision={"data": {"uri": uri, "parameters": INLINE}}, parameters=INLINE
        )
    )
    with pytest.raises(AgentConfigurationPermissionV0Error):
        await _run(
            request, checker=_checker(False, seen), registered_uri=registered_uri
        )
    assert seen == ["edit_workflows"]


@pytest.mark.asyncio
@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
async def test_every_form_of_a_registered_agent_uri_is_checked(uri):
    """The service registers the caller's revision when the body names one."""
    request = WorkflowInvokeRequest(data=WorkflowRequestData(parameters=INLINE))
    with pytest.raises(AgentConfigurationPermissionV0Error):
        await _run(request, checker=_checker(False, []), registered_uri=uri)


def test_is_agent_uri_matches_the_handler_lookup():
    from agenta.sdk.engines.running.utils import is_agent_uri, retrieve_handler

    agent = retrieve_handler(AGENT_URI)
    others = [
        None,
        "",
        " ",
        1,
        {},
        "chat",
        "agenta:builtin:chat:v0",
        "agenta:builtin:agents:v0",
        "agenta:custom:agent:v0",
        "user:custom:agent:v0",
        "agenta:builtin:agent:v0:extra",
    ]
    for uri in AGENT_URI_FORMS:
        assert is_agent_uri(uri)
        assert retrieve_handler(uri) is agent
    for uri in others:
        assert not is_agent_uri(uri)
        if isinstance(uri, str):
            assert retrieve_handler(uri) is not agent


# -- the digest the service sends with the check -------------------------------------------


@pytest.mark.asyncio
async def test_the_check_carries_the_digest_of_what_the_handler_gets():
    """Computed after the defaults are filled, not over the raw request."""
    sent = []

    async def _check(action, *, configuration_digest=None):
        sent.append(configuration_digest)
        return True

    references = {"workflow_revision": {"id": "019faa90-c0b6-7310-9ab1-a31268c2163e"}}
    request = WorkflowInvokeRequest(
        references=references,
        meta={"gateway_run_id": "run-1"},
        data=WorkflowRequestData(revision={"data": {"uri": AGENT_URI}}),
    )
    await _run(request, checker=_check)
    assert request.data.parameters
    assert sent == [
        run_configuration_digest(
            revision={"uri": AGENT_URI},
            parameters=request.data.parameters,
            references=references,
            run_id="run-1",
        )
    ]
    assert sent[0]


# -- a reference that does not load, or loads another kind ---------------------------------


def _by_reference(key="application", **data):
    return WorkflowInvokeRequest(
        references={key: {"slug": "saved"}}, data=WorkflowRequestData(**data)
    )


def _loads(monkeypatch, revision):
    async def _fake_resolve(**_kwargs):
        return revision, {}, None

    monkeypatch.setattr(resolver_module, "resolve_references_with_info", _fake_resolve)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "key",
    [
        "workflow",
        "application",
        "evaluator_variant",
        "workflow_revision",
        "environment",
    ],
)
@pytest.mark.parametrize("may_edit", [True, False])
async def test_a_reference_that_loads_nothing_is_refused(monkeypatch, key, may_edit):
    """Never the default agent, also not for an editor."""
    _loads(monkeypatch, None)
    with pytest.raises(UnresolvedReferenceV0Error) as refused:
        await _run(_by_reference(key), checker=_checker(may_edit, []))
    assert refused.value.code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("uri", ["agenta:builtin:auto_exact_match:v0", None])
async def test_a_saved_revision_of_another_kind_is_not_run_as_an_agent(
    monkeypatch, uri
):
    from agenta.sdk.models.workflows import WorkflowRevisionData

    _loads(monkeypatch, WorkflowRevisionData(uri=uri, parameters=INLINE))
    with pytest.raises(NotAnAgentV0Error) as refused:
        await _run(_by_reference(), checker=_checker(True, []))
    assert refused.value.code == 400


@pytest.mark.asyncio
@pytest.mark.parametrize("references", [None, {}, {"application": {}}])
async def test_a_run_without_a_named_agent_uses_the_registered_default(
    monkeypatch, references
):
    """The first message of a new, unsaved agent names nothing saved."""
    _loads(monkeypatch, None)
    request = WorkflowInvokeRequest(
        references=references, data=WorkflowRequestData(inputs={"messages": []})
    )
    call_next = await _run(request, checker=_checker(False, []))
    call_next.assert_awaited_once()


@pytest.mark.asyncio
async def test_the_playground_runs_a_draft_next_to_its_reference():
    call_next = await _run(_by_reference(parameters=INLINE), checker=_checker(True, []))
    call_next.assert_awaited_once()


@pytest.mark.asyncio
async def test_a_workflow_defined_in_code_keeps_its_own_configuration(monkeypatch):
    _loads(monkeypatch, None)
    call_next = await _run(
        _by_reference(), registered_uri="user:custom:module.mine:latest"
    )
    call_next.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer,error",
    [
        (httpx.ConnectError("down"), PermissionCheckUnavailableV0Error),
        (httpx.ReadTimeout("slow"), PermissionCheckUnavailableV0Error),
        (httpx.Response(500), PermissionCheckUnavailableV0Error),
        (httpx.Response(503), PermissionCheckUnavailableV0Error),
        (httpx.Response(429), PermissionCheckUnavailableV0Error),
        (httpx.Response(302), PermissionCheckUnavailableV0Error),
        (httpx.Response(200, text="<html>"), PermissionCheckUnavailableV0Error),
        (httpx.Response(401), AgentConfigurationPermissionV0Error),
        (httpx.Response(403), AgentConfigurationPermissionV0Error),
        (
            httpx.Response(200, json={"effect": "deny"}),
            AgentConfigurationPermissionV0Error,
        ),
    ],
)
async def test_only_a_real_no_says_that_the_permission_is_missing(
    monkeypatch, answer, error
):
    def _answer(request):
        if isinstance(answer, Exception):
            raise answer
        answer.request = request
        return answer

    client = httpx.AsyncClient
    monkeypatch.setattr(
        auth_module.httpx,
        "AsyncClient",
        lambda: client(transport=httpx.MockTransport(_answer)),
    )
    request = Request({"type": "http", "headers": [], "query_string": b""})

    async def _check(action, **kwargs):
        return await auth_module.check_permission(
            request, "http://api.test", action=action, **kwargs
        )

    with pytest.raises(error):
        await _run(
            WorkflowInvokeRequest(data=WorkflowRequestData(parameters=INLINE)),
            checker=_check,
        )


def _retrieves(monkeypatch, *, uri, flags):
    """The API's answer to a retrieve, for each reference family."""

    def _answer(request):
        kind = request.url.path.split("/")[-3].rstrip("s")
        revision = {"data": {"uri": uri, "parameters": INLINE}, "flags": flags}
        return httpx.Response(200, json={f"{kind}_revision": revision}, request=request)

    client = httpx.AsyncClient
    monkeypatch.setattr(
        resolver_module.httpx,
        "AsyncClient",
        lambda **_kwargs: client(transport=httpx.MockTransport(_answer)),
    )
    monkeypatch.setattr(
        resolver_module.ag,
        "async_api",
        SimpleNamespace(
            _client_wrapper=SimpleNamespace(_base_url="http://api.test/api")
        ),
    )


def _pinned(family):
    return WorkflowInvokeRequest(
        references={f"{family}_revision": {"id": str(uuid4())}},
        data=WorkflowRequestData(inputs={}),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("family", ["workflow", "application", "evaluator"])
async def test_an_agent_saved_as_an_evaluator_needs_the_edit_permission(
    monkeypatch, family
):
    _retrieves(monkeypatch, uri=AGENT_URI, flags={"is_evaluator": True})
    seen: List[str] = []
    with pytest.raises(AgentConfigurationPermissionV0Error):
        await _run(_pinned(family), checker=_checker(False, seen))
    assert seen == ["edit_workflows"]
    call_next = await _run(_pinned(family), checker=_checker(True, seen))
    call_next.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "flags", [{"is_application": True, "is_evaluator": False}, {}, None]
)
async def test_an_agent_without_the_evaluator_mark_runs(monkeypatch, flags):
    _retrieves(monkeypatch, uri=AGENT_URI, flags=flags)
    seen: List[str] = []
    call_next = await _run(_pinned("workflow"), checker=_checker(False, seen))
    call_next.assert_awaited_once()
    assert seen == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "uri",
    [
        "agenta:custom:code:v0",
        "agenta:builtin:auto_ai_critique:v0",
        "agenta:builtin:human:v0",
        "agenta:custom:hook:v0",
    ],
)
async def test_a_real_evaluator_asks_for_no_edit_permission(monkeypatch, uri):
    _retrieves(monkeypatch, uri=uri, flags={"is_evaluator": True})
    seen: List[str] = []
    call_next = await _run(
        _pinned("evaluator"), checker=_checker(False, seen), registered_uri=uri
    )
    call_next.assert_awaited_once()
    assert "edit_workflows" not in seen
