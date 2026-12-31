"""The private port serves the admin and maintenance routes, each class with its own
key. Without a valid key every answer is the 404 of a path that no route claims."""

import asyncio
import re
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.testclient import TestClient
from jwt import encode
from starlette.websockets import WebSocketDisconnect

import oss.src.middlewares.access_log as access_log_module
import oss.src.middlewares.auth as auth_module
import oss.src.middlewares.private_port as private_port_module
from oss.src.middlewares.private_port import (
    ListenerDispatchMiddleware,
    PrivateApp,
    require_admin_key,
    require_maintenance_key,
)
from oss.src.core.access.principals import envelope_to_claims
from oss.src.core.accounts.dtos import AdminSimpleAccountsResponse
from oss.src.utils.env import env
from oss.tests.pytest.utils.principals import envelope_for_claims
from entrypoints.routers import app, platform_admin_accounts_service, private_app

pytestmark = pytest.mark.usefixtures("supertokens_initialized")

_ADMIN_KEY = "unit-test-admin-key-0123456789abcdef"  # gitleaks:allow
_MAINTENANCE_KEY = "unit-test-maintenance-key-0123456789"  # gitleaks:allow
_OLD_KEY = "unit-test-old-auth-key-0123456789abc"  # gitleaks:allow
_SECRET_TOKEN_KEY = "unit-test-secret-token-key-0123456789"  # gitleaks:allow
_PRIVATE_PORT = 8001

_ADMIN = {"Authorization": f"Access {_ADMIN_KEY}"}
_MAINTENANCE = {"Authorization": f"Access {_MAINTENANCE_KEY}"}
_OLD = {"Authorization": f"Access {_OLD_KEY}"}

_ADMIN_ROUTE = "/admin/simple/accounts/"
_MAINTENANCE_ROUTE = "/admin/telemetry/heartbeat"

_BAD_CREDENTIALS = [
    {},
    {"Authorization": "Access wrong-key"},
    {"Authorization": f"Access {_ADMIN_KEY}x"},
    {"Authorization": f"Access {_ADMIN_KEY[:-1]}"},
    {"Authorization": f"access {_ADMIN_KEY}"},
    {"Authorization": f"ApiKey {_ADMIN_KEY}"},
    {"Authorization": f"Bearer {_ADMIN_KEY}"},
    {"Authorization": _ADMIN_KEY},
    {"Authorization": "Access "},
    {"Authorization": "Access"},
    {"X-Ag-Credentials": f"Access {_ADMIN_KEY}"},
    _OLD,
]

_API_DIR = Path(__file__).resolve().parents[5]


@pytest.fixture(autouse=True)
def keys(monkeypatch):
    monkeypatch.setattr(env.agenta, "admin_key", _ADMIN_KEY)
    monkeypatch.setattr(env.agenta, "maintenance_key", _MAINTENANCE_KEY)
    monkeypatch.setattr(env.agenta.api, "private_port", _PRIVATE_PORT)
    monkeypatch.setattr(env.agenta.api, "private_routes_on_public_port_enabled", False)
    monkeypatch.setattr(env.agenta.api, "test_stack_enabled", False)
    monkeypatch.setattr(auth_module, "_SECRET_KEY", _OLD_KEY)


@pytest.fixture
def heartbeat(monkeypatch):
    """The maintenance route under test, without its side effect."""

    async def _sent():
        return "sent"

    monkeypatch.setattr("oss.src.apis.fastapi.telemetry.router.send_heartbeat", _sent)


def _client(port: int) -> TestClient:
    return TestClient(
        app, base_url=f"http://testserver:{port}", raise_server_exceptions=False
    )


@pytest.fixture
def private():
    return _client(_PRIVATE_PORT)


@pytest.fixture
def public():
    return _client(8000)


def _assert_not_found(response):
    """Exactly the answer of the router for a path that no route claims."""
    assert response.status_code == 404
    assert response.content == b'{"detail":"Not Found"}'
    assert response.headers["content-type"] == "application/json"
    assert "www-authenticate" not in response.headers
    assert "allow" not in response.headers


# THE PRIVATE PORT ------------------------------------------------------------


def test_router_404_has_the_bytes_this_file_expects(private):
    _assert_not_found(private.post("/admin/no-such-route", headers=_ADMIN))


def test_admin_key_opens_an_admin_route(private):
    # The empty body fails validation inside the route: the request was routed.
    response = private.post(_ADMIN_ROUTE, headers=_ADMIN, json={})

    assert response.status_code == 422


def test_maintenance_key_opens_a_maintenance_route(private, heartbeat):
    response = private.post(_MAINTENANCE_ROUTE, headers=_MAINTENANCE)

    assert response.status_code == 200
    assert response.json() == {"sent": True, "reason": "sent"}


def test_maintenance_key_does_not_open_an_admin_route(private):
    _assert_not_found(private.post(_ADMIN_ROUTE, headers=_MAINTENANCE, json={}))


def test_admin_key_does_not_open_a_maintenance_route(private, heartbeat):
    _assert_not_found(private.post(_MAINTENANCE_ROUTE, headers=_ADMIN))


_WRONG_CLASS = [(_ADMIN_ROUTE, _MAINTENANCE), (_MAINTENANCE_ROUTE, _ADMIN)]


@pytest.mark.parametrize("path,headers", _WRONG_CLASS)
@pytest.mark.parametrize("method", ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"])
def test_wrong_method_with_the_other_key_is_not_found_not_405(
    private, heartbeat, path, headers, method
):
    _assert_not_found(private.request(method, path, headers=headers))


@pytest.mark.parametrize("path,headers", _WRONG_CLASS)
def test_malformed_body_with_the_other_key_is_not_found_not_422(
    private, heartbeat, path, headers
):
    response = private.post(
        path,
        content=b"{not json",
        headers={**headers, "Content-Type": "application/json"},
    )

    _assert_not_found(response)


def test_wrong_method_with_the_right_key_is_an_ordinary_405(private):
    # The holder of the admin key may learn the methods of an admin route.
    assert private.get(_ADMIN_ROUTE, headers=_ADMIN).status_code == 405


@pytest.mark.parametrize("path", [_ADMIN_ROUTE, _MAINTENANCE_ROUTE, "/health", "/"])
@pytest.mark.parametrize("headers", _BAD_CREDENTIALS)
def test_private_port_without_a_valid_key_answers_not_found(private, path, headers):
    _assert_not_found(private.post(path, headers=headers, json={}))


@pytest.mark.parametrize("method", ["GET", "PUT", "PATCH", "HEAD", "OPTIONS"])
def test_wrong_method_without_a_key_is_not_found_not_405(private, method):
    response = private.request(method, _ADMIN_ROUTE)

    assert response.status_code == 404
    assert "allow" not in response.headers


def test_malformed_body_without_a_key_is_not_found_not_422(private):
    response = private.post(
        _ADMIN_ROUTE,
        content=b"{not json",
        headers={"Content-Type": "application/json"},
    )

    _assert_not_found(response)


def test_two_authorization_headers_are_refused(private):
    response = private.post(
        _ADMIN_ROUTE,
        headers=[
            ("Authorization", f"Access {_ADMIN_KEY}"),
            ("Authorization", "Access other"),
        ],
        json={},
    )

    _assert_not_found(response)


@pytest.mark.parametrize("unset", ["", "   ", "replace-me"])
def test_an_unconfigured_key_opens_nothing(private, monkeypatch, unset):
    monkeypatch.setattr(env.agenta, "admin_key", unset)
    monkeypatch.setattr(env.agenta, "maintenance_key", unset)

    _assert_not_found(
        private.post(_ADMIN_ROUTE, headers={"Authorization": f"Access {unset}"})
    )


def test_preflight_on_the_private_port_gets_no_cors_headers(private):
    response = private.options(
        _ADMIN_ROUTE,
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization",
        },
    )

    _assert_not_found(response)
    assert not [name for name in response.headers if name.startswith("access-control")]


def test_public_routes_are_not_served_on_the_private_port(private):
    _assert_not_found(private.get("/health"))
    _assert_not_found(private.get("/health", headers=_ADMIN))
    _assert_not_found(private.get("/openapi.json", headers=_ADMIN))
    _assert_not_found(private.get("/docs", headers=_ADMIN))


def test_websocket_on_the_private_port_is_closed_and_logged(private, events):
    with pytest.raises(WebSocketDisconnect):
        # The test client takes the port of a WebSocket from the URL, not from its
        # base URL.
        url = f"ws://testserver:{_PRIVATE_PORT}{_ADMIN_ROUTE}"
        with private.websocket_connect(url, headers=_ADMIN):
            pass

    assert events == [
        (
            "[auth] admin call refused",
            {
                "path": _ADMIN_ROUTE,
                "method": "WEBSOCKET",
                "reason": "private_port_websocket",
            },
        )
    ]


def test_api_prefix_is_accepted_on_the_private_port(private):
    response = private.post(f"/api{_ADMIN_ROUTE}", headers=_ADMIN, json={})

    assert response.status_code == 422


# THE PUBLIC PORT -------------------------------------------------------------


@pytest.mark.parametrize("headers", [_ADMIN, _MAINTENANCE])
@pytest.mark.parametrize("prefix", ["", "/api"])
@pytest.mark.parametrize("path", [_ADMIN_ROUTE, _MAINTENANCE_ROUTE])
def test_new_keys_open_nothing_on_the_public_port(public, headers, prefix, path):
    _assert_not_found(public.post(prefix + path, headers=headers, json={}))


def test_old_key_still_opens_admin_routes_on_the_public_port(public, heartbeat):
    assert public.post(f"/api{_ADMIN_ROUTE}", headers=_OLD, json={}).status_code == 422
    assert public.post(_MAINTENANCE_ROUTE, headers=_OLD).status_code == 200


def test_public_routes_stay_on_the_public_port(public):
    assert public.get("/health").json() == {"status": "ok"}


# THE SECRET TOKEN KEY ----------------------------------------------------------


def _run_credential() -> str:
    """A valid run credential, signed with the secret token key."""
    now = int(datetime.now(timezone.utc).timestamp())
    scope = {
        name: str(uuid4()) for name in ("user_id", "project_id", "organization_id")
    }
    token = encode(
        payload={
            **scope,
            **envelope_to_claims(envelope=envelope_for_claims(**scope)),
            "iat": now,
            "exp": now + 600,
            "run_deadline_at": now + 3600,
        },
        key=_SECRET_TOKEN_KEY,
        algorithm="HS256",
        headers={"kid": "secret-token-1"},
    )
    request = Request({"type": "http", "method": "GET", "path": "/", "headers": []})
    asyncio.run(auth_module.verify_secret_token(request=request, secret_token=token))
    assert request.state.user_id == scope["user_id"]
    return token


@pytest.mark.parametrize("port", [8000, _PRIVATE_PORT])
@pytest.mark.parametrize("on_test_stack", [False, True])
def test_the_secret_token_key_opens_no_admin_or_maintenance_route(
    request, monkeypatch, port, on_test_stack
):
    handled = []

    async def _create(**_):
        handled.append(_ADMIN_ROUTE)
        return AdminSimpleAccountsResponse()

    async def _sent():
        handled.append(_MAINTENANCE_ROUTE)
        return "sent"

    monkeypatch.setattr(
        platform_admin_accounts_service, "create_simple_accounts", _create
    )
    monkeypatch.setattr("oss.src.apis.fastapi.telemetry.router.send_heartbeat", _sent)
    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", _SECRET_TOKEN_KEY)
    if on_test_stack:
        request.getfixturevalue("test_stack")
    client = _client(port)
    calls = [(_ADMIN_ROUTE, _ADMIN), (_MAINTENANCE_ROUTE, _MAINTENANCE)]

    for credential in (f"Secret {_run_credential()}", f"Access {_SECRET_TOKEN_KEY}"):
        for path, _ in calls:
            headers = {"Authorization": credential}
            _assert_not_found(client.post(path, headers=headers, json={"accounts": {}}))
    assert handled == []

    # The same calls reach the handlers with the key of the route.
    for path, key in calls:
        headers = key if port == _PRIVATE_PORT else _OLD
        assert client.post(path, headers=headers, json={"accounts": {}}).is_success
    assert handled == [_ADMIN_ROUTE, _MAINTENANCE_ROUTE]


# THE TEST-STACK SETTING --------------------------------------------------------


@pytest.fixture
def test_stack(monkeypatch):
    monkeypatch.setattr(env.agenta.api, "private_routes_on_public_port_enabled", True)
    monkeypatch.setattr(env.agenta.api, "test_stack_enabled", True)


@pytest.mark.parametrize(
    "setting", ["test_stack_enabled", "private_routes_on_public_port_enabled"]
)
def test_one_setting_alone_keeps_private_routes_closed(monkeypatch, public, setting):
    monkeypatch.setattr(env.agenta.api, setting, True)
    _assert_not_found(public.post(_ADMIN_ROUTE, headers=_ADMIN, json={}))
    _assert_not_found(public.post(_MAINTENANCE_ROUTE, headers=_MAINTENANCE))


# A dev server with `--root-path /api` behind a proxy sends the prefix twice.
@pytest.mark.parametrize("prefix", ["", "/api", "/api/api"])
def test_setting_serves_private_routes_on_the_public_port(
    test_stack, public, heartbeat, prefix
):
    admin = public.post(prefix + _ADMIN_ROUTE, headers=_ADMIN, json={})
    maintenance = public.post(prefix + _MAINTENANCE_ROUTE, headers=_MAINTENANCE)

    assert admin.status_code == 422
    assert maintenance.status_code == 200


@pytest.mark.parametrize("prefix", ["", "/api"])
def test_setting_keeps_the_class_rules(test_stack, public, heartbeat, prefix):
    _assert_not_found(public.post(prefix + _ADMIN_ROUTE, headers=_MAINTENANCE, json={}))
    _assert_not_found(public.post(prefix + _MAINTENANCE_ROUTE, headers=_ADMIN))
    _assert_not_found(public.get(prefix + _ADMIN_ROUTE, headers=_MAINTENANCE))
    _assert_not_found(public.get(prefix + _MAINTENANCE_ROUTE, headers=_ADMIN))


@pytest.mark.parametrize("headers", [h for h in _BAD_CREDENTIALS if h is not _OLD])
def test_setting_keeps_not_found_without_a_valid_key(test_stack, public, headers):
    _assert_not_found(public.post(f"/api{_ADMIN_ROUTE}", headers=headers, json={}))


def test_setting_leaves_the_old_key_and_public_routes_alone(
    test_stack, public, heartbeat
):
    assert public.post(_MAINTENANCE_ROUTE, headers=_OLD).status_code == 200
    assert public.get("/health").json() == {"status": "ok"}


def test_setting_does_not_serve_other_paths_from_the_private_app(test_stack, public):
    # A public route with a private-port key in the header stays with the public app.
    assert public.get("/health", headers=_ADMIN).json() == {"status": "ok"}


# THE DISPATCH ------------------------------------------------------------------


class _Recorder:
    def __init__(self):
        self.scopes = []

    async def __call__(self, scope, receive, send):
        self.scopes.append(scope)


async def _dispatch(scope):
    public_app, private = _Recorder(), _Recorder()
    await ListenerDispatchMiddleware(public_app, private_app=private)(scope, None, None)
    return public_app.scopes, private.scopes


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "server",
    [None, ("127.0.0.1", 8000), ("127.0.0.1", 9999), ("/run/api.sock", None)],
)
async def test_everything_but_the_private_port_goes_to_the_public_app(server):
    scope = {"type": "http", "path": _ADMIN_ROUTE, "headers": []}
    if server is not None:
        scope["server"] = server

    to_public, to_private = await _dispatch(scope)

    assert len(to_public) == 1 and not to_private
    assert to_public[0]["state"]["listener_kind"] == "public"


@pytest.mark.asyncio
@pytest.mark.parametrize("scope_type", ["http", "websocket"])
async def test_the_private_port_goes_to_the_private_app(scope_type):
    scope = {
        "type": scope_type,
        "path": "/health",
        "headers": [],
        "server": ("192.0.2.1", _PRIVATE_PORT),
    }

    to_public, to_private = await _dispatch(scope)

    assert len(to_private) == 1 and not to_public
    assert to_private[0]["state"]["listener_kind"] == "private"


@pytest.mark.asyncio
async def test_the_lifespan_goes_to_the_public_app():
    to_public, to_private = await _dispatch({"type": "lifespan"})

    assert len(to_public) == 1 and not to_private


@pytest.mark.asyncio
async def test_a_test_stack_call_on_the_public_port_is_recorded_as_public(test_stack):
    scope = {
        "type": "http",
        "path": f"/api{_ADMIN_ROUTE}",
        "headers": [(b"authorization", f"Access {_ADMIN_KEY}".encode())],
        "server": ("192.0.2.1", 8000),
    }

    to_public, to_private = await _dispatch(scope)

    assert len(to_private) == 1 and not to_public
    assert to_private[0]["state"]["listener_kind"] == "public"


# THE ROUTE CLASSES -------------------------------------------------------------


def _cron_paths() -> set[str]:
    """The paths the scheduled jobs call, read from their scripts."""
    paths = set()
    for script in _API_DIR.glob("*/src/crons/*.sh"):
        paths.update(re.findall(r"/admin/[^\"?\s]+", script.read_text()))
    return paths


def _routes(target) -> list:
    """Every route of an app, with the prefix and the dependencies of its mount.
    FastAPI keeps an included router as one entry and resolves its routes on demand."""
    found, pending = [], list(target.routes)
    while pending:
        route = pending.pop()
        if hasattr(route, "effective_candidates"):
            pending.extend(route.effective_candidates())
        else:
            found.append(route)
    return found


def _class_of(route) -> list:
    return [
        depends.dependency
        for depends in getattr(route, "dependencies", [])
        if depends.dependency in (require_admin_key, require_maintenance_key)
    ]


def _signature(route) -> tuple:
    return route.path, tuple(sorted(route.methods))


def test_every_route_of_a_table_has_the_class_dependency_of_that_table():
    admin = _routes(private_app.admin_routes)
    maintenance = _routes(private_app.maintenance_routes)

    assert len(admin) > 20
    for route in admin:
        assert _class_of(route) == [require_admin_key], route.path
    for route in maintenance:
        assert _class_of(route) == [require_maintenance_key], route.path


def test_the_maintenance_routes_are_the_routes_of_the_scheduled_jobs():
    maintenance = {route.path for route in _routes(private_app.maintenance_routes)}

    assert len(_cron_paths()) == 8
    assert maintenance == _cron_paths()


def test_no_route_is_in_both_tables():
    admin = {_signature(route) for route in _routes(private_app.admin_routes)}
    maintenance = {
        _signature(route) for route in _routes(private_app.maintenance_routes)
    }

    assert not admin & maintenance


def test_the_private_app_serves_every_admin_path_of_the_public_app():
    public_admin = {
        _signature(route) for route in _routes(app) if route.path.startswith("/admin/")
    }
    private = {
        _signature(route)
        for table in (private_app.admin_routes, private_app.maintenance_routes)
        for route in _routes(table)
    }

    assert private == public_admin


class _DomainRouter:
    """A stand-in for a domain router object with one router per class."""

    def __init__(self, handler):
        self.admin_router = APIRouter()
        self.maintenance_router = APIRouter()
        self.admin_router.add_api_route("/a", handler, methods=["GET", "POST"])
        self.maintenance_router.add_api_route("/m", handler, methods=["GET", "POST"])


def _small_private_app(handler) -> PrivateApp:
    target = PrivateApp()
    domain_router = _DomainRouter(handler)
    target.mount_admin_routes(domain_router, "/admin")
    target.mount_maintenance_routes(domain_router, "/admin")
    return target


def test_mount_helpers_take_the_router_that_matches_the_class():
    async def handler():
        return {}

    target = _small_private_app(handler)

    assert {r.path: _class_of(r) for r in _routes(target.admin_routes)} == {
        "/admin/a": [require_admin_key]
    }
    assert {r.path: _class_of(r) for r in _routes(target.maintenance_routes)} == {
        "/admin/m": [require_maintenance_key]
    }


def test_class_dependency_refuses_even_when_a_route_sits_in_the_wrong_table(events):
    """The second layer: a route mounted into the wrong table still asks for the key
    of its own class."""

    async def handler():
        return {"reached": True}

    target = PrivateApp()
    misplaced = APIRouter()
    misplaced.add_api_route("/a", handler, methods=["POST"])
    target.maintenance_routes.include_router(
        misplaced, prefix="/admin", dependencies=[Depends(require_admin_key)]
    )
    client = TestClient(target)

    _assert_not_found(client.post("/admin/a", headers=_MAINTENANCE))
    assert events == [
        (
            "[auth] admin call refused",
            {
                "path": "/admin/a",
                "method": "POST",
                "reason": "private_port_key_class_mismatch",
            },
        )
    ]


# THE REQUEST STATE AND THE LOG -------------------------------------------------


@pytest.fixture
def echo():
    """A private app whose routes return the request state."""

    async def state(request: Request):
        return {
            "credential_kind": request.state.credential_kind,
            "listener_kind": request.state.listener_kind,
        }

    public_app = FastAPI()
    public_app.add_middleware(
        ListenerDispatchMiddleware, private_app=_small_private_app(state)
    )
    return TestClient(public_app, base_url=f"http://testserver:{_PRIVATE_PORT}")


def test_request_state_names_the_key_and_the_listener(echo):
    assert echo.get("/admin/a", headers=_ADMIN).json() == {
        "credential_kind": "admin",
        "listener_kind": "private",
    }
    assert echo.get("/admin/m", headers=_MAINTENANCE).json() == {
        "credential_kind": "maintenance",
        "listener_kind": "private",
    }


@pytest.fixture
def events(monkeypatch):
    recorded = []
    monkeypatch.setattr(
        private_port_module.log,
        "info",
        lambda event, **fields: recorded.append((event, fields)),
    )
    return recorded


def test_refusal_before_routing_is_logged_without_the_key(private, events):
    private.post("/admin/x%1B[31m", headers={"Authorization": "Access wrong-key"})

    assert events == [
        (
            "[auth] admin call refused",
            {
                "path": "/admin/x\\x1b[31m",
                "method": "POST",
                "reason": "private_port_key_invalid",
            },
        )
    ]


def test_refusal_for_the_wrong_class_is_logged_without_the_key(private, events):
    private.post(_ADMIN_ROUTE, headers=_MAINTENANCE, json={})

    assert events == [
        (
            "[auth] admin call refused",
            {
                "path": _ADMIN_ROUTE,
                "method": "POST",
                "reason": "private_port_route_unknown",
            },
        )
    ]
    assert _MAINTENANCE_KEY not in repr(events)


def test_a_served_call_logs_no_refusal(private, heartbeat, events):
    private.post(_MAINTENANCE_ROUTE, headers=_MAINTENANCE)

    assert events == []


# THE ACCESS LINE -------------------------------------------------------------


@pytest.fixture
def access_lines(monkeypatch):
    """The access lines written while the test runs. The line of the private app is
    on whatever `AGENTA_LOGGING_ACCESS_ENABLED` says."""
    recorded = []
    monkeypatch.setattr(env.agenta.logging, "access_enabled", False)
    monkeypatch.setattr(
        access_log_module.log,
        "info",
        lambda event, **fields: recorded.append(fields),
    )
    return recorded


def test_a_served_admin_call_writes_one_access_line(private, access_lines):
    private.post(_ADMIN_ROUTE, headers=_ADMIN, json={})

    [line] = access_lines
    assert line["listener_kind"] == "private"
    assert line["credential_kind"] == "admin"
    assert line["route"] == _ADMIN_ROUTE
    assert line["status"] == 422
    assert line["refusal_reason"] is None
    assert _ADMIN_KEY not in repr(line)


def test_a_served_maintenance_call_writes_one_access_line(
    private, heartbeat, access_lines
):
    private.post("/api" + _MAINTENANCE_ROUTE, headers=_MAINTENANCE)

    [line] = access_lines
    assert line["listener_kind"] == "private"
    assert line["credential_kind"] == "maintenance"
    assert line["route"] == _MAINTENANCE_ROUTE
    assert line["status"] == 200
    assert _MAINTENANCE_KEY not in repr(line)


@pytest.mark.parametrize("headers", _BAD_CREDENTIALS)
def test_a_refusal_before_routing_writes_one_access_line(
    private, access_lines, headers
):
    private.post(_ADMIN_ROUTE, headers=headers, json={})

    [line] = access_lines
    assert line["listener_kind"] == "private"
    assert line["credential_kind"] == "none"
    assert line["refusal_reason"] == "invalid_credential"
    assert line["route"] is None
    assert line["path"] == _ADMIN_ROUTE
    assert line["status"] == 404
    assert _ADMIN_KEY not in repr(line)


def test_a_key_on_a_route_of_the_other_class_writes_one_access_line(
    private, access_lines
):
    private.post(_ADMIN_ROUTE, headers=_MAINTENANCE, json={})

    [line] = access_lines
    assert line["credential_kind"] == "maintenance"
    assert line["route"] is None
    assert line["status"] == 404


def test_the_private_app_writes_a_line_for_a_health_path(private, access_lines):
    private.get("/health", headers=_ADMIN)

    [line] = access_lines
    assert line["path"] == "/health"
    assert line["status"] == 404


def test_a_test_stack_call_on_the_public_port_writes_one_public_line(
    test_stack, public, heartbeat, access_lines
):
    public.post(_MAINTENANCE_ROUTE, headers=_MAINTENANCE)

    [line] = access_lines
    assert line["listener_kind"] == "public"
    assert line["credential_kind"] == "maintenance"
    assert line["status"] == 200


def test_a_key_in_the_path_or_a_header_is_not_written_to_the_logs(
    private, events, access_lines
):
    private.get(
        f"/admin/{_ADMIN_KEY}/{_MAINTENANCE_KEY}",
        headers={"User-Agent": _ADMIN_KEY, "X-Forwarded-For": _MAINTENANCE_KEY},
    )

    [line] = access_lines
    assert line["path"] == "/admin/[key]/[key]"
    assert _ADMIN_KEY not in repr(events) + repr(access_lines)
    assert _MAINTENANCE_KEY not in repr(events) + repr(access_lines)
