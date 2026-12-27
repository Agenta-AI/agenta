"""The public app has no admin route: the API description lists none, and every admin path
answers like an unknown route, whatever credential the request carries."""

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request
from starlette.routing import Match

import oss.src.middlewares.auth as auth_module
import oss.src.middlewares.private_port as private_port_module
from oss.src.utils.env import env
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

_CREDENTIALS = [
    {},
    {"Authorization": f"Access {_ADMIN_KEY}"},
    {"Authorization": f"access {_ADMIN_KEY}"},
    {"Authorization": f"ApiKey {_ADMIN_KEY}"},
    {"Authorization": f"Bearer {_ADMIN_KEY}"},
    {"Authorization": _ADMIN_KEY},
    {"Authorization": "Access "},
    {"Authorization": "Access"},
]


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(env.agenta, "admin_key", _ADMIN_KEY)
    return TestClient(app, raise_server_exceptions=False)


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
@pytest.mark.parametrize("headers", _CREDENTIALS)
def test_admin_path_answers_like_an_unknown_route(client, method, path, headers):
    response = client.request(method, path, headers=headers)

    assert response.status_code == 404
    assert response.content == b'{"detail":"Not Found"}'
    assert response.headers["content-type"] == "application/json"
    assert "www-authenticate" not in response.headers


@pytest.mark.parametrize(
    "path", ["/api/admin%2Fsimple%2Faccounts/", "/api/admin%5csimple/accounts/"]
)
@pytest.mark.parametrize("headers", _CREDENTIALS)
def test_auth_rejects_encoded_separators_after_prefix_strip(client, path, headers):
    response = client.post(path, headers=headers)

    assert response.status_code == 400


def test_non_admin_routes_keep_their_401(client):
    response = client.get("/api/projects")

    assert response.status_code == 401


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

    async def _no_credential_is_read(**_):
        raise AssertionError("read a credential")

    monkeypatch.setattr(auth_module, "verify_apikey_token", _no_credential_is_read)

    client.post(
        "/api/admin/simple/accounts/", headers={"Authorization": "Access wrong-key"}
    )

    assert (
        "[auth] admin call refused",
        {
            "path": "/admin/simple/accounts/",
            "method": "POST",
            "reason": "admin_path_on_public_port",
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

    refusal = auth_module._refuse_admin(request, "admin_path_on_public_port")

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

    auth_module._refuse_admin(request, "admin_path_on_public_port")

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

    auth_module._refuse_admin(request, "admin_path_on_public_port")

    ((_, fields),) = events
    assert fields["path"].startswith('"') and fields["path"].endswith('"')
    assert '"' not in fields["path"][1:-1]
