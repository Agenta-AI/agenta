"""What the agent app sends when it exchanges a caller's credential.

This is the hop the product actually takes: the browser (or the release gate) posts to the
agent service with the END USER's ApiKey, and the service exchanges it at
`/access/permissions/check` for the credential a run uses to read the project's secrets.
Nothing about that ApiKey says a run is starting, and the exchange route is publicly
reachable, so the platform's own secret is what distinguishes this hop from a browser
asking for a credential directly. Drop it and every run against a write-only secret
resolves to the redacted shape and fails; leak it and the guarantee is gone. Hence a test
on the real app, not just on the middleware in isolation.
"""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

import agenta as ag
from agenta.sdk.decorators import routing as routing_module
from agenta.sdk.middlewares.routing import auth as auth_middleware
from agenta.sdk.middlewares.routing.forwarding import ForwardStreamErrorMiddleware

import oss.src as oss_src
from oss.src import (
    FORWARD_USER_RUNS,
    forward_user_runs_enabled,
    parse_forward_user_runs,
)
from oss.src.agent import agent_v0_app
from oss.src.agent.app import create_agent_app
from oss.src.chat import chat_v0_app, create_chat_app
from oss.src.completion import completion_v0_app, create_completion_app
from oss.src import managed as managed_module

REAL_ASYNC_CLIENT = httpx.AsyncClient


class _FakeResponse:
    def __init__(self, body: Dict[str, Any]) -> None:
        self.status_code = 200
        self._body = body
        self.headers: Dict[str, str] = {}

    def json(self) -> Dict[str, Any]:
        return self._body


class _RecordingClient:
    """Stands in for the httpx client the exchange uses, keeping the headers it saw."""

    last_headers: Optional[Dict[str, str]] = None

    async def __aenter__(self) -> "_RecordingClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        return None

    async def get(self, *args: Any, **kwargs: Any) -> _FakeResponse:
        type(self).last_headers = kwargs.get("headers")
        return _FakeResponse(
            {"effect": "allow", "credentials": "Secret granted-run-credential"}
        )


class _AuthHttpxProxy:
    """Module proxy so patching auth_middleware.httpx does not mutate global httpx."""

    AsyncClient = _RecordingClient

    def __getattr__(self, name: str) -> Any:
        return getattr(httpx, name)


@pytest.fixture(name="exchange")
def _exchange(monkeypatch):
    monkeypatch.setattr(auth_middleware, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_middleware, "_CACHE_ENABLED", False)
    monkeypatch.setattr(auth_middleware, "httpx", _AuthHttpxProxy())
    _RecordingClient.last_headers = None
    return _RecordingClient


def _post(client: TestClient):
    return client.post(
        "/runtime/subscription-status",
        json={"harness": "codex"},
        headers={"Authorization": "ApiKey caller-key"},
    )


def test_the_service_proves_what_it_is_when_it_exchanges_a_users_key(
    exchange, monkeypatch
):
    monkeypatch.setattr(auth_middleware, "_RUNTIME_KEY", "runtime-key-for-tests")

    _post(TestClient(agent_v0_app))

    headers = exchange.last_headers or {}
    assert headers.get("X-Agenta-Runtime-Key") == "runtime-key-for-tests"
    # The user's own credential still travels: the key says which RUNTIME is asking, it
    # does not change WHO is asking.
    assert headers.get("Authorization") == "ApiKey caller-key"


def test_a_service_without_the_key_sends_none(exchange, monkeypatch):
    # Such a deployment gets an ungranted credential and cannot run against write-only
    # secrets — it must not send an empty header a comparison might accept.
    monkeypatch.setattr(auth_middleware, "_RUNTIME_KEY", "")

    _post(TestClient(agent_v0_app))

    assert "X-Agenta-Runtime-Key" not in (exchange.last_headers or {})


def test_parse_forward_user_runs_and_read_once_at_start(monkeypatch):
    for truthy in (None, "", "   ", "true", "TRUE", "1", "yes", "on", "anything"):
        assert parse_forward_user_runs(truthy) is True

    for falsy in (
        "false",
        "FALSE",
        "  False \t",
        "0",
        " 0 ",
        "no",
        "NO",
        "\tNo\n",
        "off",
        "OFF",
        " off ",
    ):
        assert parse_forward_user_runs(falsy) is False

    initial = forward_user_runs_enabled()
    assert initial is FORWARD_USER_RUNS
    # The env var is read once at start; later env changes do not flip the flag.
    monkeypatch.setenv(
        "AGENTA_SERVICES_FORWARD_USER_RUNS", "false" if initial else "true"
    )
    assert forward_user_runs_enabled() is initial


def _auth_middleware_forward_flag(app) -> bool:
    for middleware in app.user_middleware:
        if middleware.cls is auth_middleware.AuthMiddleware:
            return bool(middleware.kwargs.get("forward_user_runs", False))
    raise AssertionError("AuthMiddleware not registered on app")


def test_all_services_apps_receive_forward_user_runs_flag(monkeypatch):
    from entrypoints import main as entrypoints_main

    managed_apps = [
        value for name, value in vars(managed_module).items() if name.endswith("_app")
    ]
    assert len(managed_apps) == 22

    assert (
        any(
            m.cls is ForwardStreamErrorMiddleware
            for m in entrypoints_main.app.user_middleware
        )
        is FORWARD_USER_RUNS
    )
    if FORWARD_USER_RUNS:
        assert (
            entrypoints_main.app.user_middleware[0].cls is ForwardStreamErrorMiddleware
        )

    for service_app in (
        entrypoints_main.services_app,
        agent_v0_app,
        chat_v0_app,
        completion_v0_app,
        *managed_apps,
    ):
        assert service_app.state.forward_user_runs is FORWARD_USER_RUNS
        assert _auth_middleware_forward_flag(service_app) is FORWARD_USER_RUNS
        if FORWARD_USER_RUNS:
            assert service_app.user_middleware[0].cls is ForwardStreamErrorMiddleware
        else:
            assert not any(
                m.cls is ForwardStreamErrorMiddleware
                for m in service_app.user_middleware
            )

    # Verify the factories propagate the shared flag when switched off.
    monkeypatch.setattr(oss_src, "FORWARD_USER_RUNS", False)

    async def _noop():
        return "ok"

    for rebuilt in (
        create_agent_app(),
        create_chat_app(),
        create_completion_app(),
        managed_module._create_managed_service(_noop),
    ):
        assert rebuilt.state.forward_user_runs is False
        assert _auth_middleware_forward_flag(rebuilt) is False
        assert not any(
            m.cls is ForwardStreamErrorMiddleware for m in rebuilt.user_middleware
        )


class _ForwardBridge:
    def __init__(self, handler=None) -> None:
        self._real = REAL_ASYNC_CLIENT()
        self._handler = handler
        self.requests: List[httpx.Request] = []

    def build_request(
        self, method: str, url: str, *, content: bytes = b"", headers=None
    ):
        return self._real.build_request(method, url, content=content, headers=headers)

    async def send(self, request: httpx.Request, *, stream: bool = False):
        assert stream is True
        self.requests.append(request)
        if self._handler is not None:
            return await self._handler(request)
        return httpx.Response(
            200,
            headers=[(b"content-type", b"application/json")],
            content=b'{"forwarded":true}',
        )

    async def aclose(self) -> None:
        await self._real.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("request_path", "expected_services_path"),
    [
        ("/invoke", "invoke"),
        ("/services/invoke", "invoke"),
        ("/agent/v0/invoke", "agent/v0/invoke"),
        ("/services/agent/v0/invoke", "agent/v0/invoke"),
    ],
)
@pytest.mark.parametrize(
    ("headers", "expected_auth", "expected_cookie"),
    [
        ({"X-AG-Credentials": "ApiKey xag-1"}, "ApiKey xag-1", None),
        ({"Authorization": "ApiKey auth-1"}, "ApiKey auth-1", None),
        (
            {"Cookie": "sAccessToken=cookie-1; other=drop"},
            None,
            "sAccessToken=cookie-1",
        ),
        (
            {
                "X-AG-Credentials": "ApiKey xag-wins",
                "Authorization": "ApiKey auth-loses",
            },
            "ApiKey xag-wins",
            None,
        ),
        (
            {
                "Authorization": "ApiKey auth-loses",
                "X-AG-Credentials": "ApiKey xag-wins",
            },
            "ApiKey xag-wins",
            None,
        ),
        (
            {
                "Authorization": "ApiKey auth-wins",
                "Cookie": "sAccessToken=cookie-loses",
            },
            "ApiKey auth-wins",
            None,
        ),
        (
            {
                "Cookie": "sAccessToken=cookie-loses",
                "Authorization": "ApiKey auth-wins",
            },
            "ApiKey auth-wins",
            None,
        ),
    ],
)
async def test_services_entrypoint_forwards_root_and_v0_invoke(
    exchange,
    monkeypatch,
    request_path,
    expected_services_path,
    headers,
    expected_auth,
    expected_cookie,
):
    from entrypoints import main as entrypoints_main

    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)
    monkeypatch.setattr(auth_middleware, "_RUNTIME_KEY", "runtime-key-for-tests")
    monkeypatch.delenv("AGENTA_SERVICES_PATH_PREFIX", raising=False)
    monkeypatch.setattr(entrypoints_main.app, "middleware_stack", None)
    monkeypatch.setattr(entrypoints_main.services_app, "middleware_stack", None)
    monkeypatch.setattr(agent_v0_app, "middleware_stack", None)

    bridge = _ForwardBridge()
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda: bridge,
    )

    local_calls: List[str] = []

    async def _never_invoke(**_kwargs):
        local_calls.append("called")
        return "should-not-run"

    monkeypatch.setattr(entrypoints_main, "invoke_workflow", _never_invoke)

    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=entrypoints_main.app),
        base_url="http://services.test",
    ) as client:
        resp = await asyncio.wait_for(
            client.post(
                f"{request_path}?mock=hello&workspace_id=drop-me",
                headers={
                    **headers,
                    "X-Agenta-Runtime-Key": "caller-runtime-key",
                    "baggage": "project_id=proj-1",
                },
                json={"data": {"inputs": {}}},
            ),
            timeout=5.0,
        )

    assert resp.status_code == 200
    assert resp.json() == {"forwarded": True}
    assert local_calls == []
    assert exchange.last_headers is None
    assert len(bridge.requests) == 1

    outbound = bridge.requests[0]
    parts = urlsplit(str(outbound.url))
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == (
        f"http://agenta.test/api/services/invoke/{expected_services_path}"
    )
    query = parse_qs(parts.query, keep_blank_values=True)
    assert query["mock"] == ["hello"]
    assert query["project_id"] == ["proj-1"]
    assert "workspace_id" not in query
    assert "x-agenta-runtime-key" not in outbound.headers
    assert "x-ag-credentials" not in outbound.headers
    assert outbound.headers["accept-encoding"] == "identity"
    if expected_auth is not None:
        assert outbound.headers["authorization"] == expected_auth
        assert "cookie" not in outbound.headers
    else:
        assert "authorization" not in outbound.headers
        assert outbound.headers["cookie"] == expected_cookie


@pytest.mark.asyncio
async def test_services_mock_probe_forwards_and_runs_without_provider_call(
    exchange, monkeypatch
):
    import litellm
    from agenta.sdk.litellm import egress as litellm_egress
    from agenta.sdk.managers.secrets import SecretsManager
    from agenta.sdk.middlewares.running import vault as vault_module
    from entrypoints import main as entrypoints_main

    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)
    monkeypatch.delenv("AGENTA_SERVICES_PATH_PREFIX", raising=False)
    monkeypatch.setattr(entrypoints_main.app, "middleware_stack", None)
    monkeypatch.setattr(completion_v0_app, "middleware_stack", None)

    probe_secrets = [
        {
            "kind": "provider_key",
            "data": {
                "kind": "openai",
                "provider": {"key": "mock-probe-unused-key"},
            },
        }
    ]

    async def _mock_probe_secrets(*_args, **_kwargs):
        return probe_secrets, probe_secrets, []

    monkeypatch.setattr(vault_module, "get_secrets", _mock_probe_secrets)
    monkeypatch.setattr(SecretsManager, "retrieve_secrets", _mock_probe_secrets)

    provider_calls: List[str] = []

    async def _never_call_provider(*_args, **_kwargs):
        provider_calls.append("called")
        raise AssertionError("mock probe must not call provider")

    monkeypatch.setattr(litellm, "acompletion", _never_call_provider)
    monkeypatch.setattr(litellm_egress, "acompletion", _never_call_provider)

    forwarded_urls: List[str] = []

    async def _api_hop(request: httpx.Request) -> httpx.Response:
        forwarded_urls.append(str(request.url))
        parts = urlsplit(str(request.url))
        services_suffix = parts.path.split("/api/services/invoke/", 1)[1]
        inner_path = f"/services/{services_suffix}"
        if parts.query:
            inner_path = f"{inner_path}?{parts.query}"
        async with REAL_ASYNC_CLIENT(
            transport=httpx.ASGITransport(app=entrypoints_main.app),
            base_url="http://services.internal",
        ) as inner_client:
            inner_resp = await asyncio.wait_for(
                inner_client.post(
                    inner_path,
                    content=request.content,
                    headers={
                        "Authorization": "Secret minted-by-api",
                        "Content-Type": "application/json",
                        "Accept": "application/json",
                    },
                ),
                timeout=5.0,
            )
            return httpx.Response(
                inner_resp.status_code,
                headers=inner_resp.headers.raw,
                content=inner_resp.content,
            )

    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda: _ForwardBridge(_api_hop),
    )

    async with REAL_ASYNC_CLIENT(
        transport=httpx.ASGITransport(app=entrypoints_main.app),
        base_url="http://services.outer",
    ) as client:
        resp = await asyncio.wait_for(
            client.post(
                "/services/completion/v0/invoke?mock=hello",
                headers={
                    "Authorization": "ApiKey caller-key",
                    "Accept": "application/json",
                },
                json={
                    "data": {
                        "inputs": {"country": "France"},
                        "parameters": {
                            "prompt": {
                                "messages": [
                                    {
                                        "role": "system",
                                        "content": "You are an expert in geography",
                                    },
                                    {
                                        "role": "user",
                                        "content": "What is the capital of {{country}}?",
                                    },
                                ],
                                "llm_config": {"model": "gpt-4o-mini"},
                            }
                        },
                    }
                },
            ),
            timeout=5.0,
        )

    assert resp.status_code == 200
    assert provider_calls == []
    assert len(forwarded_urls) == 1
    assert "mock=hello" in forwarded_urls[0]
    assert resp.json()["data"]["outputs"] == "world"


def test_services_switch_off_keeps_direct_exchange_with_runtime_key(
    exchange, monkeypatch
):
    from unittest.mock import MagicMock, patch
    from uuid import uuid4
    from agenta.sdk.middlewares.running import vault as vault_module

    monkeypatch.setattr(oss_src, "FORWARD_USER_RUNS", False)
    monkeypatch.setattr(auth_middleware, "_RUNTIME_KEY", "runtime-key-for-tests")
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )

    async def _no_secrets(*_args, **_kwargs):
        return [], [], []

    monkeypatch.setattr(vault_module, "get_secrets", _no_secrets)

    forward_called: List[str] = []

    async def _never_forward(*_args, **_kwargs):
        forward_called.append("forwarded")
        raise AssertionError("must not forward when switch is off")

    monkeypatch.setattr(routing_module, "forward_user_invoke", _never_forward)

    local_runs: List[str] = []

    async def _handler(inputs: Optional[Dict[str, Any]] = None):
        local_runs.append("ran")
        return {"direct": True}

    _handler.__name__ = f"direct_switch_off_{uuid4().hex[:8]}"
    app = managed_module._create_managed_service(_handler)
    assert app.state.forward_user_runs is False

    with (
        patch("agenta.sdk.decorators.tracing.ag") as mock_ag,
        patch("agenta.sdk.decorators.running.ag") as mock_run_ag,
    ):
        span = MagicMock()
        span.is_recording.return_value = False
        span.get_span_context.return_value = MagicMock(trace_id=0, span_id=0)
        mock_ag.tracing = MagicMock()
        mock_ag.tracing.get_current_span.return_value = span
        mock_ag.tracing.redact = None
        tracer = MagicMock()
        tracer.start_as_current_span.return_value.__enter__ = MagicMock(
            return_value=span
        )
        tracer.start_as_current_span.return_value.__exit__ = MagicMock(
            return_value=None
        )
        mock_ag.tracer = tracer
        mock_run_ag.DEFAULT_AGENTA_SINGLETON_INSTANCE = MagicMock()
        mock_run_ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.api_key = None

        resp = TestClient(app).post(
            "/invoke",
            headers={
                "Authorization": "ApiKey caller-key",
                "Accept": "application/json",
            },
            json={"data": {"inputs": {}}},
        )

    assert resp.status_code == 200
    assert resp.json()["data"]["outputs"] == {"direct": True}
    assert forward_called == []
    assert local_runs == ["ran"]
    assert exchange.last_headers == {
        "Authorization": "ApiKey caller-key",
        "X-Agenta-Runtime-Key": "runtime-key-for-tests",
    }


class _TrackingStream(httpx.AsyncByteStream):
    def __init__(
        self,
        chunks: List[bytes],
        *,
        error: Optional[Exception] = None,
    ) -> None:
        self._chunks = chunks
        self._error = error
        self.closed = False

    async def __aiter__(self):
        for chunk in self._chunks:
            yield chunk
        if self._error is not None:
            raise self._error

    async def aclose(self) -> None:
        self.closed = True


class _TrackingStreamBridge(_ForwardBridge):
    def __init__(
        self,
        chunks: List[bytes],
        *,
        error: Optional[Exception] = None,
    ) -> None:
        super().__init__()
        self._chunks = chunks
        self._error = error
        self.streams: List[_TrackingStream] = []
        self.responses: List[httpx.Response] = []
        self.client_closed = False

    @property
    def response_closed(self) -> bool:
        return bool(self.streams) and all(stream.closed for stream in self.streams)

    async def send(self, request: httpx.Request, *, stream: bool = False):
        assert stream is True
        self.requests.append(request)
        byte_stream = _TrackingStream(self._chunks, error=self._error)
        self.streams.append(byte_stream)
        resp = httpx.Response(
            200,
            headers=[(b"content-type", b"text/event-stream")],
            stream=byte_stream,
        )
        self.responses.append(resp)
        return resp

    async def aclose(self) -> None:
        self.client_closed = True
        await super().aclose()


def _prepare_forwarded_stream_asgi(
    monkeypatch,
    *,
    request_path: str,
    query_string: bytes,
    chunks: List[bytes],
    error: Optional[Exception] = None,
):
    from entrypoints import main as entrypoints_main

    monkeypatch.setattr(auth_middleware, "_AUTH_ENABLED", True)
    monkeypatch.setattr(
        ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://agenta.test"
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)
    monkeypatch.delenv("AGENTA_SERVICES_PATH_PREFIX", raising=False)
    monkeypatch.setattr(entrypoints_main.app, "middleware_stack", None)
    monkeypatch.setattr(agent_v0_app, "middleware_stack", None)
    monkeypatch.setattr(completion_v0_app, "middleware_stack", None)

    bridge = _TrackingStreamBridge(chunks, error=error)
    monkeypatch.setattr(
        routing_module,
        "_default_forward_client_factory",
        lambda: bridge,
    )

    body_sent = False

    async def _receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        await asyncio.Future()

    messages: List[Dict[str, Any]] = []

    async def _send(message: Dict[str, Any]) -> None:
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": request_path,
        "raw_path": request_path.encode("latin-1"),
        "root_path": "",
        "query_string": query_string,
        "headers": [
            (b"authorization", b"ApiKey caller-key"),
            (b"content-type", b"application/json"),
            (b"accept", b"text/event-stream"),
        ],
    }

    async def _invoke() -> None:
        await asyncio.wait_for(
            entrypoints_main.app(scope, _receive, _send),
            timeout=5.0,
        )

    return _invoke, messages, bridge


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("request_path", "query_string"),
    [
        pytest.param("/agent/v0/invoke", b"mock=hello", id="agent-with-mock"),
        pytest.param("/completion/v0/invoke", b"", id="completion"),
    ],
)
async def test_services_entrypoint_forwarded_stream_error_drops_synthetic_final_frame(
    monkeypatch, request_path, query_string
):
    invoke, messages, bridge = _prepare_forwarded_stream_asgi(
        monkeypatch,
        request_path=request_path,
        query_string=query_string,
        chunks=[b"data: chunk-1\n\n"],
        error=httpx.ReadError("upstream stream reset"),
    )

    with pytest.raises(httpx.ReadError):
        await invoke()

    start = next(m for m in messages if m["type"] == "http.response.start")
    assert start["status"] == 200
    body_frames = [m for m in messages if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": b"data: chunk-1\n\n", "more_body": True}
    ]
    assert not any(not m.get("more_body", False) for m in body_frames)
    assert len(bridge.responses) == 1
    assert bridge.responses[0].is_closed is True
    assert bridge.response_closed is True
    assert bridge.client_closed is True


@pytest.mark.asyncio
async def test_services_entrypoint_forwarded_clean_stream_ends_with_single_final_frame(
    monkeypatch,
):
    invoke, messages, bridge = _prepare_forwarded_stream_asgi(
        monkeypatch,
        request_path="/agent/v0/invoke",
        query_string=b"mock=hello",
        chunks=[b"data: chunk-1\n\n", b"data: chunk-2\n\n"],
    )

    await invoke()

    body_frames = [m for m in messages if m["type"] == "http.response.body"]
    final_frames = [m for m in body_frames if not m.get("more_body", False)]
    assert len(final_frames) == 1
    assert b"".join(m.get("body", b"") for m in body_frames) == (
        b"data: chunk-1\n\ndata: chunk-2\n\n"
    )
    assert bridge.response_closed is True
    assert bridge.client_closed is True
