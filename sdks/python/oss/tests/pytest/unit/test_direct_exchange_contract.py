"""Contract tests for the direct exchange path on default create_app()."""

from __future__ import annotations

from contextlib import contextmanager
from hashlib import sha256
from json import dumps
from typing import Any, Dict, List, Optional
from unittest.mock import MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

import agenta as ag
from agenta.sdk.contexts.running import RunningContext
from agenta.sdk.contexts.tracing import TracingContext
from agenta.sdk.decorators import routing as routing_module
from agenta.sdk.decorators.routing import create_app, route
from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.middlewares.running import vault as vault_module
from agenta.sdk.utils.cache import TTLLRUCache

HOST = "http://agenta.test"
EXCHANGE_URL = f"{HOST}/api/access/permissions/check"
API_BASE = f"{HOST}/api"


class _FakeResponse:
    def __init__(self, status_code: int, body: Dict[str, Any]) -> None:
        self.status_code = status_code
        self._body = body
        self.headers: Dict[str, str] = {}

    def json(self) -> Dict[str, Any]:
        return self._body


class _FakePlatformConnection:
    timeout = 3.0

    def base_url(self) -> str:
        return API_BASE


def _unique_handler(fn):
    fn.__name__ = f"{fn.__name__}_{uuid4().hex[:8]}"
    return fn


@contextmanager
def _offline_workflow_runtime(monkeypatch):
    async def _no_secrets(*_args, **_kwargs):
        return [], [], []

    monkeypatch.setattr(vault_module, "get_secrets", _no_secrets)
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
        yield


def _build_contract_harness(
    monkeypatch,
    *,
    auth_enabled: bool = True,
    cache_enabled: bool = False,
    runtime_key: str = "runtime-key-1",
    exchange_responses: Optional[List[_FakeResponse]] = None,
    post_responses: Optional[Dict[str, _FakeResponse]] = None,
):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", auth_enabled)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", cache_enabled)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    monkeypatch.setattr(auth_module, "_RUNTIME_KEY", runtime_key)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", HOST)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_type", None)
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "scope_id", None)
    monkeypatch.setattr(routing_module, "PlatformConnection", _FakePlatformConnection)

    outbound_calls: List[Dict[str, Any]] = []
    queued_get = list(exchange_responses or [])
    post_map = dict(post_responses or {})

    class _RecordingAsyncClient:
        def __init__(self, **kwargs: Any) -> None:
            self._init_cookies = kwargs.get("cookies")

        async def __aenter__(self) -> "_RecordingAsyncClient":
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def get(self, url: str, **kwargs: Any) -> _FakeResponse:
            outbound_calls.append(
                {
                    "method": "GET",
                    "url": url,
                    "headers": kwargs.get("headers"),
                    "cookies": kwargs.get("cookies"),
                    "params": kwargs.get("params"),
                }
            )
            if queued_get:
                return queued_get.pop(0)
            return _FakeResponse(
                200,
                {"effect": "allow", "credentials": "Secret exchanged-token"},
            )

        async def post(self, url: str, **kwargs: Any) -> _FakeResponse:
            outbound_calls.append(
                {
                    "method": "POST",
                    "url": url,
                    "headers": kwargs.get("headers"),
                    "cookies": self._init_cookies,
                    "params": kwargs.get("params"),
                    "json": kwargs.get("json"),
                }
            )
            if url in post_map:
                return post_map[url]
            return _FakeResponse(200, {})

    monkeypatch.setattr(httpx, "AsyncClient", _RecordingAsyncClient)

    runs: List[Dict[str, Any]] = []
    app = create_app()

    async def _wf(
        inputs: Optional[Dict[str, Any]] = None,
        messages: Optional[List[Any]] = None,
    ):
        runs.append(
            {
                "credentials": RunningContext.get().credentials,
                "meta": dict(TracingContext.get().meta or {}),
            }
        )
        return {"ran": True}

    route("/", app=app)(_unique_handler(_wf))
    return app, outbound_calls, runs


@pytest.mark.parametrize(
    ("runtime_key", "request_headers", "expected_headers", "expected_cookies"),
    [
        pytest.param(
            "runtime-key-1",
            {"Authorization": "ApiKey caller-key"},
            {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            None,
            id="authorization-only",
        ),
        pytest.param(
            "runtime-key-1",
            {"Cookie": "sAccessToken=cookie-tok"},
            {"X-Agenta-Runtime-Key": "runtime-key-1"},
            {"sAccessToken": "cookie-tok"},
            id="cookie-only",
        ),
        pytest.param(
            "runtime-key-1",
            {
                "Authorization": "ApiKey caller-key",
                "Cookie": "sAccessToken=cookie-tok",
            },
            {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            {"sAccessToken": "cookie-tok"},
            id="authorization-and-cookie",
        ),
        pytest.param(
            "runtime-key-1",
            {
                "X-AG-Credentials": "ApiKey ignored-xag",
                "Authorization": "ApiKey caller-key",
                "Cookie": "sAccessToken=cookie-tok",
            },
            {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            {"sAccessToken": "cookie-tok"},
            id="authorization-cookie-and-x-ag-credentials",
        ),
        pytest.param(
            "runtime-key-1",
            {"X-AG-Credentials": "ApiKey ignored-xag"},
            {"X-Agenta-Runtime-Key": "runtime-key-1"},
            None,
            id="x-ag-credentials-only",
        ),
        pytest.param(
            "runtime-key-1",
            {"Authorization": "Secret run-tok"},
            {
                "Authorization": "Secret run-tok",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            None,
            id="secret-in-authorization",
        ),
        pytest.param(
            "runtime-key-1",
            {"X-AG-Credentials": "Secret ignored-secret"},
            {"X-Agenta-Runtime-Key": "runtime-key-1"},
            None,
            id="secret-only-in-x-ag-credentials",
        ),
        pytest.param(
            "runtime-key-1",
            {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "caller-forged-key",
            },
            {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            None,
            id="caller-runtime-key-overridden-by-server-key",
        ),
        pytest.param(
            "",
            {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "caller-forged-key",
            },
            {"Authorization": "ApiKey caller-key"},
            None,
            id="caller-runtime-key-ignored-when-server-key-unset",
        ),
        pytest.param(
            "",
            {"Authorization": "ApiKey caller-key"},
            {"Authorization": "ApiKey caller-key"},
            None,
            id="authorization-only-runtime-key-unset",
        ),
        pytest.param(
            "",
            {"Cookie": "sAccessToken=cookie-tok"},
            None,
            {"sAccessToken": "cookie-tok"},
            id="cookie-only-runtime-key-unset",
        ),
        pytest.param(
            "runtime-key-1",
            {},
            {"X-Agenta-Runtime-Key": "runtime-key-1"},
            None,
            id="no-credential-runtime-key-set",
        ),
        pytest.param(
            "",
            {},
            None,
            None,
            id="no-credential-runtime-key-unset",
        ),
    ],
)
def test_direct_exchange_credential_and_runtime_key_cases(
    monkeypatch,
    runtime_key,
    request_headers,
    expected_headers,
    expected_cookies,
):
    app, outbound_calls, runs = _build_contract_harness(
        monkeypatch,
        runtime_key=runtime_key,
    )

    with _offline_workflow_runtime(monkeypatch):
        resp = TestClient(app).post(
            "/invoke",
            headers={"Accept": "application/json", **request_headers},
            json={"data": {"inputs": {}}},
        )

    assert resp.status_code == 200
    assert resp.json()["data"]["outputs"] == {"ran": True}
    assert outbound_calls == [
        {
            "method": "GET",
            "url": EXCHANGE_URL,
            "headers": expected_headers,
            "cookies": expected_cookies,
            "params": {
                "action": "run_service",
                "resource_type": "service",
            },
        }
    ]
    assert len(runs) == 1
    assert runs[0]["credentials"] == "Secret exchanged-token"


@pytest.mark.parametrize(
    (
        "request_headers",
        "exchange_response",
        "expected_outbound_headers",
        "expected_status",
        "expected_body",
    ),
    [
        pytest.param(
            {},
            _FakeResponse(401, {"detail": "Unauthorized"}),
            {"X-Agenta-Runtime-Key": "runtime-key-1"},
            401,
            {
                "detail": "Invalid credentials. Please check your credentials or login again."
            },
            id="401-no-credential",
        ),
        pytest.param(
            {"X-AG-Credentials": "ApiKey ignored-xag"},
            _FakeResponse(401, {"detail": "Unauthorized"}),
            {"X-Agenta-Runtime-Key": "runtime-key-1"},
            401,
            {
                "detail": "Invalid credentials. Please check your credentials or login again."
            },
            id="401-x-ag-credentials-only",
        ),
        pytest.param(
            {"Authorization": "ApiKey denied-key"},
            _FakeResponse(403, {"detail": "Forbidden"}),
            {
                "Authorization": "ApiKey denied-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            403,
            {
                "detail": "Permission denied. Please check your permissions or contact your administrator."
            },
            id="403-plain-refusal",
        ),
        pytest.param(
            {"Authorization": "ApiKey denied-key"},
            _FakeResponse(
                403,
                {
                    "detail": {
                        "code": "access_denied",
                        "message": "not a member",
                        "details": {"reason": "not_member"},
                    }
                },
            ),
            {
                "Authorization": "ApiKey denied-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            403,
            {
                "detail": {
                    "code": "access_denied",
                    "message": "not a member",
                    "details": {"reason": "not_member"},
                }
            },
            id="403-structured-denial",
        ),
        pytest.param(
            {"Authorization": "ApiKey denied-key"},
            _FakeResponse(200, {"effect": "deny"}),
            {
                "Authorization": "ApiKey denied-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            403,
            {
                "detail": "Permission denied. Please check your permissions or contact your administrator."
            },
            id="200-deny-effect-returns-403",
        ),
    ],
)
def test_direct_exchange_refusals_return_status_and_body_without_running_workflow(
    monkeypatch,
    request_headers,
    exchange_response,
    expected_outbound_headers,
    expected_status,
    expected_body,
):
    app, outbound_calls, runs = _build_contract_harness(
        monkeypatch,
        exchange_responses=[exchange_response],
    )

    with _offline_workflow_runtime(monkeypatch):
        resp = TestClient(app).post(
            "/invoke",
            headers={"Accept": "application/json", **request_headers},
            json={"data": {"inputs": {}}},
        )

    assert resp.status_code == expected_status
    assert resp.json() == expected_body
    assert runs == []
    assert outbound_calls == [
        {
            "method": "GET",
            "url": EXCHANGE_URL,
            "headers": expected_outbound_headers,
            "cookies": None,
            "params": {
                "action": "run_service",
                "resource_type": "service",
            },
        }
    ]


def test_direct_exchange_inband_approval_answer_with_header_and_cookie(monkeypatch):
    query_url = f"{API_BASE}/sessions/interactions/query"
    respond_url = f"{API_BASE}/sessions/interactions/int-1/respond"
    items = [
        {
            "interaction_id": "int-1",
            "answer": {"approved": True, "tool_call_id": "tc-1"},
        }
    ]
    digest = sha256(
        dumps(items, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    expected_idempotency_key = f"inband-approval:exec-1:{digest}"

    app, outbound_calls, runs = _build_contract_harness(
        monkeypatch,
        post_responses={
            query_url: _FakeResponse(
                200,
                {
                    "interactions": [
                        {"id": "int-1", "token": "tok-1", "turn_id": "exec-1"}
                    ]
                },
            ),
            respond_url: _FakeResponse(
                202,
                {
                    "interaction": {},
                    "command": {"id": "cmd-1", "state": "pending"},
                    "execution": {
                        "id": "cont-1",
                        "state": "pending_delivery",
                        "session_turn_id": "turn-1",
                    },
                },
            ),
        },
    )

    payload = {
        "session_id": "sess-1",
        "data": {
            "inputs": {
                "messages": [
                    {
                        "id": "u1",
                        "role": "user",
                        "parts": [{"type": "text", "text": "send it"}],
                    },
                    {
                        "id": "a1",
                        "role": "assistant",
                        "parts": [
                            {
                                "type": "tool-approval-response",
                                "toolCallId": "tc-1",
                                "approvalId": "tok-1",
                                "approved": True,
                            }
                        ],
                    },
                ]
            }
        },
    }

    with _offline_workflow_runtime(monkeypatch):
        resp = TestClient(app).post(
            "/invoke?project_id=proj-1",
            headers={
                "Authorization": "ApiKey caller-key",
                "Cookie": "sAccessToken=cookie-tok",
                "x-ag-messages-format": "vercel",
                "Accept": "application/json",
            },
            json=payload,
        )

    assert resp.status_code == 200
    assert outbound_calls == [
        {
            "method": "GET",
            "url": EXCHANGE_URL,
            "headers": {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            "cookies": {"sAccessToken": "cookie-tok"},
            "params": {
                "project_id": "proj-1",
                "session_id": "sess-1",
                "action": "run_service",
                "resource_type": "service",
            },
        },
        {
            "method": "POST",
            "url": query_url,
            "headers": {
                "Content-Type": "application/json",
                "Authorization": "ApiKey caller-key",
            },
            "cookies": {"sAccessToken": "cookie-tok"},
            "params": {"project_id": "proj-1"},
            "json": {
                "query": {
                    "session_id": "sess-1",
                    "kind": "user_approval",
                }
            },
        },
        {
            "method": "POST",
            "url": respond_url,
            "headers": {
                "Content-Type": "application/json",
                "Authorization": "ApiKey caller-key",
                "Idempotency-Key": expected_idempotency_key,
            },
            "cookies": {"sAccessToken": "cookie-tok"},
            "params": {"project_id": "proj-1"},
            "json": {
                "answers": items,
                "expected_execution_id": "exec-1",
                "delivery": "caller",
            },
        },
    ]
    assert len(runs) == 1
    assert runs[0]["credentials"] == "Secret exchanged-token"
    assert runs[0]["meta"] == {
        "run_id": "cont-1",
        "control_command_id": "cmd-1",
        "session_turn_id": "turn-1",
    }


def test_direct_exchange_inband_approval_refused_exchange_records_nothing(monkeypatch):
    denial = {
        "code": "access_denied",
        "message": "missing run_service",
        "details": {"reason": "missing_permission"},
    }
    app, outbound_calls, runs = _build_contract_harness(
        monkeypatch,
        exchange_responses=[_FakeResponse(403, {"detail": denial})],
    )

    with _offline_workflow_runtime(monkeypatch):
        resp = TestClient(app).post(
            "/invoke?project_id=proj-1",
            headers={
                "Authorization": "ApiKey caller-key",
                "Cookie": "sAccessToken=cookie-tok",
                "x-ag-messages-format": "vercel",
                "Accept": "application/json",
            },
            json={
                "session_id": "sess-1",
                "data": {
                    "inputs": {
                        "messages": [
                            {
                                "id": "u1",
                                "role": "user",
                                "parts": [{"type": "text", "text": "send it"}],
                            },
                            {
                                "id": "a1",
                                "role": "assistant",
                                "parts": [
                                    {
                                        "type": "tool-approval-response",
                                        "toolCallId": "tc-1",
                                        "approvalId": "tok-1",
                                        "approved": True,
                                    }
                                ],
                            },
                        ]
                    }
                },
            },
        )

    assert resp.status_code == 403
    assert resp.json() == {"detail": denial}
    assert runs == []
    assert outbound_calls == [
        {
            "method": "GET",
            "url": EXCHANGE_URL,
            "headers": {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            "cookies": {"sAccessToken": "cookie-tok"},
            "params": {
                "project_id": "proj-1",
                "session_id": "sess-1",
                "action": "run_service",
                "resource_type": "service",
            },
        }
    ]


def test_direct_exchange_auth_disabled_empty_normal_and_absent_authorization(
    monkeypatch,
):
    returned_credentials: List[Optional[str]] = []
    real_get_credentials = auth_module.get_credentials

    async def _spied_get_credentials(*args: Any, **kwargs: Any) -> Optional[str]:
        value = await real_get_credentials(*args, **kwargs)
        returned_credentials.append(value)
        return value

    monkeypatch.setattr(auth_module, "get_credentials", _spied_get_credentials)
    app, outbound_calls, runs = _build_contract_harness(
        monkeypatch,
        auth_enabled=False,
    )

    client = TestClient(app)
    with _offline_workflow_runtime(monkeypatch):
        empty_resp = client.post(
            "/invoke",
            headers={"Authorization": "", "Accept": "application/json"},
            json={"data": {"inputs": {}}},
        )
        normal_resp = client.post(
            "/invoke",
            headers={
                "Authorization": "ApiKey caller-key",
                "Accept": "application/json",
            },
            json={"data": {"inputs": {}}},
        )
        absent_resp = client.post(
            "/invoke",
            headers={
                "X-AG-Credentials": "ApiKey ignored-xag",
                "Accept": "application/json",
            },
            json={"data": {"inputs": {}}},
        )

    assert empty_resp.status_code == 200
    assert normal_resp.status_code == 200
    assert absent_resp.status_code == 200
    assert outbound_calls == []
    assert returned_credentials == ["", "ApiKey caller-key", None]
    assert len(runs) == 3
    assert runs[1]["credentials"] == "ApiKey caller-key"


def test_direct_exchange_cache_skips_second_identical_exchange(monkeypatch):
    app, outbound_calls, runs = _build_contract_harness(
        monkeypatch,
        cache_enabled=True,
    )

    client = TestClient(app)
    headers = {
        "Authorization": "ApiKey caller-key",
        "Cookie": "sAccessToken=cookie-tok",
        "Accept": "application/json",
    }
    with _offline_workflow_runtime(monkeypatch):
        first = client.post("/invoke", headers=headers, json={"data": {"inputs": {}}})
        second = client.post("/invoke", headers=headers, json={"data": {"inputs": {}}})

    assert first.status_code == 200
    assert second.status_code == 200
    assert outbound_calls == [
        {
            "method": "GET",
            "url": EXCHANGE_URL,
            "headers": {
                "Authorization": "ApiKey caller-key",
                "X-Agenta-Runtime-Key": "runtime-key-1",
            },
            "cookies": {"sAccessToken": "cookie-tok"},
            "params": {
                "action": "run_service",
                "resource_type": "service",
            },
        }
    ]
    assert len(runs) == 2
    assert runs[0]["credentials"] == "Secret exchanged-token"
    assert runs[1]["credentials"] == "Secret exchanged-token"
