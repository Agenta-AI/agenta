"""`POST /services/invoke/...`: an agent run with the caller's own configuration needs
`edit_workflows`. The permission checks are the real ones; only the role answer is faked."""

import json

import httpx
import pytest

import oss.src.middlewares.auth as auth_module
from oss.src.apis.fastapi.access import router as access_router_module
from oss.src.apis.fastapi.services.router import (
    ALLOWED_SERVICES_PATHS,
    runs_inline_agent_config,
)
from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.utils.env import env
from oss.tests.pytest.unit.services.test_services_invoke_route import (
    SECRET_KEY,
    SERVICES_BASE_URL,
    _build_invoke_app,
    _install_mint_spy,
)

AGENT_PATH = "agent/v0/invoke"
AGENT_REVISION = {"data": {"uri": "agenta:builtin:agent:v0"}}
OTHER_REVISION = {"data": {"uri": "agenta:builtin:chat:v0"}}
PARAMETERS = {"agent": {"instructions": "changed"}}
INPUTS = {"messages": []}

INLINE_AGENT_CASES = [
    pytest.param(AGENT_PATH, {"parameters": PARAMETERS}, id="agent-parameters"),
    pytest.param(AGENT_PATH, {"revision": AGENT_REVISION}, id="agent-revision"),
    pytest.param(AGENT_PATH, {"revision": OTHER_REVISION}, id="agent-other-uri"),
    pytest.param("chat/v0/invoke", {"revision": AGENT_REVISION}, id="chat-path"),
    pytest.param("invoke", {"revision": AGENT_REVISION}, id="bare-path"),
    pytest.param("invoke", {"revision": AGENT_REVISION["data"]}, id="flat-revision"),
    *(
        pytest.param(path, {"revision": revision, "parameters": PARAMETERS}, id=name)
        for uri in ("agent", "builtin:agent", "agenta:builtin:agent")
        for path in ("invoke", "chat/v0/invoke")
        for name, revision in (
            (f"{path}-{uri}", {"data": {"uri": uri}}),
            (f"{path}-{uri}-flat", {"uri": uri}),
        )
    ),
]

ALLOWED_CASES = [
    pytest.param(AGENT_PATH, {"inputs": INPUTS}, id="agent-by-reference"),
    pytest.param(
        AGENT_PATH,
        {"inputs": INPUTS, "parameters": {}, "revision": None},
        id="agent-empty-config",
    ),
    pytest.param("chat/v0/invoke", {"parameters": {"prompt": {}}}, id="chat-prompt"),
    pytest.param("chat/v0/invoke", {"revision": OTHER_REVISION}, id="chat-revision"),
    pytest.param("invoke", {"parameters": {"prompt": {}}}, id="bare-prompt"),
    pytest.param("invoke", {"revision": OTHER_REVISION["data"]}, id="bare-flat"),
]


def _allow_actions(monkeypatch, *allowed):
    asked = []

    class _Access:
        async def check_request(self, *, access, action, project_id):
            asked.append(action.value)
            ok = action.value in allowed
            return Decision(
                allowed=ok,
                reason=DecisionReason.ROLE if ok else DecisionReason.MISSING_CAPABILITY,
            )

    monkeypatch.setattr(auth_module, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", SECRET_KEY)
    monkeypatch.setattr(env.agenta, "services_url", SERVICES_BASE_URL)
    monkeypatch.setattr(access_router_module, "get_access_service", lambda: _Access())
    return asked


async def _post(services_path, content):
    upstream = []

    def _handler(request: httpx.Request) -> httpx.Response:
        upstream.append(request)
        return httpx.Response(200, content=b"ok")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler)
        )
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        response = await client.post(
            f"/api/services/invoke/{services_path}", content=content
        )
    return response, upstream


def _body(data):
    return json.dumps(
        {"references": {"application": {"slug": "a"}}, "data": data}
    ).encode()


@pytest.mark.parametrize(("services_path", "data"), INLINE_AGENT_CASES)
async def test_inline_agent_config_is_refused_without_the_edit_permission(
    monkeypatch, services_path, data
):
    asked = _allow_actions(monkeypatch, "run_service")
    mint_calls, _ = _install_mint_spy(monkeypatch)

    response, upstream = await _post(services_path, _body(data))

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "access_denied"
    assert asked == ["run_service", "edit_workflows"]
    assert mint_calls == []
    assert upstream == []


@pytest.mark.parametrize(("services_path", "data"), INLINE_AGENT_CASES)
async def test_inline_agent_config_is_forwarded_with_the_edit_permission(
    monkeypatch, services_path, data
):
    _allow_actions(monkeypatch, "run_service", "edit_workflows")

    response, upstream = await _post(services_path, _body(data))

    assert response.status_code == 200
    assert [request.content for request in upstream] == [_body(data)]


@pytest.mark.parametrize(("services_path", "data"), ALLOWED_CASES)
async def test_other_runs_need_only_the_run_permission(
    monkeypatch, services_path, data
):
    asked = _allow_actions(monkeypatch, "run_service")

    response, upstream = await _post(services_path, _body(data))

    assert response.status_code == 200
    assert len(upstream) == 1
    assert asked == ["run_service"]


@pytest.mark.parametrize("services_path", sorted(ALLOWED_SERVICES_PATHS))
@pytest.mark.parametrize(
    "content",
    [
        b"not json",
        b"[]",
        b'{"data": "text"}',
        b'{"data": {"revision": "text"}}',
        b'{"data": {"revision": {"data": "text"}}}',
        b"[" * 100_000,
    ],
)
def test_an_unreadable_body_counts_as_inline_config(services_path, content):
    assert runs_inline_agent_config(services_path, content)


@pytest.mark.parametrize("content", [b"", b"{}", b'{"data": null}'])
def test_a_body_without_config_is_not_inline_config(content):
    assert not runs_inline_agent_config(AGENT_PATH, content)
