"""Admin routes stay out of the API description and answer like an unknown route to any
caller without a valid admin key."""

import re
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from starlette.requests import Request
from starlette.routing import Match

import oss.src.middlewares.auth as auth_module
import oss.src.middlewares.private_port as private_port_module
from oss.src.utils.logging import colored_console_renderer
from entrypoints.routers import app

# These tests send requests through the real app.
pytestmark = pytest.mark.usefixtures("supertokens_initialized")

_ADMIN_KEY = "test-admin-key-for-unit-tests"

# Real admin routes, written the ways a client can spell them: with and without the
# `/api` prefix and the trailing slash, percent-encoded, and doubled prefix.
_ADMIN_SPELLINGS = [
    ("POST", "/api/admin/simple/accounts/"),
    ("POST", "/admin/simple/accounts/"),
    ("POST", "/api/admin/simple/accounts"),
    ("DELETE", "/api/admin/simple/accounts/"),
    ("POST", "/api/admin/accounts/"),
    ("POST", "/api/admin/simple/accounts/reset-password"),
    ("POST", "/api/%61dmin/simple/accounts/"),
    ("POST", "/%61pi/admin/simple/accounts/"),
    ("POST", "/api/api/admin/simple/accounts/"),
    ("GET", "/api/admin/triggers/"),
    ("POST", "/api/admin/no-such-admin-route"),
]

_BAD_CREDENTIALS = [
    {},
    {"Authorization": "Access wrong-key"},
    {"Authorization": f"Access {_ADMIN_KEY}x"},
    {"Authorization": f"access {_ADMIN_KEY}"},
    {"Authorization": f"ApiKey {_ADMIN_KEY}"},
    {"Authorization": f"Bearer {_ADMIN_KEY}"},
    {"Authorization": _ADMIN_KEY},
    {"Authorization": "Access "},
    {"Authorization": "Access"},
]


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(auth_module, "_SECRET_KEY", _ADMIN_KEY)
    return TestClient(app, raise_server_exceptions=False)


def _unknown_route_response(client):
    """The answer of the router itself for a path no route claims. A valid admin key
    passes authentication, so the 404 comes from routing, not from the middleware."""
    response = client.post(
        "/api/admin/no-such-admin-route",
        headers={"Authorization": f"Access {_ADMIN_KEY}"},
    )
    assert response.status_code == 404
    return response


def test_openapi_lists_no_admin_path():
    schema = app.openapi()

    admin_paths = [path for path in schema["paths"] if "/admin" in path.lower()]
    assert admin_paths == []
    assert "Admin" not in [tag["name"] for tag in schema.get("tags", [])]
    for path_item in schema["paths"].values():
        for operation in path_item.values():
            if isinstance(operation, dict):
                assert "Admin" not in operation.get("tags", [])


# Vendor webhooks and browser redirect targets. A vendor or a browser redirect calls
# them by path with the vendor's own proof (a signature or a signed state); no client
# calls them by name, so the API description leaves them out. The routes stay mounted.
_UNDOCUMENTED_OPERATIONS = [
    ("POST", "/billing/stripe/events/"),
    ("POST", "/triggers/composio/events/"),
    ("POST", "/channels/slack/events/"),
    ("POST", "/channels/telegram/events/{routing_token}/"),
    ("GET", "/channels/whatsapp/events/"),
    ("POST", "/channels/whatsapp/events/"),
    ("POST", "/channels/teams/events/"),
    ("POST", "/channels/linear/events/"),
    ("GET", "/channels/catalog/channels/slack/callback/"),
    ("GET", "/tools/connections/callback"),
    ("GET", "/auth/sso/callback/{organization_slug}/{provider_slug}"),
]

# Neighbours of the routes above that customers or the web app call. They stay in the
# description.
_DOCUMENTED_NEIGHBOURS = [
    ("POST", "/channels/agenta/events/"),
    ("POST", "/channels/bridge/events/"),
    ("GET", "/channels/catalog/channels/slack/install/"),
    ("POST", "/billing/stripe/checkouts/"),
    ("POST", "/auth/discover"),
]


@pytest.mark.parametrize("method,path", _UNDOCUMENTED_OPERATIONS)
def test_openapi_omits_vendor_webhooks_and_browser_callbacks(method, path):
    assert method.lower() not in app.openapi()["paths"].get(path, {})


@pytest.mark.parametrize("method,path", _UNDOCUMENTED_OPERATIONS)
def test_undocumented_operations_stay_mounted(method, path):
    scope = {"type": "http", "method": method, "path": path, "root_path": ""}

    assert any(route.matches(scope)[0] == Match.FULL for route in app.routes)


@pytest.mark.parametrize("method,path", _DOCUMENTED_NEIGHBOURS)
def test_openapi_keeps_the_customer_facing_neighbours(method, path):
    assert method.lower() in app.openapi()["paths"][path]


@pytest.mark.parametrize("method,path", _ADMIN_SPELLINGS)
@pytest.mark.parametrize("headers", _BAD_CREDENTIALS)
def test_admin_path_without_valid_key_answers_like_an_unknown_route(
    client, method, path, headers
):
    expected = _unknown_route_response(client)

    response = client.request(method, path, headers=headers)

    assert response.status_code == 404
    assert response.content == expected.content
    assert response.headers.get("content-type") == expected.headers.get("content-type")
    assert "www-authenticate" not in response.headers


@pytest.mark.parametrize(
    "path", ["/api/admin%2Fsimple%2Faccounts/", "/api/admin%5csimple/accounts/"]
)
@pytest.mark.parametrize("headers", _BAD_CREDENTIALS)
def test_auth_rejects_encoded_separators_after_prefix_strip(client, path, headers):
    response = client.post(path, headers=headers)

    assert response.status_code == 400


def test_admin_path_answers_not_found_when_no_admin_key_is_configured(monkeypatch):
    monkeypatch.setattr(auth_module, "_SECRET_KEY", None)
    client = TestClient(app, raise_server_exceptions=False)

    response = client.post(
        "/api/admin/simple/accounts/",
        headers={"Authorization": "Access anything"},
    )

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


def test_valid_admin_key_reaches_the_admin_route(client):
    # An empty body fails request validation inside the route, which proves the
    # request passed authentication and was routed to the real handler.
    response = client.post(
        "/api/admin/simple/accounts/",
        headers={"Authorization": f"Access {_ADMIN_KEY}"},
        json={},
    )

    assert response.status_code == 422


def test_non_admin_routes_keep_their_401(client):
    response = client.get("/api/projects")

    assert response.status_code == 401


_API_DIR = Path(__file__).resolve().parents[5]


def _cron_admin_paths() -> list[str]:
    """The admin paths the scheduled jobs call, read from their scripts."""
    paths = set()
    for script in _API_DIR.glob("*/src/crons/*.sh"):
        paths.update(re.findall(r"/admin/[^\"?\s]+", script.read_text()))
    return sorted(paths)


def test_cron_admin_paths_are_found():
    assert _cron_admin_paths()


@pytest.mark.asyncio
@pytest.mark.parametrize("path", _cron_admin_paths())
async def test_cron_admin_paths_route_and_pass_with_a_valid_key(monkeypatch, path):
    monkeypatch.setattr(auth_module, "_SECRET_KEY", _ADMIN_KEY)
    scope = {
        "type": "http",
        "method": "POST",
        "path": path,
        "root_path": "",
        "headers": [(b"authorization", f"Access {_ADMIN_KEY}".encode())],
        "query_string": b"",
    }

    assert any(route.matches(scope)[0] == Match.FULL for route in app.routes)

    request = Request(scope)
    await auth_module._check_authentication_token(request)
    assert request.state.admin is True


_ADMIN_ACCOUNTS_PATHS = [
    "/admin/accounts/",
    "/admin/simple/accounts/",
    "/admin/simple/accounts/reset-password",
    "/admin/simple/accounts/transfer-ownership",
]


@pytest.mark.parametrize("path", _ADMIN_ACCOUNTS_PATHS + _cron_admin_paths())
def test_admin_routes_refuse_on_their_own_without_the_middleware(monkeypatch, path):
    """Each admin mount (the accounts mount and every mount a scheduled job calls)
    refuses through its real `require_admin`, even when the middleware lets the
    request through without admin state."""

    async def _pass(request):
        return None

    monkeypatch.setattr(auth_module, "_check_authentication_token", _pass)
    monkeypatch.setattr(auth_module, "_check_organization_policy", _pass)
    events = []
    monkeypatch.setattr(
        private_port_module.log,
        "info",
        lambda event, **fields: events.append((event, fields)),
    )
    client = TestClient(app, raise_server_exceptions=False)

    response = client.post(f"/api{path}", json={})

    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    assert (
        "[auth] admin call refused",
        {"path": path, "method": "POST", "reason": "admin_state_missing"},
    ) in events


def _bare_request(admin=None) -> Request:
    request = Request({"type": "http", "method": "POST", "path": "/", "headers": []})
    if admin is not None:
        request.state.admin = admin
    return request


@pytest.mark.asyncio
@pytest.mark.parametrize("admin", [None, False, "true", 1])
async def test_require_admin_refuses_without_admin_state(admin):
    with pytest.raises(HTTPException) as refused:
        await auth_module.require_admin(_bare_request(admin))

    assert refused.value.status_code == 404
    assert refused.value.detail == "Not Found"


@pytest.mark.asyncio
async def test_require_admin_passes_with_admin_state():
    await auth_module.require_admin(_bare_request(True))


def test_admin_refusal_is_logged_with_path_and_reason(client, monkeypatch):
    events = []
    monkeypatch.setattr(
        private_port_module.log,
        "info",
        lambda event, **fields: events.append((event, fields)),
    )
    warnings = []
    monkeypatch.setattr(
        auth_module.log, "warn", lambda *args, **kw: warnings.append(args)
    )

    client.post(
        "/api/admin/simple/accounts/", headers={"Authorization": "Access wrong-key"}
    )

    assert (
        "[auth] admin call refused",
        {
            "path": "/admin/simple/accounts/",
            "method": "POST",
            "reason": "admin_credential_invalid",
        },
    ) in events
    assert warnings == []


def test_admin_refusal_log_escapes_the_caller_path(monkeypatch):
    events = []
    monkeypatch.setattr(
        private_port_module.log,
        "info",
        lambda event, **fields: events.append((event, fields)),
    )
    path = "/admin/x\nnext\x1b[31m" + "\u00e9" * 500
    request = Request({"type": "http", "method": "POST", "path": path, "headers": []})

    refusal = auth_module._refuse_admin(request, "admin_credential_invalid")

    assert refusal.status_code == 404
    ((event, fields),) = events
    rendered = colored_console_renderer()(
        None, None, {"event": event, "Timestamp": "", "level": "INFO", **fields}
    )
    assert "next\\x1b[31m" in fields["path"]
    assert "\n" not in fields["path"]
    assert "\x1b" not in fields["path"]
    # 256 characters are read; one character is at most a ten-character escape.
    assert len(fields["path"]) <= 2560
    assert "\n" not in rendered
    assert "next\x1b" not in rendered


def test_admin_refusal_log_path_cannot_add_a_field(monkeypatch):
    events = []
    monkeypatch.setattr(
        private_port_module.log,
        "info",
        lambda event, **fields: events.append((event, fields)),
    )
    path = '/admin/x reason=ok method="GET"'
    request = Request({"type": "http", "method": "POST", "path": path, "headers": []})

    auth_module._refuse_admin(request, "admin_credential_invalid")

    ((event, fields),) = events
    assert "=" not in fields["path"]
    assert fields["path"].startswith('"') and fields["path"].endswith('"')
    assert '"' not in fields["path"][1:-1]
    rendered = colored_console_renderer()(
        None, None, {"event": event, "Timestamp": "", "level": "INFO", **fields}
    )
    assert rendered.count("reason=") == 1
    assert rendered.count("method=") == 1


def test_admin_refusal_log_keeps_the_quotes_of_a_long_path(monkeypatch):
    events = []
    monkeypatch.setattr(
        private_port_module.log,
        "info",
        lambda event, **fields: events.append((event, fields)),
    )
    path = "/admin/x y" + "\u00e9" * 600
    request = Request({"type": "http", "method": "POST", "path": path, "headers": []})

    auth_module._refuse_admin(request, "admin_credential_invalid")

    ((_, fields),) = events
    assert fields["path"].startswith('"') and fields["path"].endswith('"')
    assert '"' not in fields["path"][1:-1]
