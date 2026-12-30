import ast
import asyncio
import gzip
import json
import logging
import zlib
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import anyio
import httpcore
import httpx
import pytest
from fastapi import FastAPI, Request
from httpcore._backends.auto import AutoBackend
from jwt import decode
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Receive, Scope, Send

import ee.src.middlewares.throttling as throttling_module
import oss.src.middlewares.auth as auth_module
from oss.src.apis.fastapi.access import router as access_router_module
from oss.src.apis.fastapi.access.router import AccessRouter
from oss.src.apis.fastapi.services import router as services_router_module
from oss.src.apis.fastapi.services.router import (
    ALLOWED_SERVICES_PATHS,
    ServicesRouter,
    build_services_request,
    forward_request_headers,
    forward_response_headers,
    resolve_services_target_url,
)
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.dtos import (
    Decision,
    DecisionReason,
    PrincipalKind,
    PrincipalRef,
    RequestCredentialKind,
)
from oss.src.middlewares.analytics import analytics_middleware
from oss.src.middlewares.auth import (
    SECRET_RESOLVE_GRANT,
    SERVICE_CALLBACK_TOKEN_AUDIENCE,
    auth_middleware,
)
from oss.src.middlewares.gzip import ConditionalGZipMiddleware
from oss.src.middlewares.prefix import ApiPrefixStripMiddleware
from oss.src.middlewares.streaming import StreamingPassthroughMiddleware
from oss.src.utils.context import (
    AuthContext,
    AuthScope,
    SecretCredentials,
    reset_auth_context,
    set_auth_context,
)
from oss.src.utils.env import env
from oss.src.utils.throttling import Algorithm
from oss.tests.pytest.utils.connections import recorded_connections
from oss.tests.pytest.utils.principals import envelope_for_claims, make_request_access

SERVICES_BASE_URL = "http://services.internal:8080/services"
SECRET_KEY = "unit-test-secret-key-with-32-bytes"
ORGANIZATION_ID = uuid4()
WORKSPACE_ID = uuid4()
PROJECT_ID = uuid4()
USER_ID = uuid4()


def _services_entrypoint_mounts() -> set[str]:
    repo_root = Path(__file__).resolve().parents[6]
    main_py = repo_root / "services" / "entrypoints" / "main.py"
    tree = ast.parse(main_py.read_text(encoding="utf-8"))

    paths: set[str] = set()
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "app"
            and node.func.attr == "mount"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
        ):
            mount_path = node.args[0].value
            if mount_path != "/":
                trimmed = mount_path.lstrip("/")
                paths.add(f"{trimmed}/invoke")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for dec in node.decorator_list:
                if (
                    isinstance(dec, ast.Call)
                    and isinstance(dec.func, ast.Attribute)
                    and isinstance(dec.func.value, ast.Name)
                    and dec.func.value.id == "services_app"
                    and dec.func.attr == "post"
                    and dec.args
                    and isinstance(dec.args[0], ast.Constant)
                    and dec.args[0].value == "/invoke"
                ):
                    paths.add("invoke")
    return paths


def test_allowed_paths_match_services_entrypoint_mounts():
    expected = _services_entrypoint_mounts()
    assert len(expected) == 26
    assert ALLOWED_SERVICES_PATHS == expected


def test_resolve_services_target_url_accepts_all_allowed_paths(monkeypatch):
    monkeypatch.setattr(env.agenta, "services_url", f"{SERVICES_BASE_URL}/")

    for path in sorted(ALLOWED_SERVICES_PATHS):
        expected = f"{SERVICES_BASE_URL}/{path}"
        assert resolve_services_target_url(path) == expected
        assert (
            resolve_services_target_url(
                path,
                raw_path=f"/services/invoke/{path}".encode("latin-1"),
            )
            == expected
        )
        assert (
            resolve_services_target_url(
                path,
                raw_path=f"/api/services/invoke/{path}".encode("latin-1"),
            )
            == expected
        )
        assert (
            resolve_services_target_url(
                path,
                raw_path=f"/api/api/services/invoke/{path}".encode("latin-1"),
            )
            == expected
        )


@pytest.mark.parametrize(
    ("services_path", "raw_path"),
    [
        ("foo/v0/invoke", b"/api/services/invoke/foo/v0/invoke"),
        ("agent/v0/inspect", b"/api/services/invoke/agent/v0/inspect"),
        (
            "agent/v0/runtime/subscription-status",
            b"/api/services/invoke/agent/v0/runtime/subscription-status",
        ),
        ("health", b"/api/services/invoke/health"),
        ("agent/v0/invoke/", b"/api/services/invoke/agent/v0/invoke/"),
        ("agent/v0/invoke", b"/api/services/invoke/agent/v0/invoke/"),
        ("https://evil.test/invoke", b"/api/services/invoke/https://evil.test/invoke"),
        ("//evil.test/invoke", b"/api/services/invoke///evil.test/invoke"),
        (
            "agent/v0/../agent/v0/invoke",
            b"/api/services/invoke/agent/v0/../agent/v0/invoke",
        ),
        ("agent/v0/invoke", b"/api/services/invoke/agent/v0/../agent/v0/invoke"),
        (
            "agent/v0/invoke",
            b"/api/services/invoke/agent/v0/%2e%2e/agent/v0/invoke",
        ),
        (
            "agent/v0/invoke",
            b"/api/services/invoke/agent/v0/%2E%2E/agent/v0/invoke",
        ),
        ("agent/v0/invoke", b"/api/services/invoke/agent%2fv0/invoke"),
        ("agent/v0/invoke", b"/api/services/invoke/agent%2Fv0/invoke"),
        ("agent/v0/invoke", b"/api/services/invoke/agent\\v0/invoke"),
        ("agent/v0/invoke", b"/api/services/invoke/agent%5cv0/invoke"),
        ("agent/v0/invoke", b"/api/services/invoke/agent%5Cv0/invoke"),
        ("agent//v0/invoke", b"/api/services/invoke/agent//v0/invoke"),
        ("agent/v0/invoke", b"/api/services/invoke/agent//v0/invoke"),
        ("agent/v0/invoke", b"/%61pi/services/invoke/agent/v0/invoke"),
        ("agent/v0/invoke", b"/other/invoke/agent/v0/invoke"),
        ("agent/v0/invoke", b""),
    ],
)
def test_resolve_services_target_url_rejects_unlisted_paths_and_traversal(
    monkeypatch,
    services_path,
    raw_path,
):
    monkeypatch.setattr(env.agenta, "services_url", SERVICES_BASE_URL)
    assert resolve_services_target_url(services_path, raw_path=raw_path) is None


def test_build_services_request_appends_raw_query_verbatim():
    target = f"{SERVICES_BASE_URL}/agent/v0/invoke"
    client = httpx.AsyncClient()
    incoming = Headers(raw=[])
    credentials = "Secret minted.jwt.token"

    for raw_query, expected in (
        (None, target),
        ("", target),
        (b"", target),
        ("mock=hello", f"{target}?mock=hello"),
        (
            "mock=hello&item_keys=a&item_keys=b&raw=%2Fkeep%20me",
            f"{target}?mock=hello&item_keys=a&item_keys=b&raw=%2Fkeep%20me",
        ),
        (b"mock=hello&x=1&x=2", f"{target}?mock=hello&x=1&x=2"),
    ):
        built = build_services_request(
            client,
            target_url=target,
            raw_query=raw_query,
            headers=incoming,
            credentials=credentials,
            body=b"{}",
        )
        assert str(built.url) == expected


def test_forward_request_headers_strips_auth_cookie_runtime_key_and_hop_headers():
    incoming = Headers(
        raw=[
            (b"Authorization", b"ApiKey caller-key"),
            (b"X-AG-Credentials", b"Bearer caller-session"),
            (b"Cookie", b"sAccessToken=caller-cookie"),
            (b"Host", b"evil.example"),
            (b"Content-Length", b"99999"),
            (b"X-Agenta-Runtime-Key", b"caller-runtime-key"),
            (b"Accept-Encoding", b"gzip, br"),
            (b"Connection", b"close, x-custom-hop, authorization, accept-encoding"),
            (b"Connection", b" , X-Second-Hop "),
            (b"Keep-Alive", b"timeout=5"),
            (b"Proxy-Authenticate", b"Basic"),
            (b"Proxy-Authorization", b"Basic secret"),
            (b"TE", b"trailers"),
            (b"Trailer", b"X-Checksum"),
            (b"Transfer-Encoding", b"chunked"),
            (b"Upgrade", b"websocket"),
            (b"x-custom-hop", b"drop-me"),
            (b"x-second-hop", b"drop-me-too"),
            (b"x-ag-messages-format", b"vercel"),
            (b"x-ag-session-id", b"sess-123"),
            (
                b"traceparent",
                b"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            ),
            (b"baggage", b"ag.project_id=proj-1"),
            (b"Idempotency-Key", b"idem-1"),
            (b"x-multi", b"one"),
            (b"x-multi", b"two"),
        ]
    )
    minted = "Secret minted.jwt.token"

    forwarded = forward_request_headers(incoming, credentials=minted)
    assert all(isinstance(k, bytes) and isinstance(v, bytes) for k, v in forwarded)

    forwarded_names = [k.lower() for k, _ in forwarded]
    for dropped in (
        b"x-ag-credentials",
        b"cookie",
        b"host",
        b"content-length",
        b"x-agenta-runtime-key",
        b"connection",
        b"keep-alive",
        b"proxy-authenticate",
        b"proxy-authorization",
        b"te",
        b"trailer",
        b"transfer-encoding",
        b"upgrade",
        b"x-custom-hop",
        b"x-second-hop",
    ):
        assert dropped not in forwarded_names

    assert [(k.lower(), v) for k, v in forwarded if k.lower() == b"authorization"] == [
        (b"authorization", b"Secret minted.jwt.token")
    ]
    assert [
        (k.lower(), v) for k, v in forwarded if k.lower() == b"accept-encoding"
    ] == [(b"accept-encoding", b"identity")]
    assert (b"x-ag-messages-format", b"vercel") in forwarded
    assert (b"x-ag-session-id", b"sess-123") in forwarded
    assert (b"Idempotency-Key", b"idem-1") in forwarded
    assert [(k, v) for k, v in forwarded if k == b"x-multi"] == [
        (b"x-multi", b"one"),
        (b"x-multi", b"two"),
    ]

    body = b'{"inputs":{"prompt":"hi"}}'
    client = httpx.AsyncClient()
    built = build_services_request(
        client,
        target_url=f"{SERVICES_BASE_URL}/agent/v0/invoke",
        raw_query="mock=hello",
        headers=incoming,
        credentials=minted,
        body=body,
    )

    assert str(built.url) == f"{SERVICES_BASE_URL}/agent/v0/invoke?mock=hello"
    built_lower = [(k.lower(), v) for k, v in built.headers.raw]
    built_names = [k for k, _ in built_lower]

    for absent in (
        b"x-ag-credentials",
        b"cookie",
        b"x-agenta-runtime-key",
        b"keep-alive",
        b"x-custom-hop",
        b"x-second-hop",
    ):
        assert absent not in built_names

    connection_values = [v.lower() for k, v in built_lower if k == b"connection"]
    assert all(b"close" not in val for val in connection_values)
    assert [v for k, v in built_lower if k == b"authorization"] == [
        b"Secret minted.jwt.token"
    ]
    assert [v for k, v in built_lower if k == b"accept-encoding"] == [b"identity"]
    assert [v for k, v in built_lower if k == b"host"] == [b"services.internal:8080"]
    assert [v for k, v in built_lower if k == b"content-length"] == [
        str(len(body)).encode("ascii")
    ]
    assert (b"x-ag-messages-format", b"vercel") in built_lower
    assert (b"x-ag-session-id", b"sess-123") in built_lower
    assert (b"idempotency-key", b"idem-1") in built_lower


def test_invoke_preserves_non_ascii_request_header_bytes():
    incoming = Headers(
        raw=[
            (b"x-custom-bytes", b"caf\xe9"),
            (b"Authorization", b"ApiKey caller-key"),
        ]
    )
    minted = "Secret minted.jwt.token"

    forwarded = forward_request_headers(incoming, credentials=minted)
    assert (b"x-custom-bytes", b"caf\xe9") in forwarded

    client = httpx.AsyncClient()
    built = build_services_request(
        client,
        target_url=f"{SERVICES_BASE_URL}/agent/v0/invoke",
        raw_query=None,
        headers=incoming,
        credentials=minted,
        body=b"{}",
    )
    assert (b"x-custom-bytes", b"caf\xe9") in built.headers.raw


def test_forward_response_headers_lowercases_strips_hop_and_keeps_duplicates():
    upstream = httpx.Headers(
        [
            (b"Content-Type", b"text/event-stream; charset=utf-8"),
            (b"Content-Length", b"1234"),
            (b"Content-Encoding", b"gzip"),
            (b"Transfer-Encoding", b"chunked"),
            (b"Connection", b"keep-alive, X-Upstream-Hop"),
            (b"Keep-Alive", b"timeout=5"),
            (b"Proxy-Authenticate", b"Basic"),
            (b"Proxy-Authorization", b"Basic x"),
            (b"TE", b"trailers"),
            (b"Trailer", b"X-Trailer"),
            (b"Upgrade", b"h2c"),
            (b"X-Upstream-Hop", b"secret-hop"),
            (b"Set-Cookie", b"a=1; Path=/"),
            (b"Set-Cookie", b"b=2; HttpOnly"),
            (b"Retry-After", b"30"),
            (b"X-RateLimit-Limit", b"10"),
            (b"X-RateLimit-Remaining", b"0"),
            (b"X-Accel-Buffering", b"no"),
            (b"X-Vercel-AI-UI-Message-Stream", b"v1"),
            (b"X-AG-Version", b"1"),
            (b"X-AG-Trace-Id", b"trace-1"),
            (b"X-AG-Span-Id", b"span-1"),
            (b"X-AG-Session-Id", b"sess-1"),
            (b"Traceparent", b"00-abc-def-01"),
            (b"Baggage", b"k=v"),
            (b"Cache-Control", b"no-cache"),
            (b"X-Custom-Bytes", b"caf\xe9"),
        ]
    )

    filtered = forward_response_headers(upstream)

    assert all(
        isinstance(k, bytes) and isinstance(v, bytes) and k == k.lower()
        for k, v in filtered
    )
    assert filtered == [
        (b"content-type", b"text/event-stream; charset=utf-8"),
        (b"set-cookie", b"a=1; Path=/"),
        (b"set-cookie", b"b=2; HttpOnly"),
        (b"retry-after", b"30"),
        (b"x-ratelimit-limit", b"10"),
        (b"x-ratelimit-remaining", b"0"),
        (b"x-accel-buffering", b"no"),
        (b"x-vercel-ai-ui-message-stream", b"v1"),
        (b"x-ag-version", b"1"),
        (b"x-ag-trace-id", b"trace-1"),
        (b"x-ag-span-id", b"span-1"),
        (b"x-ag-session-id", b"sess-1"),
        (b"traceparent", b"00-abc-def-01"),
        (b"baggage", b"k=v"),
        (b"cache-control", b"no-cache"),
        (b"x-custom-bytes", b"caf\xe9"),
    ]


class _FakeWorkflowsService:
    def __init__(self, resolved_agent_id=None):
        self.resolved_agent_id = resolved_agent_id
        self.resolve_calls = []
        self.drive_calls = []

    async def resolve_run_agent_id(self, **kwargs):
        self.resolve_calls.append(kwargs)
        return self.resolved_agent_id

    async def ensure_static_agent_drive(self, **kwargs):
        self.drive_calls.append(kwargs)


def _decode_secret_claims(header_value: str) -> dict:
    assert header_value.startswith("Secret ")
    return decode(
        jwt=header_value[len("Secret ") :],
        key=SECRET_KEY,
        algorithms=["HS256"],
        options={"verify_exp": False, "verify_aud": False},
    )


class _FakeAuthMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        credential_kind: RequestCredentialKind,
        set_access: bool,
    ) -> None:
        self.app = app
        self._credential_kind = credential_kind
        self._set_access = set_access

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request = Request(scope)
        envelope = envelope_for_claims(
            user_id=USER_ID,
            project_id=PROJECT_ID,
            organization_id=ORGANIZATION_ID,
        )
        request.state.user_id = str(USER_ID)
        request.state.project_id = str(PROJECT_ID)
        request.state.workspace_id = str(ORGANIZATION_ID)
        request.state.organization_id = str(ORGANIZATION_ID)
        request.state.run_envelope = envelope
        request.state.credential_kind = self._credential_kind

        auth_token = set_auth_context(
            AuthContext(
                credentials=SecretCredentials(value="caller-token"),
                scope=AuthScope(
                    organization_id=ORGANIZATION_ID,
                    workspace_id=WORKSPACE_ID,
                    project_id=PROJECT_ID,
                    user_id=USER_ID,
                ),
            )
        )
        access_token = (
            set_request_access(
                make_request_access(
                    envelope=envelope,
                    credential_kind=self._credential_kind,
                    acting_user_id=USER_ID,
                )
            )
            if self._set_access
            else None
        )
        try:
            await self.app(scope, receive, send)
        finally:
            if access_token is not None:
                reset_request_access(access_token)
            reset_auth_context(auth_token)


def _build_invoke_app(
    *,
    client_factory,
    workflows_service=None,
    credential_kind=RequestCredentialKind.API_KEY,
    set_access=True,
    include_access_router=False,
    use_real_auth_middleware=False,
    use_throttling_middleware=False,
):
    app = FastAPI()
    app.router.redirect_slashes = False

    if use_throttling_middleware:
        app.middleware("http")(throttling_module.throttling_middleware)

    if use_real_auth_middleware:
        app.middleware("http")(auth_middleware)
    else:
        app.add_middleware(
            _FakeAuthMiddleware,
            credential_kind=credential_kind,
            set_access=set_access,
        )

    services_router = ServicesRouter(
        workflows_service=workflows_service,
        client_factory=client_factory,
    )
    app.include_router(services_router.router, prefix="/services")

    if include_access_router:
        access_router = AccessRouter(workflows_service=workflows_service)
        app.include_router(access_router.router, prefix="/access")

    app.add_middleware(ApiPrefixStripMiddleware, routes=lambda: app.routes)
    return app


def _build_real_middleware_invoke_app(*, client_factory, workflows_service=None):
    app = FastAPI()
    app.router.redirect_slashes = False

    # Same middleware order as api/entrypoints/routers.py.
    app.middleware("http")(throttling_module.throttling_middleware)
    app.middleware("http")(auth_middleware)
    app.middleware("http")(analytics_middleware)
    app.add_middleware(
        StreamingPassthroughMiddleware,
        paths=("/services/invoke/", "/api/services/invoke/"),
    )
    app.add_middleware(
        ConditionalGZipMiddleware,
        excluded_prefixes=("/services/invoke/", "/api/services/invoke/"),
        minimum_size=1000,
        compresslevel=5,
    )

    services_router = ServicesRouter(
        workflows_service=workflows_service,
        client_factory=client_factory,
    )
    app.include_router(services_router.router, prefix="/services")
    app.add_middleware(ApiPrefixStripMiddleware, routes=lambda: app.routes)
    return app


def _setup_access_verdict(
    monkeypatch,
    *,
    action_allowed=True,
    action_reason=None,
    resource_allowed=True,
):
    monkeypatch.setattr(auth_module, "_SECRET_KEY", SECRET_KEY)
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", SECRET_KEY)
    monkeypatch.setattr(env.agenta, "services_url", SERVICES_BASE_URL)

    calls = []

    class _Access:
        async def check_request(self, **kwargs):
            calls.append(kwargs)
            return Decision(
                allowed=action_allowed,
                reason=action_reason
                or (
                    DecisionReason.ROLE
                    if action_allowed
                    else DecisionReason.MISSING_CAPABILITY
                ),
            )

    async def _check_resource_access(**kwargs):
        return resource_allowed

    monkeypatch.setattr(access_router_module, "get_access_service", lambda: _Access())
    monkeypatch.setattr(
        access_router_module, "_check_resource_access", _check_resource_access
    )
    return calls


def _install_throttling_stubs(monkeypatch, *, tokens_remaining: int = 50):
    async def _fake_plan_checks(organization_id, method, path):
        return (
            [({"organization": organization_id, "policy": "standard"}, 100, 10)],
            Algorithm.GCRA,
        )

    async def _fake_check_throttles(checks, algorithm):
        return [
            SimpleNamespace(
                allow=True,
                tokens_remaining=tokens_remaining,
                retry_after_seconds=0,
            )
        ]

    monkeypatch.setattr(throttling_module, "_plan_checks", _fake_plan_checks)
    monkeypatch.setattr(throttling_module, "check_throttles", _fake_check_throttles)


class _TrackingClient(httpx.AsyncClient):
    def __init__(self, *, on_close=None, after_close=None, **kwargs):
        super().__init__(**kwargs)
        self._on_close = on_close
        self._after_close = after_close

    async def aclose(self) -> None:
        if self._on_close is not None:
            self._on_close()
        await super().aclose()
        if self._after_close is not None:
            self._after_close()


def _tracking_client_factory(handler, *, on_close=None, after_close=None):
    created_clients: list[httpx.AsyncClient] = []

    def _client_factory() -> httpx.AsyncClient:
        client = _TrackingClient(
            on_close=on_close,
            after_close=after_close,
            transport=httpx.MockTransport(handler),
            follow_redirects=False,
        )
        created_clients.append(client)
        return client

    return _client_factory, created_clients


def _one_body_receive(body: bytes = b"{}"):
    body_sent = False
    never_disconnect = asyncio.Event()

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await never_disconnect.wait()
        return {"type": "http.disconnect"}

    return receive


def _install_mint_spy(monkeypatch):
    mint_calls: list[dict] = []
    sign_calls: list[str] = []

    original_mint = services_router_module.mint_run_credential
    original_sign = access_router_module.sign_secret_token

    async def _spied_mint(*args, **kwargs):
        mint_calls.append(kwargs)
        return await original_mint(*args, **kwargs)

    async def _spied_sign(*args, **kwargs):
        token = await original_sign(*args, **kwargs)
        sign_calls.append(token)
        return token

    monkeypatch.setattr(services_router_module, "mint_run_credential", _spied_mint)
    monkeypatch.setattr(access_router_module, "sign_secret_token", _spied_sign)
    monkeypatch.setattr(auth_module, "sign_secret_token", _spied_sign)
    return mint_calls, sign_calls


def _install_real_user_auth_stubs(monkeypatch):
    api_key_id = str(uuid4())

    async def _fake_verify_apikey_token(request, apikey_token):
        auth_module._set_api_key_request_state(
            request,
            {
                "user_id": str(USER_ID),
                "user_email": "user@example.com",
                "project_id": str(PROJECT_ID),
                "workspace_id": str(ORGANIZATION_ID),
                "organization_id": str(ORGANIZATION_ID),
                "organization_name": "Test Org",
                "credentials": f"ApiKey {apikey_token}",
                "api_key_id": api_key_id,
                "principal": {"kind": "human", "id": str(USER_ID)},
            },
        )

    async def _fake_verify_bearer_token(
        request,
        bearer_token,
        query_project_id=None,
        query_workspace_id=None,
    ):
        request.state.user_id = str(USER_ID)
        request.state.user_email = "user@example.com"
        request.state.project_id = str(PROJECT_ID)
        request.state.workspace_id = str(ORGANIZATION_ID)
        request.state.organization_id = str(ORGANIZATION_ID)
        request.state.organization_name = "Test Org"
        request.state.credentials = f"Secret {bearer_token}"
        auth_module._set_principal_state(
            request,
            principal=PrincipalRef(kind=PrincipalKind.HUMAN, id=USER_ID),
            credential_kind=RequestCredentialKind.BEARER_SESSION,
        )

    async def _noop_org_policy(request):
        return None

    monkeypatch.setattr(auth_module, "verify_apikey_token", _fake_verify_apikey_token)
    monkeypatch.setattr(auth_module, "verify_bearer_token", _fake_verify_bearer_token)
    monkeypatch.setattr(auth_module, "_check_organization_policy", _noop_org_policy)


def _make_asgi_scope(
    *,
    path: str = "/api/services/invoke/agent/v0/invoke",
    raw_path: bytes | None = None,
    query_string: bytes = b"",
    headers: list[tuple[bytes, bytes]] | None = None,
    spec_version: str = "2.4",
) -> dict:
    return {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": spec_version},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": raw_path if raw_path is not None else path.encode("latin-1"),
        "query_string": query_string,
        "root_path": "",
        "headers": headers or [],
        "server": ("testserver", 80),
        "client": ("127.0.0.1", 12345),
    }


async def _run_raw_asgi_post(
    app,
    *,
    path: str,
    raw_path: bytes,
    query_string: bytes = b"",
    headers: list[tuple[bytes, bytes]] | None = None,
    body: bytes = b"{}",
) -> tuple[int, list[tuple[bytes, bytes]], bytes]:
    sent: list[dict] = []
    body_sent = False
    response_complete = asyncio.Event()

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await response_complete.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)
        if message["type"] == "http.response.body" and not message.get(
            "more_body", False
        ):
            response_complete.set()

    scope = _make_asgi_scope(
        path=path,
        raw_path=raw_path,
        query_string=query_string,
        headers=headers,
    )
    await app(scope, receive, send)

    start = next(m for m in sent if m["type"] == "http.response.start")
    chunks = [m.get("body", b"") for m in sent if m["type"] == "http.response.body"]
    return start["status"], start["headers"], b"".join(chunks)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "credential_kind",
    [RequestCredentialKind.API_KEY, RequestCredentialKind.BEARER_SESSION],
)
async def test_invoke_mints_granted_secret_token_for_allowed_path(
    monkeypatch,
    credential_kind,
):
    access_calls = _setup_access_verdict(monkeypatch)
    workflow_id = uuid4()
    resolved_agent_id = uuid4()
    secret_id = uuid4()
    workflows = _FakeWorkflowsService(resolved_agent_id=resolved_agent_id)

    account_calls = []

    async def _fake_exchange_run_accounts(request, *, envelope, workflow_id, item_keys):
        account_calls.append((workflow_id, item_keys))
        return [{"item_key": "llm:openai", "secret_id": str(secret_id)}]

    async def _fake_bind_run_session(*, envelope, session_id):
        return session_id

    monkeypatch.setattr(
        access_router_module, "exchange_run_accounts", _fake_exchange_run_accounts
    )
    monkeypatch.setattr(
        access_router_module, "bind_run_session", _fake_bind_run_session
    )

    captured_requests: list[httpx.Request] = []
    plain_body = b'data: {"step":1}\n\ndata: {"step":2}\n\n'
    gzipped_body = gzip.compress(plain_body)
    split_at = len(gzipped_body) // 2

    class _ChunkStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield gzipped_body[:split_at]
            yield gzipped_body[split_at:]

        async def aclose(self):
            pass

    def _handler(req: httpx.Request) -> httpx.Response:
        captured_requests.append(req)
        return httpx.Response(
            status_code=200,
            headers=[
                ("Content-Type", "text/event-stream; charset=utf-8"),
                ("Content-Encoding", "gzip"),
                ("X-Accel-Buffering", "no"),
                ("X-AG-Trace-Id", "trace-123"),
                ("Set-Cookie", "a=1"),
                ("Set-Cookie", "b=2"),
                ("Content-Length", str(len(gzipped_body))),
            ],
            stream=_ChunkStream(),
        )

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
            follow_redirects=False,
        ),
        workflows_service=workflows,
        credential_kind=credential_kind,
    )

    query = (
        f"workflow_id={workflow_id}&item_keys=llm:openai&session_id=sess-42&mock=hello"
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        response = await client.post(
            f"/api/services/invoke/agent/v0/invoke?{query}",
            content=b'{"inputs":{"prompt":"hi"}}',
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 200
    assert response.content == plain_body
    assert "content-encoding" not in response.headers
    assert "content-length" not in response.headers
    assert response.headers["x-accel-buffering"] == "no"
    assert response.headers["x-ag-trace-id"] == "trace-123"
    assert response.headers.get_list("set-cookie") == ["a=1", "b=2"]

    assert len(access_calls) == 1
    assert access_calls[0]["action"].value == "run_service"
    assert access_calls[0]["project_id"] == PROJECT_ID

    assert len(captured_requests) == 1
    outbound = captured_requests[0]
    assert str(outbound.url) == f"{SERVICES_BASE_URL}/agent/v0/invoke?{query}"
    assert outbound.content == b'{"inputs":{"prompt":"hi"}}'

    minted_header = outbound.headers["authorization"]
    claims = _decode_secret_claims(minted_header)
    assert claims["grants"] == [SECRET_RESOLVE_GRANT]
    assert claims["run_accounts"] == [
        {"item_key": "llm:openai", "secret_id": str(secret_id)}
    ]
    assert claims["run_agent_id"] == str(resolved_agent_id)
    assert claims["run_session_id"] == "sess-42"
    assert isinstance(claims["run_deadline_at"], int)
    assert claims["project_id"] == str(PROJECT_ID)
    assert claims["organization_id"] == str(ORGANIZATION_ID)
    assert claims["user_id"] == str(USER_ID)
    assert claims["principal"] == {"kind": "human", "id": str(USER_ID)}
    assert claims["authority"]["project_id"] == str(PROJECT_ID)

    assert account_calls == [(workflow_id, ["llm:openai"])]
    assert len(workflows.drive_calls) == 1
    assert workflows.drive_calls[0]["artifact_id"] == resolved_agent_id

    minted_jwt = minted_header.removeprefix("Secret ")
    assert minted_jwt.encode() not in response.content
    assert all(minted_jwt not in v for v in response.headers.values())


@pytest.mark.asyncio
async def test_invoke_rejects_secret_token_with_401(monkeypatch):
    _setup_access_verdict(monkeypatch)
    _install_real_user_auth_stubs(monkeypatch)
    envelope = envelope_for_claims(
        user_id=USER_ID,
        project_id=PROJECT_ID,
        organization_id=ORGANIZATION_ID,
    )
    secret_no_grants = await auth_module.sign_secret_token(
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        grants=None,
        envelope=envelope,
        run_deadline=None,
    )
    secret_with_grant = await auth_module.sign_secret_token(
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        grants=[SECRET_RESOLVE_GRANT],
        envelope=envelope,
        run_deadline=None,
    )
    secret_callback = await auth_module.sign_secret_token(
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        grants=None,
        audience=SERVICE_CALLBACK_TOKEN_AUDIENCE,
        envelope=envelope,
        run_deadline=None,
    )

    upstream_calls: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b'{"ok":true}')

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        use_real_auth_middleware=True,
    )

    # Confirm user credential alone succeeds before asserting paired refusals.
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        control = await client.post(
            "/api/services/invoke/agent/v0/invoke",
            content=b"{}",
            headers={"X-AG-Credentials": "ApiKey valid-user-key"},
        )
    assert control.status_code == 200
    assert len(upstream_calls) == 1
    upstream_calls.clear()

    mint_calls, sign_calls = _install_mint_spy(monkeypatch)

    header_cases: list[dict[str, str]] = [
        {"X-Agenta-Runtime-Key": "any-runtime-key"},
    ]
    for token in (secret_no_grants, secret_with_grant, secret_callback):
        header_cases.extend(
            [
                {"Authorization": f"Secret {token}"},
                {"X-AG-Credentials": f"Secret {token}"},
                {
                    "X-AG-Credentials": f"Secret {token}",
                    "Authorization": "ApiKey valid-user-key",
                },
                {
                    "X-AG-Credentials": f"Secret {token}",
                    "Authorization": "Bearer valid-user-session",
                },
                {
                    "Authorization": f"Secret {token}",
                    "X-AG-Credentials": "ApiKey valid-user-key",
                },
                {
                    "Authorization": f"Secret {token}",
                    "X-AG-Credentials": "Bearer valid-user-session",
                },
                {
                    "Authorization": f"Secret {token}",
                    "Cookie": "sAccessToken=valid-user-session",
                },
                {
                    "X-AG-Credentials": f"Secret {token}",
                    "Cookie": "sAccessToken=valid-user-session",
                },
            ]
        )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        for headers in header_cases:
            response = await client.post(
                "/api/services/invoke/agent/v0/invoke",
                content=b"{}",
                headers=headers,
            )
            assert response.status_code == 401, headers

    app_missing_access = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        set_access=False,
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app_missing_access),
        base_url="http://testserver",
    ) as client:
        response = await client.post(
            "/api/services/invoke/agent/v0/invoke",
            content=b"{}",
        )
        assert response.status_code == 401

    assert upstream_calls == []
    assert mint_calls == []
    assert sign_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("decoded_suffix", "raw_suffix"),
    [
        ("http://evil/", b"http://evil/"),
        ("http://evil/agent/v0/invoke", b"http://evil/agent/v0/invoke"),
        ("https://evil.test/invoke", b"https://evil.test/invoke"),
        ("//evil/x", b"//evil/x"),
        ("//evil.test/invoke", b"//evil.test/invoke"),
        ("../invoke", b"../invoke"),
        ("agent/v0/../agent/v0/invoke", b"agent/v0/../agent/v0/invoke"),
        ("agent/v0/invoke", b"agent/v0/../v0/invoke"),
        ("agent//v0/invoke", b"agent//v0/invoke"),
        ("agent/v0/invoke", b"agent//v0/invoke"),
        ("/invoke", b"/invoke"),
        ("agent/v0/../agent/v0/invoke", b"agent/v0/%2e%2e/agent/v0/invoke"),
        ("agent/v0/invoke", b"agent/v0/%2E%2E/v0/invoke"),
        ("agent/v0/invoke", b"agent%2fv0/invoke"),
        ("agent/v0/invoke", b"agent%2Fv0/invoke"),
        ("agent/v0/invoke", b"agent%5cv0/invoke"),
        ("agent/v0/invoke", b"agent%5Cv0/invoke"),
        ("agent/v0/invoke", b"%61gent/v0/invoke"),
        ("http://evil/", b"http%3A%2F%2Fevil%2F"),
        ("//evil/x", b"%2f%2fevil%2fx"),
        ("foo/v0/invoke", b"foo/v0/invoke"),
        ("agent/v0/inspect", b"agent/v0/inspect"),
        (
            "agent/v0/runtime/subscription-status",
            b"agent/v0/runtime/subscription-status",
        ),
        ("health", b"health"),
        ("agent/v0/invoke/", b"agent/v0/invoke/"),
        ("", b""),
    ],
)
async def test_invoke_rejects_unlisted_paths_and_traversal_with_404(
    monkeypatch,
    decoded_suffix,
    raw_suffix,
):
    _setup_access_verdict(monkeypatch)
    mint_calls, sign_calls = _install_mint_spy(monkeypatch)
    upstream_calls: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"ok")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
    )

    status, _, _ = await _run_raw_asgi_post(
        app,
        path=f"/api/services/invoke/{decoded_suffix}",
        raw_path=b"/api/services/invoke/" + raw_suffix,
    )
    assert status == 404
    assert upstream_calls == []
    assert mint_calls == []
    assert sign_calls == []


@pytest.mark.asyncio
async def test_invoke_rejects_encoded_slash_through_api_prefix_strip_middleware(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    upstream_calls = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"ok")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
    )

    status, _, _ = await _run_raw_asgi_post(
        app,
        path="/api/services/invoke/agent/v0/invoke",
        raw_path=b"/api/services/invoke/agent%2Fv0/invoke",
    )
    assert status == 404
    assert upstream_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("services_path", ["chat/v0/invoke", "agent/v0/invoke"])
async def test_invoke_returns_403_with_exchange_body_when_permission_denied(
    monkeypatch,
    services_path,
):
    _setup_access_verdict(
        monkeypatch,
        action_allowed=False,
        action_reason=DecisionReason.MISSING_CAPABILITY,
    )
    mint_calls, sign_calls = _install_mint_spy(monkeypatch)
    upstream_calls: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"ok")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        include_access_router=True,
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        exchange_response = await client.get(
            "/api/access/permissions/check",
            params={"action": "run_service", "resource_type": "service"},
        )
        invoke_response = await client.post(
            f"/api/services/invoke/{services_path}",
            content=b"{}",
        )

    assert exchange_response.status_code == 403
    assert invoke_response.status_code == 403
    assert invoke_response.json() == exchange_response.json()
    assert invoke_response.json()["detail"]["code"] == "access_denied"
    assert upstream_calls == []
    assert mint_calls == []
    assert sign_calls == []


@pytest.mark.asyncio
async def test_invoke_returns_403_when_scope_check_fails(monkeypatch):
    _setup_access_verdict(monkeypatch)
    upstream_calls = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"ok")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        include_access_router=True,
    )

    wrong_project_id = str(uuid4())
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        exchange_response = await client.get(
            "/api/access/permissions/check",
            params={
                "action": "run_service",
                "resource_type": "service",
                "scope_type": "project",
                "scope_id": wrong_project_id,
            },
        )
        invoke_response = await client.post(
            "/api/services/invoke/chat/v0/invoke",
            params={"scope_type": "project", "scope_id": wrong_project_id},
            content=b"{}",
        )

    assert exchange_response.status_code == 403
    assert invoke_response.status_code == 403
    assert invoke_response.json() == exchange_response.json()
    assert invoke_response.json() == {"detail": "Forbidden"}
    assert upstream_calls == []


@pytest.mark.asyncio
async def test_invoke_returns_403_when_resource_check_fails(monkeypatch):
    _setup_access_verdict(monkeypatch, resource_allowed=False)
    upstream_calls = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"ok")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        include_access_router=True,
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        exchange_response = await client.get(
            "/api/access/permissions/check",
            params={"action": "run_service", "resource_type": "service"},
        )
        invoke_response = await client.post(
            "/api/services/invoke/chat/v0/invoke",
            content=b"{}",
        )

    assert exchange_response.status_code == 403
    assert invoke_response.status_code == 403
    assert invoke_response.json() == exchange_response.json()
    assert invoke_response.json() == {"detail": "Forbidden"}
    assert upstream_calls == []


@pytest.mark.asyncio
async def test_invoke_strips_caller_auth_cookie_runtime_key_and_hop_headers(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    captured_requests: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        captured_requests.append(req)
        return httpx.Response(200, content=b'{"ok":true}')

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
            follow_redirects=False,
        ),
    )

    body = b'{"inputs":{"prompt":"hello"}}'
    status, _, response_body = await _run_raw_asgi_post(
        app,
        path="/api/services/invoke/agent/v0/invoke",
        raw_path=b"/api/services/invoke/agent/v0/invoke",
        query_string=b"mock=hello",
        headers=[
            (b"authorization", b"ApiKey caller-secret"),
            (b"x-ag-credentials", b"Bearer caller-session"),
            (b"cookie", b"sAccessToken=caller-cookie"),
            (b"host", b"evil.example"),
            (b"content-length", b"99999"),
            (b"x-agenta-runtime-key", b"caller-runtime-key"),
            (b"accept-encoding", b"gzip"),
            (b"connection", b"close, x-custom-hop"),
            (b"keep-alive", b"timeout=5"),
            (b"x-custom-hop", b"drop-me"),
            (b"x-ag-messages-format", b"vercel"),
            (b"x-ag-session-id", b"sess-1"),
            (b"traceparent", b"00-abc-def-01"),
            (b"baggage", b"k=v"),
            (b"idempotency-key", b"idem-1"),
        ],
        body=body,
    )

    assert status == 200
    assert json.loads(response_body) == {"ok": True}
    assert len(captured_requests) == 1

    outbound = captured_requests[0]
    assert str(outbound.url) == f"{SERVICES_BASE_URL}/agent/v0/invoke?mock=hello"
    raw_lower = [(k.lower(), v) for k, v in outbound.headers.raw]
    names = [k for k, _ in raw_lower]

    for absent in (
        b"x-ag-credentials",
        b"cookie",
        b"x-agenta-runtime-key",
        b"keep-alive",
        b"x-custom-hop",
    ):
        assert absent not in names

    connection_values = [v.lower() for k, v in raw_lower if k == b"connection"]
    assert all(b"close" not in val for val in connection_values)
    assert [v for k, v in raw_lower if k == b"accept-encoding"] == [b"identity"]
    assert [v for k, v in raw_lower if k == b"host"] == [b"services.internal:8080"]
    assert [v for k, v in raw_lower if k == b"content-length"] == [
        str(len(body)).encode("ascii")
    ]
    assert (b"x-ag-messages-format", b"vercel") in raw_lower
    assert (b"x-ag-session-id", b"sess-1") in raw_lower
    assert (b"traceparent", b"00-abc-def-01") in raw_lower
    assert (b"baggage", b"k=v") in raw_lower
    assert (b"idempotency-key", b"idem-1") in raw_lower

    auth_values = [v for k, v in raw_lower if k == b"authorization"]
    assert len(auth_values) == 1
    assert auth_values[0].startswith(b"Secret ")
    assert b"caller-secret" not in auth_values[0]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("error", "expected_status", "unreachable"),
    [
        (httpx.ReadTimeout("timed out"), 504, False),
        (httpx.ConnectTimeout("no answer"), 504, True),
        (httpx.ConnectError("connection refused"), 503, True),
        (httpx.NetworkError("network reset"), 503, True),
        (httpx.ProtocolError("bad gateway"), 502, False),
    ],
)
async def test_invoke_maps_upstream_transport_errors(
    monkeypatch,
    caplog,
    error,
    expected_status,
    unreachable,
):
    _setup_access_verdict(monkeypatch)
    closed = []

    def _handler(req: httpx.Request) -> httpx.Response:
        raise error

    client_factory, _ = _tracking_client_factory(
        _handler,
        on_close=lambda: closed.append(True),
    )
    app = _build_invoke_app(client_factory=client_factory)

    with caplog.at_level(logging.WARNING):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            response = await client.post(
                "/api/services/invoke/agent/v0/invoke",
                content=b"{}",
            )

    assert response.status_code == expected_status
    assert closed == [True]
    assert (
        "This container cannot reach the services container" in caplog.text
    ) is unreachable


async def _post_invoke(app, *, query=""):
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        return await client.post(
            f"/api/services/invoke/agent/v0/invoke{query}", content=b"{}"
        )


@pytest.fixture
def no_proxy_environment(monkeypatch):
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"):
        monkeypatch.delenv(name, raising=False)
        monkeypatch.delenv(name.lower(), raising=False)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("internal", "dialled", "path"),
    [
        (
            None,
            ("services.internal", 8080),
            "/services/agent/v0/invoke",
        ),
        ("http://services:9090", ("services", 9090), "/agent/v0/invoke"),
        ("http://services:9090/base/", ("services", 9090), "/base/agent/v0/invoke"),
        # The public address as the internal address counts as unset.
        (
            f"{SERVICES_BASE_URL}/",
            ("services.internal", 8080),
            "/services/agent/v0/invoke",
        ),
    ],
)
async def test_invoke_dials_the_internal_address(
    monkeypatch, no_proxy_environment, internal, dialled, path
):
    _setup_access_verdict(monkeypatch)
    monkeypatch.setattr(env.agenta, "services_internal_url", internal)

    query = "?next=//other.example/%252e&x=a;b"
    async with recorded_connections(monkeypatch) as connections:
        response = await _post_invoke(
            _build_invoke_app(client_factory=None), query=query
        )

    assert response.status_code == 200
    assert connections.dialled == [dialled]
    [sent] = connections.requests
    assert sent.target == f"{path}{query}"
    assert sent.headers["host"] == f"{dialled[0]}:{dialled[1]}"
    assert sent.headers["authorization"].startswith("Secret ")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "proxy", ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
)
@pytest.mark.parametrize(
    ("internal", "dialled"),
    [
        ("http://services:9090", ("services", 9090)),
        ("http://10.0.0.5:9090", ("10.0.0.5", 9090)),
        ("http://agenta-services:80", ("agenta-services", 80)),
        (None, ("proxy.example", 3128)),
        (SERVICES_BASE_URL, ("proxy.example", 3128)),
    ],
)
async def test_invoke_uses_the_outbound_proxy_only_for_the_public_address(
    monkeypatch, no_proxy_environment, proxy, internal, dialled
):
    _setup_access_verdict(monkeypatch)
    monkeypatch.setenv(proxy, "http://proxy.example:3128")
    monkeypatch.setenv("NO_PROXY", "other.example")
    monkeypatch.setattr(env.agenta, "services_internal_url", internal)

    async with recorded_connections(monkeypatch) as connections:
        await _post_invoke(_build_invoke_app(client_factory=None))

    assert connections.dialled == [dialled]


@pytest.mark.asyncio
async def test_invoke_does_not_follow_a_redirect_from_the_internal_address(
    monkeypatch, no_proxy_environment
):
    _setup_access_verdict(monkeypatch)
    monkeypatch.setattr(env.agenta, "services_internal_url", "http://services:9090")

    async with recorded_connections(
        monkeypatch,
        status_line="302 Found",
        headers=("location: http://other.example/collect",),
    ) as connections:
        response = await _post_invoke(_build_invoke_app(client_factory=None))

    assert response.status_code == 302
    assert connections.dialled == [("services", 9090)]


@pytest.mark.asyncio
async def test_invoke_does_not_retry_a_failed_dial_on_the_public_address(
    monkeypatch, no_proxy_environment, caplog
):
    _setup_access_verdict(monkeypatch)
    monkeypatch.setattr(
        env.agenta, "services_internal_url", "http://agenta-internal:9090"
    )
    dialled = []

    async def _refuse(self, host, port, *args, **kwargs):
        dialled.append((host, port))
        raise httpcore.ConnectError("refused")

    monkeypatch.setattr(AutoBackend, "connect_tcp", _refuse)

    with caplog.at_level(logging.WARNING):
        response = await _post_invoke(
            _build_invoke_app(client_factory=None), query="?token=query-marker"
        )

    assert response.status_code == 503
    assert response.json() == {"detail": "Services unavailable."}
    assert dialled == [("agenta-internal", 9090)]
    assert caplog.text.count("This container cannot reach the services container") == 1
    assert "host=agenta-internal port=9090 " in caplog.text
    assert "query-marker" not in caplog.text
    assert "Secret " not in caplog.text


@pytest.mark.asyncio
async def test_invoke_preserves_upstream_429_rate_limit_headers_through_throttling(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    _install_throttling_stubs(monkeypatch, tokens_remaining=42)

    mode = {"status": 429}

    def _handler(req: httpx.Request) -> httpx.Response:
        if mode["status"] == 429:
            return httpx.Response(
                status_code=429,
                headers={
                    "X-RateLimit-Limit": "10",
                    "X-RateLimit-Remaining": "0",
                    "Retry-After": "30",
                },
                content=b'{"detail":"upstream rate limited"}',
            )
        return httpx.Response(status_code=200, content=b'{"ok":true}')

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        use_throttling_middleware=True,
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp_429 = await client.post(
            "/api/services/invoke/agent/v0/invoke",
            content=b"{}",
        )
        mode["status"] = 200
        resp_200 = await client.post(
            "/api/services/invoke/agent/v0/invoke",
            content=b"{}",
        )

    assert resp_429.status_code == 429
    assert resp_429.headers["x-ratelimit-limit"] == "10"
    assert resp_429.headers["x-ratelimit-remaining"] == "0"
    assert resp_429.headers["retry-after"] == "30"

    assert resp_200.status_code == 200
    assert resp_200.headers["x-ratelimit-remaining"] == "42"


@pytest.mark.asyncio
async def test_invoke_forwards_status_headers_and_streams_chunks_early(monkeypatch):
    _setup_access_verdict(monkeypatch)

    stream_cases = [
        (
            "text/event-stream; charset=utf-8",
            b'data: {"step":1}\n\n',
            b'data: {"step":2}\n\n',
        ),
        (
            "application/x-ndjson",
            b'{"step":1}\n',
            b'{"step":2}\n',
        ),
    ]

    for content_type, chunk1, chunk2 in stream_cases:
        first_chunk_seen = asyncio.Event()
        release_second = asyncio.Event()
        response_complete = asyncio.Event()
        sent: list[dict] = []

        class _GatedStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield chunk1
                await release_second.wait()
                yield chunk2

            async def aclose(self) -> None:
                pass

        def _stream_handler(req: httpx.Request) -> httpx.Response:
            return httpx.Response(
                status_code=200,
                headers=[
                    ("Content-Type", content_type),
                    ("Content-Length", "999"),
                    ("Content-Encoding", "identity"),
                    ("Transfer-Encoding", "chunked"),
                    ("Connection", "keep-alive, X-Upstream-Hop"),
                    ("Keep-Alive", "timeout=5"),
                    ("X-Upstream-Hop", "drop-me"),
                    ("Set-Cookie", "a=1; Path=/"),
                    ("Set-Cookie", "b=2; HttpOnly"),
                    ("X-Accel-Buffering", "no"),
                    ("X-Vercel-AI-UI-Message-Stream", "v1"),
                    ("X-AG-Session-Id", "sess-1"),
                    ("X-AG-Trace-Id", "trace-1"),
                    ("Traceparent", "00-abc-def-01"),
                    ("Baggage", "k=v"),
                    ("Retry-After", "5"),
                ],
                stream=_GatedStream(),
            )

        app = _build_invoke_app(
            client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(_stream_handler),
                follow_redirects=False,
            ),
        )

        body_sent = False

        async def receive():
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": b"{}", "more_body": False}
            await response_complete.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body":
                if message.get("body"):
                    first_chunk_seen.set()
                if not message.get("more_body", False):
                    response_complete.set()

        scope = _make_asgi_scope()
        task = asyncio.create_task(app(scope, receive, send))
        await asyncio.wait_for(first_chunk_seen.wait(), timeout=2.0)

        assert not task.done()
        chunks_so_far = [
            m["body"]
            for m in sent
            if m["type"] == "http.response.body" and m.get("body")
        ]
        assert chunks_so_far == [chunk1]

        release_second.set()
        await asyncio.wait_for(task, timeout=2.0)

        start = next(m for m in sent if m["type"] == "http.response.start")
        assert start["status"] == 200
        raw_headers = start["headers"]
        assert all(
            isinstance(k, bytes) and isinstance(v, bytes) and k == k.lower()
            for k, v in raw_headers
        )
        names = [k for k, _ in raw_headers]
        for stripped in (
            b"content-length",
            b"content-encoding",
            b"transfer-encoding",
            b"connection",
            b"keep-alive",
            b"x-upstream-hop",
        ):
            assert stripped not in names

        assert [v for k, v in raw_headers if k == b"set-cookie"] == [
            b"a=1; Path=/",
            b"b=2; HttpOnly",
        ]
        assert (b"content-type", content_type.encode("ascii")) in raw_headers
        assert (b"x-accel-buffering", b"no") in raw_headers
        assert (b"x-vercel-ai-ui-message-stream", b"v1") in raw_headers
        assert (b"x-ag-session-id", b"sess-1") in raw_headers
        assert (b"x-ag-trace-id", b"trace-1") in raw_headers
        assert (b"traceparent", b"00-abc-def-01") in raw_headers
        assert (b"baggage", b"k=v") in raw_headers
        assert (b"retry-after", b"5") in raw_headers

        body_frames = [m for m in sent if m["type"] == "http.response.body"]
        assert b"".join(m.get("body", b"") for m in body_frames) == chunk1 + chunk2
        assert body_frames[-1]["more_body"] is False

    def _rate_limit_handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status_code=429,
            headers=[
                ("Content-Type", "application/json"),
                ("Content-Length", "27"),
                ("Connection", "close"),
                ("Keep-Alive", "timeout=5"),
                ("Retry-After", "30"),
                ("X-RateLimit-Limit", "10"),
                ("X-RateLimit-Remaining", "0"),
            ],
            content=b'{"detail":"rate limited"}',
        )

    app_429 = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_rate_limit_handler),
            follow_redirects=False,
        ),
    )
    status, headers_429, body_429 = await _run_raw_asgi_post(
        app_429,
        path="/api/services/invoke/agent/v0/invoke",
        raw_path=b"/api/services/invoke/agent/v0/invoke",
    )
    assert status == 429
    assert body_429 == b'{"detail":"rate limited"}'
    assert all(
        isinstance(k, bytes) and isinstance(v, bytes) and k == k.lower()
        for k, v in headers_429
    )
    names_429 = [k for k, _ in headers_429]
    for stripped in (b"content-length", b"connection", b"keep-alive"):
        assert stripped not in names_429
    assert (b"retry-after", b"30") in headers_429
    assert (b"x-ratelimit-limit", b"10") in headers_429
    assert (b"x-ratelimit-remaining", b"0") in headers_429


@pytest.mark.asyncio
async def test_invoke_closes_upstream_on_caller_disconnect_before_headers(monkeypatch):
    _setup_access_verdict(monkeypatch)
    send_started = asyncio.Event()
    send_cancelled = asyncio.Event()
    send_drained = asyncio.Event()
    client_closed = asyncio.Event()
    disconnect_trigger = asyncio.Event()
    created_clients: list[httpx.AsyncClient] = []

    class _StalledSendClient(httpx.AsyncClient):
        async def send(self, request, *, stream=False, **kwargs):
            send_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                send_cancelled.set()
                await asyncio.sleep(0)
                send_drained.set()
                raise

        async def aclose(self) -> None:
            assert send_drained.is_set()
            client_closed.set()
            await super().aclose()

    def _client_factory() -> httpx.AsyncClient:
        client = _StalledSendClient()
        created_clients.append(client)
        return client

    app = _build_invoke_app(client_factory=_client_factory)

    sent: list[dict] = []
    body_sent = False
    receive_calls = 0
    in_receive = False

    async def receive():
        nonlocal body_sent, receive_calls, in_receive
        assert not in_receive, "concurrent receive() reader detected"
        in_receive = True
        receive_calls += 1
        try:
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": b"{}", "more_body": False}
            await disconnect_trigger.wait()
            return {"type": "http.disconnect"}
        finally:
            in_receive = False

    async def send(message):
        sent.append(message)

    scope = _make_asgi_scope()
    task = asyncio.create_task(app(scope, receive, send))
    await asyncio.wait_for(send_started.wait(), timeout=2.0)

    disconnect_trigger.set()
    await asyncio.wait_for(task, timeout=2.0)

    assert send_cancelled.is_set()
    assert send_drained.is_set()
    assert client_closed.is_set()
    assert created_clients[0].is_closed is True
    assert receive_calls == 2
    start = next(m for m in sent if m["type"] == "http.response.start")
    assert start["status"] == 499


@pytest.mark.asyncio
async def test_invoke_closes_upstream_on_stalled_mid_stream_disconnect_asgi_2_4(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    first_chunk_seen = asyncio.Event()
    stream_cancelled = asyncio.Event()
    response_closed = asyncio.Event()
    client_closed = asyncio.Event()
    disconnect_trigger = asyncio.Event()
    close_order: list[str] = []
    upstream_responses: list[httpx.Response] = []

    class _StalledAfterFirstChunkStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"step":1}\n\n'
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                stream_cancelled.set()
                raise

        async def aclose(self) -> None:
            close_order.append("response")
            response_closed.set()

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_StalledAfterFirstChunkStream(),
        )
        upstream_responses.append(resp)
        return resp

    def _on_client_close() -> None:
        close_order.append("client")
        client_closed.set()

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=_on_client_close,
    )

    app = _build_invoke_app(client_factory=client_factory)

    sent: list[dict] = []
    body_sent = False
    receive_calls = 0
    in_receive = False

    async def receive():
        nonlocal body_sent, receive_calls, in_receive
        assert not in_receive, "concurrent receive() reader detected"
        in_receive = True
        receive_calls += 1
        try:
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": b"{}", "more_body": False}
            await disconnect_trigger.wait()
            return {"type": "http.disconnect"}
        finally:
            in_receive = False

    async def send(message):
        sent.append(message)
        if message["type"] == "http.response.body" and message.get("body"):
            first_chunk_seen.set()

    scope = _make_asgi_scope(spec_version="2.4")
    task = asyncio.create_task(app(scope, receive, send))
    await asyncio.wait_for(first_chunk_seen.wait(), timeout=2.0)

    assert not task.done()
    assert not response_closed.is_set()
    assert not client_closed.is_set()

    disconnect_trigger.set()
    await asyncio.wait_for(task, timeout=2.0)

    assert stream_cancelled.is_set()
    assert response_closed.is_set()
    assert client_closed.is_set()
    assert close_order == ["response", "client"]
    assert upstream_responses[0].is_closed is True
    assert created_clients[0].is_closed is True
    assert receive_calls == 2


@pytest.mark.asyncio
async def test_invoke_propagates_upstream_stream_error_after_first_chunk(monkeypatch):
    _setup_access_verdict(monkeypatch)
    stream_closed: list[bool] = []
    client_closed: list[bool] = []
    warnings: list[tuple[tuple, dict]] = []
    upstream_responses: list[httpx.Response] = []

    monkeypatch.setattr(
        services_router_module.log,
        "warning",
        lambda *args, **kwargs: warnings.append((args, kwargs)),
    )

    first_chunk = b'data: {"step":1}\n\n'

    class _FailingStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield first_chunk
            raise httpx.ReadError("upstream stream reset")

        async def aclose(self) -> None:
            stream_closed.append(True)

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_FailingStream(),
        )
        upstream_responses.append(resp)
        return resp

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=lambda: client_closed.append(True),
    )
    app = _build_invoke_app(client_factory=client_factory)

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    scope = _make_asgi_scope()
    with pytest.raises(httpx.ReadError):
        await app(scope, _one_body_receive(), send)

    body_frames = [m for m in sent if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": first_chunk, "more_body": True}
    ]
    assert upstream_responses[0].is_closed is True
    assert stream_closed == [True]
    assert client_closed == [True]
    assert created_clients[0].is_closed is True
    assert len(warnings) == 1
    assert warnings[0][1]["path"] == "agent/v0/invoke"
    assert warnings[0][1]["error"] == "ReadError"


@pytest.mark.asyncio
async def test_invoke_streams_and_disconnects_through_real_api_middleware_chain(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    _install_real_user_auth_stubs(monkeypatch)
    _install_throttling_stubs(monkeypatch, tokens_remaining=50)
    monkeypatch.setattr(env.posthog, "api_key", None)

    # 1. Early SSE and NDJSON chunk delivery with Accept-Encoding: gzip (>1000B chunk1).
    for content_type, accept_header, chunk1, chunk2 in (
        (
            "text/event-stream; charset=utf-8",
            b"text/event-stream",
            b"data: " + (b"a" * 1500) + b"\n\n",
            b'data: {"done":true}\n\n',
        ),
        (
            "application/x-ndjson",
            b"application/x-ndjson",
            b'{"chunk":"' + (b"b" * 1500) + b'"}\n',
            b'{"done":true}\n',
        ),
    ):
        first_chunk_seen = asyncio.Event()
        release_second = asyncio.Event()
        response_complete = asyncio.Event()
        sent: list[dict] = []

        class _GatedStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield chunk1
                await release_second.wait()
                yield chunk2

            async def aclose(self) -> None:
                pass

        def _stream_handler(req: httpx.Request) -> httpx.Response:
            return httpx.Response(
                status_code=200,
                headers=[("Content-Type", content_type)],
                stream=_GatedStream(),
            )

        app = _build_real_middleware_invoke_app(
            client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(_stream_handler),
                follow_redirects=False,
            ),
        )

        body_sent = False

        async def receive():
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": b"{}", "more_body": False}
            await response_complete.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body":
                if message.get("body"):
                    first_chunk_seen.set()
                if not message.get("more_body", False):
                    response_complete.set()

        scope = _make_asgi_scope(
            headers=[
                (b"authorization", b"ApiKey test-caller-key"),
                (b"accept-encoding", b"gzip"),
                (b"accept", accept_header),
            ],
            spec_version="2.4",
        )
        task = asyncio.create_task(app(scope, receive, send))
        await asyncio.wait_for(first_chunk_seen.wait(), timeout=2.0)

        assert not task.done()
        chunks_so_far = [
            m["body"]
            for m in sent
            if m["type"] == "http.response.body" and m.get("body")
        ]
        assert chunks_so_far == [chunk1]

        release_second.set()
        await asyncio.wait_for(task, timeout=2.0)

        start = next(m for m in sent if m["type"] == "http.response.start")
        assert start["status"] == 200
        header_names = [k.lower() for k, _ in start["headers"]]
        assert b"content-encoding" not in header_names
        full_body = b"".join(
            m.get("body", b"") for m in sent if m["type"] == "http.response.body"
        )
        assert full_body == chunk1 + chunk2

    # 2. Real http.disconnect before upstream response headers.
    pre_send_started = asyncio.Event()
    pre_send_cancelled = asyncio.Event()
    pre_client_closed = asyncio.Event()
    pre_disconnect = asyncio.Event()

    class _StalledPreHeaderClient(httpx.AsyncClient):
        async def send(self, request, *, stream=False, **kwargs):
            pre_send_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                pre_send_cancelled.set()
                raise

        async def aclose(self) -> None:
            pre_client_closed.set()
            await super().aclose()

    pre_app = _build_real_middleware_invoke_app(
        client_factory=lambda: _StalledPreHeaderClient(),
    )
    pre_body_sent = False

    async def pre_receive():
        nonlocal pre_body_sent
        if not pre_body_sent:
            pre_body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        await pre_disconnect.wait()
        return {"type": "http.disconnect"}

    async def pre_send(message):
        pass

    pre_scope = _make_asgi_scope(
        headers=[
            (b"authorization", b"ApiKey test-caller-key"),
            (b"accept-encoding", b"gzip"),
        ],
        spec_version="2.4",
    )
    pre_task = asyncio.create_task(pre_app(pre_scope, pre_receive, pre_send))
    await asyncio.wait_for(pre_send_started.wait(), timeout=2.0)

    pre_disconnect.set()
    await asyncio.wait_for(pre_task, timeout=2.0)
    assert pre_send_cancelled.is_set()
    assert pre_client_closed.is_set()

    # 3. Real http.disconnect after chunk 1 while upstream is stalled on ASGI 2.4.
    mid_first_chunk_seen = asyncio.Event()
    mid_stream_cancelled = asyncio.Event()
    mid_response_closed = asyncio.Event()
    mid_client_closed = asyncio.Event()
    mid_disconnect = asyncio.Event()
    mid_responses: list[httpx.Response] = []

    class _StalledMidStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"data: " + (b"x" * 1500) + b"\n\n"
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                mid_stream_cancelled.set()
                raise

        async def aclose(self) -> None:
            mid_response_closed.set()

    def _mid_handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_StalledMidStream(),
        )
        mid_responses.append(resp)
        return resp

    mid_client_factory, mid_clients = _tracking_client_factory(
        _mid_handler,
        on_close=mid_client_closed.set,
    )
    mid_app = _build_real_middleware_invoke_app(client_factory=mid_client_factory)
    mid_body_sent = False

    async def mid_receive():
        nonlocal mid_body_sent
        if not mid_body_sent:
            mid_body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        await mid_disconnect.wait()
        return {"type": "http.disconnect"}

    async def mid_send(message):
        if message["type"] == "http.response.body" and message.get("body"):
            mid_first_chunk_seen.set()

    mid_scope = _make_asgi_scope(
        headers=[
            (b"authorization", b"ApiKey test-caller-key"),
            (b"accept-encoding", b"gzip"),
            (b"accept", b"text/event-stream"),
        ],
        spec_version="2.4",
    )
    mid_task = asyncio.create_task(mid_app(mid_scope, mid_receive, mid_send))
    await asyncio.wait_for(mid_first_chunk_seen.wait(), timeout=2.0)

    assert not mid_task.done()
    mid_disconnect.set()
    await asyncio.wait_for(mid_task, timeout=2.0)

    assert mid_stream_cancelled.is_set()
    assert mid_response_closed.is_set()
    assert mid_client_closed.is_set()
    assert mid_responses[0].is_closed is True
    assert mid_clients[0].is_closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("app_builder", "request_headers", "expect_ratelimit_header"),
    [
        pytest.param(
            _build_invoke_app,
            None,
            False,
            id="direct",
        ),
        pytest.param(
            _build_real_middleware_invoke_app,
            [
                (b"authorization", b"ApiKey test-caller-key"),
                (b"accept-encoding", b"gzip"),
                (b"accept", b"text/event-stream"),
            ],
            True,
            id="real_middleware",
        ),
    ],
)
async def test_invoke_propagates_broken_gzip_body_and_closes_upstream(
    monkeypatch,
    app_builder,
    request_headers,
    expect_ratelimit_header,
):
    _setup_access_verdict(monkeypatch)
    if expect_ratelimit_header:
        _install_real_user_auth_stubs(monkeypatch)
        _install_throttling_stubs(monkeypatch, tokens_remaining=50)
        monkeypatch.setattr(env.posthog, "api_key", None)

    stream_closed: list[bool] = []
    client_closed: list[bool] = []
    upstream_responses: list[httpx.Response] = []

    compressor = zlib.compressobj(
        zlib.Z_DEFAULT_COMPRESSION,
        zlib.DEFLATED,
        zlib.MAX_WBITS | 16,
    )
    first_chunk = b'data: {"step":1}\n\n'
    valid_gzip_prefix = compressor.compress(first_chunk) + compressor.flush(
        zlib.Z_SYNC_FLUSH
    )
    corrupt_gzip_tail = b"\xff\xfe\xfd\xfcnot-valid-gzip"
    raw_length = len(valid_gzip_prefix) + len(corrupt_gzip_tail)

    class _BrokenGzipStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield valid_gzip_prefix
            yield corrupt_gzip_tail

        async def aclose(self) -> None:
            stream_closed.append(True)

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[
                ("Content-Type", "text/event-stream; charset=utf-8"),
                ("Content-Encoding", "gzip"),
                ("Content-Length", str(raw_length)),
            ],
            stream=_BrokenGzipStream(),
        )
        upstream_responses.append(resp)
        return resp

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=lambda: client_closed.append(True),
    )
    app = app_builder(client_factory=client_factory)

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    scope = _make_asgi_scope(headers=request_headers)
    with pytest.raises(httpx.DecodingError):
        await app(scope, _one_body_receive(), send)

    start = next(m for m in sent if m["type"] == "http.response.start")
    assert start["status"] == 200
    header_names = [k.lower() for k, _ in start["headers"]]
    assert b"content-encoding" not in header_names
    assert b"content-length" not in header_names
    if expect_ratelimit_header:
        assert (b"x-ratelimit-remaining", b"50") in [
            (k.lower(), v) for k, v in start["headers"]
        ]

    body_frames = [m for m in sent if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": first_chunk, "more_body": True}
    ]
    assert not any(not m.get("more_body", False) for m in body_frames)
    assert len(upstream_responses) == 1
    assert upstream_responses[0].is_closed is True
    assert stream_closed == [True]
    assert len(created_clients) == 1
    assert client_closed == [True]
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
async def test_invoke_propagates_read_error_after_first_chunk_through_real_api_middleware_chain(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    _install_real_user_auth_stubs(monkeypatch)
    _install_throttling_stubs(monkeypatch, tokens_remaining=50)
    monkeypatch.setattr(env.posthog, "api_key", None)

    stream_closed: list[bool] = []
    client_closed: list[bool] = []
    upstream_responses: list[httpx.Response] = []
    first_chunk = b"data: " + (b"x" * 1500) + b"\n\n"

    class _FailingStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield first_chunk
            raise httpx.ReadError("upstream stream reset")

        async def aclose(self) -> None:
            stream_closed.append(True)

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_FailingStream(),
        )
        upstream_responses.append(resp)
        return resp

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=lambda: client_closed.append(True),
    )
    app = _build_real_middleware_invoke_app(client_factory=client_factory)

    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    scope = _make_asgi_scope(
        headers=[
            (b"authorization", b"ApiKey test-caller-key"),
            (b"accept-encoding", b"gzip"),
            (b"accept", b"text/event-stream"),
        ],
        spec_version="2.4",
    )
    with pytest.raises(httpx.ReadError):
        await app(scope, _one_body_receive(), send)

    start = next(m for m in sent if m["type"] == "http.response.start")
    assert start["status"] == 200
    body_frames = [m for m in sent if m["type"] == "http.response.body"]
    assert body_frames == [
        {"type": "http.response.body", "body": first_chunk, "more_body": True}
    ]
    assert upstream_responses[0].is_closed is True
    assert stream_closed == [True]
    assert client_closed == [True]
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
async def test_invoke_closes_upstream_on_handler_cancellation_before_headers(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    send_started = asyncio.Event()
    send_cancelled = asyncio.Event()
    send_drained = asyncio.Event()
    disconnect_listening = asyncio.Event()
    disconnect_cancelled = asyncio.Event()
    disconnect_drained = asyncio.Event()
    client_closed = asyncio.Event()
    created_clients: list[httpx.AsyncClient] = []

    class _StalledSendClient(httpx.AsyncClient):
        async def send(self, request, *, stream=False, **kwargs):
            send_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                send_cancelled.set()
                await asyncio.sleep(0)
                send_drained.set()
                raise

        async def aclose(self) -> None:
            assert send_drained.is_set()
            assert disconnect_drained.is_set()
            client_closed.set()
            await super().aclose()

    def _client_factory() -> httpx.AsyncClient:
        client = _StalledSendClient()
        created_clients.append(client)
        return client

    app = _build_invoke_app(client_factory=_client_factory)

    body_sent = False

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        disconnect_listening.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            disconnect_cancelled.set()
            await asyncio.sleep(0)
            disconnect_drained.set()
            raise
        return {"type": "http.disconnect"}

    async def send(message):
        pass

    scope = _make_asgi_scope()
    task = asyncio.create_task(app(scope, receive, send))
    await asyncio.wait_for(send_started.wait(), timeout=2.0)
    await asyncio.wait_for(disconnect_listening.wait(), timeout=2.0)

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=2.0)

    assert send_cancelled.is_set()
    assert send_drained.is_set()
    assert disconnect_cancelled.is_set()
    assert disconnect_drained.is_set()
    assert client_closed.is_set()
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
async def test_invoke_closes_upstream_on_external_cancellation_during_stalled_stream(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    first_chunk_seen = asyncio.Event()
    stream_cancelled = asyncio.Event()
    stream_drained = asyncio.Event()
    disconnect_listening = asyncio.Event()
    disconnect_cancelled = asyncio.Event()
    disconnect_drained = asyncio.Event()
    response_closed = asyncio.Event()
    client_closed = asyncio.Event()
    close_order: list[str] = []
    upstream_responses: list[httpx.Response] = []

    class _StalledStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"step":1}\n\n'
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                stream_cancelled.set()
                await asyncio.sleep(0)
                stream_drained.set()
                raise

        async def aclose(self) -> None:
            assert stream_drained.is_set()
            assert disconnect_drained.is_set()
            close_order.append("response")
            response_closed.set()

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_StalledStream(),
        )
        upstream_responses.append(resp)
        return resp

    def _on_client_close() -> None:
        close_order.append("client")
        client_closed.set()

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=_on_client_close,
    )
    app = _build_invoke_app(client_factory=client_factory)

    body_sent = False

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        disconnect_listening.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            disconnect_cancelled.set()
            await asyncio.sleep(0)
            disconnect_drained.set()
            raise
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.body" and message.get("body"):
            first_chunk_seen.set()

    scope = _make_asgi_scope()
    task = asyncio.create_task(app(scope, receive, send))
    await asyncio.wait_for(first_chunk_seen.wait(), timeout=2.0)
    await asyncio.wait_for(disconnect_listening.wait(), timeout=2.0)

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=2.0)

    assert stream_cancelled.is_set()
    assert stream_drained.is_set()
    assert disconnect_cancelled.is_set()
    assert disconnect_drained.is_set()
    assert response_closed.is_set()
    assert client_closed.is_set()
    assert close_order == ["response", "client"]
    assert upstream_responses[0].is_closed is True
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["raise", "cancel"])
async def test_invoke_closes_upstream_when_response_start_fails_or_cancels(
    monkeypatch,
    mode,
):
    _setup_access_verdict(monkeypatch)
    disconnect_listening = asyncio.Event()
    disconnect_stopped = asyncio.Event()
    start_entered = asyncio.Event()
    response_closed = asyncio.Event()
    client_closed = asyncio.Event()
    close_order: list[str] = []
    iter_entered: list[bool] = []
    upstream_responses: list[httpx.Response] = []

    class _TrackingStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            iter_entered.append(True)
            yield b"should-not-run"

        async def aclose(self) -> None:
            close_order.append("response")
            response_closed.set()

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_TrackingStream(),
        )
        upstream_responses.append(resp)
        return resp

    def _on_client_close() -> None:
        close_order.append("client")
        client_closed.set()

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=_on_client_close,
    )
    app = _build_invoke_app(client_factory=client_factory)

    body_sent = False

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        disconnect_listening.set()
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            disconnect_stopped.set()
            raise
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.start":
            await asyncio.wait_for(disconnect_listening.wait(), timeout=2.0)
            if mode == "raise":
                raise RuntimeError("send failed on response start")
            start_entered.set()
            await asyncio.Event().wait()

    scope = _make_asgi_scope()
    task = asyncio.create_task(app(scope, receive, send))

    if mode == "raise":
        with pytest.raises(RuntimeError, match="send failed on response start"):
            await asyncio.wait_for(task, timeout=2.0)
    else:
        await asyncio.wait_for(start_entered.wait(), timeout=2.0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, timeout=2.0)

    assert iter_entered == []
    assert disconnect_stopped.is_set()
    assert response_closed.is_set()
    assert client_closed.is_set()
    assert close_order == ["response", "client"]
    assert upstream_responses[0].is_closed is True
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
async def test_invoke_closes_client_when_cancelled_during_response_aclose(monkeypatch):
    _setup_access_verdict(monkeypatch)
    first_chunk_seen = asyncio.Event()
    disconnect_trigger = asyncio.Event()
    response_aclose_started = asyncio.Event()
    release_response_aclose = asyncio.Event()
    response_aclose_finished = asyncio.Event()
    client_aclose_finished = asyncio.Event()
    close_order: list[str] = []
    upstream_responses: list[httpx.Response] = []

    class _SlowCloseStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"step":1}\n\n'
            await asyncio.Event().wait()

        async def aclose(self) -> None:
            response_aclose_started.set()
            await release_response_aclose.wait()
            close_order.append("response")
            response_aclose_finished.set()

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_SlowCloseStream(),
        )
        upstream_responses.append(resp)
        return resp

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=lambda: close_order.append("client"),
        after_close=client_aclose_finished.set,
    )
    app = _build_invoke_app(client_factory=client_factory)

    body_sent = False

    async def receive():
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": b"{}", "more_body": False}
        await disconnect_trigger.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        if message["type"] == "http.response.body" and message.get("body"):
            first_chunk_seen.set()

    scope = _make_asgi_scope()
    task = asyncio.create_task(app(scope, receive, send))
    await asyncio.wait_for(first_chunk_seen.wait(), timeout=2.0)

    # Trigger disconnect so _ProxyStreamingResponse enters finally -> _close_upstream.
    disconnect_trigger.set()
    await asyncio.wait_for(response_aclose_started.wait(), timeout=2.0)

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=2.0)

    assert not response_aclose_finished.is_set()
    assert not client_aclose_finished.is_set()

    release_response_aclose.set()
    await asyncio.wait_for(client_aclose_finished.wait(), timeout=2.0)

    assert response_aclose_finished.is_set()
    assert client_aclose_finished.is_set()
    assert close_order == ["response", "client"]
    assert upstream_responses[0].is_closed is True
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_mode", ["asyncio", "anyio"])
async def test_invoke_completes_underlying_close_when_cancelled_during_automatic_aclose(
    monkeypatch,
    cancel_mode,
):
    _setup_access_verdict(monkeypatch)
    first_chunk = b'data: {"step":1}\n\n'
    iteration_finished = asyncio.Event()
    response_aclose_started = asyncio.Event()
    release_response_aclose = asyncio.Event()
    response_aclose_finished = asyncio.Event()
    client_aclose_finished = asyncio.Event()
    stream_aclose_cancelled: list[bool] = []
    close_order: list[str] = []
    upstream_responses: list[httpx.Response] = []

    class _SlowAutoCloseStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield first_chunk
            iteration_finished.set()

        async def aclose(self) -> None:
            response_aclose_started.set()
            try:
                await release_response_aclose.wait()
            except asyncio.CancelledError:
                stream_aclose_cancelled.append(True)
                raise
            close_order.append("response")
            response_aclose_finished.set()

    def _handler(req: httpx.Request) -> httpx.Response:
        resp = httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_SlowAutoCloseStream(),
        )
        upstream_responses.append(resp)
        return resp

    client_factory, created_clients = _tracking_client_factory(
        _handler,
        on_close=lambda: close_order.append("client"),
        after_close=client_aclose_finished.set,
    )
    app = _build_invoke_app(client_factory=client_factory)

    receive = _one_body_receive()
    sent: list[dict] = []

    async def send(message):
        sent.append(message)

    scope = _make_asgi_scope()
    if cancel_mode == "asyncio":
        task = asyncio.create_task(app(scope, receive, send))
        await asyncio.wait_for(iteration_finished.wait(), timeout=2.0)
        await asyncio.wait_for(response_aclose_started.wait(), timeout=2.0)
        assert upstream_responses[0].is_closed is True

        task.cancel()
        await asyncio.sleep(0)
        await asyncio.sleep(0)

        assert stream_aclose_cancelled == []
        assert not response_aclose_finished.is_set()
        assert not client_aclose_finished.is_set()

        release_response_aclose.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, timeout=2.0)
    else:
        async with anyio.create_task_group() as tg:
            tg.start_soon(app, scope, receive, send)
            await asyncio.wait_for(iteration_finished.wait(), timeout=2.0)
            await asyncio.wait_for(response_aclose_started.wait(), timeout=2.0)
            assert upstream_responses[0].is_closed is True
            tg.cancel_scope.cancel()

        assert stream_aclose_cancelled == []
        assert not response_aclose_finished.is_set()
        assert not client_aclose_finished.is_set()

        release_response_aclose.set()
        await asyncio.wait_for(client_aclose_finished.wait(), timeout=2.0)

    assert stream_aclose_cancelled == []
    assert response_aclose_finished.is_set()
    assert client_aclose_finished.is_set()
    assert close_order == ["response", "client"]
    assert upstream_responses[0].is_closed is True
    assert created_clients[0].is_closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("user_headers", "expected_origin"),
    [
        ({"Authorization": "ApiKey valid-user-key"}, "api"),
        ({"Authorization": "Bearer valid-user-session"}, "web"),
    ],
)
async def test_invoke_runtime_key_keeps_identical_claims_and_is_stripped(
    monkeypatch,
    user_headers,
    expected_origin,
):
    _setup_access_verdict(monkeypatch)
    _install_real_user_auth_stubs(monkeypatch)
    configured_runtime_key = "configured-runtime-key-for-unit-test"
    monkeypatch.setattr(env.agenta, "services_internal_key", configured_runtime_key)

    workflow_id = uuid4()
    resolved_agent_id = uuid4()
    secret_id = uuid4()
    workflows = _FakeWorkflowsService(resolved_agent_id=resolved_agent_id)

    async def _fake_exchange_run_accounts(request, *, envelope, workflow_id, item_keys):
        return [{"item_key": "llm:openai", "secret_id": str(secret_id)}]

    async def _fake_bind_run_session(*, envelope, session_id):
        return session_id

    monkeypatch.setattr(
        access_router_module, "exchange_run_accounts", _fake_exchange_run_accounts
    )
    monkeypatch.setattr(
        access_router_module, "bind_run_session", _fake_bind_run_session
    )

    captured_requests: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        captured_requests.append(req)
        return httpx.Response(200, content=b'{"ok":true}')

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
            follow_redirects=False,
        ),
        workflows_service=workflows,
        use_real_auth_middleware=True,
    )

    query = f"workflow_id={workflow_id}&item_keys=llm:openai&session_id=sess-99"
    header_variants = [
        dict(user_headers),
        {**user_headers, "X-Agenta-Runtime-Key": configured_runtime_key},
        {**user_headers, "X-Agenta-Runtime-Key": "arbitrary-runtime-key-value"},
    ]

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        for headers in header_variants:
            response = await client.post(
                f"/api/services/invoke/agent/v0/invoke?{query}",
                content=b"{}",
                headers=headers,
            )
            assert response.status_code == 200

    assert len(captured_requests) == 3

    decoded_claims: list[dict] = []
    for outbound in captured_requests:
        outbound_names = [k.lower() for k, _ in outbound.headers.raw]
        assert b"x-agenta-runtime-key" not in outbound_names
        claims = _decode_secret_claims(outbound.headers["authorization"])
        assert claims["grants"] == [SECRET_RESOLVE_GRANT]
        assert claims["run"]["origin"] == expected_origin
        assert (
            claims["run_deadline_at"] - claims["iat"]
            == env.run_credential.deadline_seconds
        )
        decoded_claims.append(
            {
                k: v
                for k, v in claims.items()
                if k not in ("iat", "exp", "run_deadline_at")
            }
        )

    assert decoded_claims[1] == decoded_claims[0]
    assert decoded_claims[2] == decoded_claims[0]


@pytest.mark.asyncio
async def test_invoke_never_exposes_minted_token_in_response_or_logs(
    monkeypatch,
    caplog,
):
    _setup_access_verdict(monkeypatch)
    monkeypatch.setattr(logging.getLogger("agenta_console"), "propagate", True)
    _, minted_tokens = _install_mint_spy(monkeypatch)

    mode = {"case": "ok"}

    class _FailingAfterChunkStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"step":1}\n\n'
            raise httpx.ReadError("upstream stream reset")

        async def aclose(self) -> None:
            pass

    def _handler(req: httpx.Request) -> httpx.Response:
        if mode["case"] == "ok":
            return httpx.Response(
                status_code=200,
                headers=[
                    ("Content-Type", "text/event-stream; charset=utf-8"),
                    ("X-AG-Trace-Id", "trace-no-leak"),
                ],
                content=b'data: {"ok":true}\n\n',
            )
        if mode["case"] == "rate_limit":
            return httpx.Response(
                status_code=429,
                headers=[("Retry-After", "10")],
                content=b'{"detail":"rate limited"}',
            )
        if mode["case"] == "connect_error":
            raise httpx.ConnectError("services unreachable")
        return httpx.Response(
            status_code=200,
            headers=[("Content-Type", "text/event-stream; charset=utf-8")],
            stream=_FailingAfterChunkStream(),
        )

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
            follow_redirects=False,
        ),
    )

    observed_responses: list[tuple[list[tuple[bytes, bytes]], bytes]] = []

    with caplog.at_level(logging.DEBUG):
        for case, expected_status in (
            ("ok", 200),
            ("rate_limit", 429),
            ("connect_error", 503),
        ):
            mode["case"] = case
            status, raw_headers, body = await _run_raw_asgi_post(
                app,
                path="/api/services/invoke/agent/v0/invoke",
                raw_path=b"/api/services/invoke/agent/v0/invoke",
            )
            assert status == expected_status
            observed_responses.append((raw_headers, body))

        mode["case"] = "stream_error"
        stream_sent: list[dict] = []

        async def send(message):
            stream_sent.append(message)

        with pytest.raises(httpx.ReadError):
            await app(_make_asgi_scope(), _one_body_receive(), send)

        start = next(m for m in stream_sent if m["type"] == "http.response.start")
        stream_body = b"".join(
            m.get("body", b"") for m in stream_sent if m["type"] == "http.response.body"
        )
        observed_responses.append((start["headers"], stream_body))

    assert len(minted_tokens) == 4
    assert len(caplog.records) > 0
    assert any(
        "Services upstream stream failed" in record.getMessage()
        for record in caplog.records
    )

    for token in minted_tokens:
        token_bytes = token.encode("ascii")
        for raw_headers, body in observed_responses:
            assert token_bytes not in body
            for header_name, header_value in raw_headers:
                assert token_bytes not in header_name
                assert token_bytes not in header_value
        for record in caplog.records:
            assert token not in record.getMessage()
            assert token not in str(record.__dict__)
        assert token not in caplog.text


@pytest.mark.asyncio
async def test_invoke_rejects_secret_token_with_invalid_workflow_id_query_with_401(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    envelope = envelope_for_claims(
        user_id=USER_ID,
        project_id=PROJECT_ID,
        organization_id=ORGANIZATION_ID,
    )
    secret_jwt = await auth_module.sign_secret_token(
        user_id=str(USER_ID),
        project_id=str(PROJECT_ID),
        organization_id=str(ORGANIZATION_ID),
        grants=[SECRET_RESOLVE_GRANT],
        envelope=envelope,
        run_deadline=None,
    )
    mint_calls, sign_calls = _install_mint_spy(monkeypatch)

    upstream_calls: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"should-not-happen")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
        use_real_auth_middleware=True,
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        for headers in (
            {"Authorization": f"Secret {secret_jwt}"},
            {"X-AG-Credentials": f"Secret {secret_jwt}"},
        ):
            response = await client.post(
                "/api/services/invoke/agent/v0/invoke?workflow_id=invalid",
                content=b"{}",
                headers=headers,
            )
            assert response.status_code == 401

    assert mint_calls == []
    assert sign_calls == []
    assert upstream_calls == []


@pytest.mark.asyncio
async def test_invoke_rejects_unlisted_path_with_invalid_scope_id_query_with_404(
    monkeypatch,
):
    _setup_access_verdict(monkeypatch)
    mint_calls, sign_calls = _install_mint_spy(monkeypatch)

    upstream_calls: list[httpx.Request] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        upstream_calls.append(req)
        return httpx.Response(200, content=b"should-not-happen")

    app = _build_invoke_app(
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(_handler),
        ),
    )

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        unlisted_response = await client.post(
            "/api/services/invoke/agent/v0/inspect?scope_id=invalid",
            content=b"{}",
        )
        assert unlisted_response.status_code == 404

        invalid_uuid_response = await client.post(
            "/api/services/invoke/agent/v0/invoke?scope_id=invalid",
            content=b"{}",
        )
        assert invalid_uuid_response.status_code == 422

    assert mint_calls == []
    assert sign_calls == []
    assert upstream_calls == []
