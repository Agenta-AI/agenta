"""The access line: one per request, written after auth, with ids and never secrets."""

import re
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse

from oss.src.core.access.dtos import (
    PrincipalKind,
    PrincipalRef,
    RefusalReason,
    RequestCredentialKind,
)
from oss.src.middlewares import access_log
from oss.src.middlewares.access_log import (
    AccessLogMiddleware,
    client_text,
    credential_fields,
)
from oss.src.middlewares.prefix import ApiPrefixStripMiddleware
from oss.src.utils.env import env
from oss.src.utils.logging import colored_console_renderer

USER_ID = str(uuid4())
ORGANIZATION_ID = str(uuid4())
PROJECT_ID = str(uuid4())
API_KEY_ID = str(uuid4())
SESSION_TOKEN = "session-token-value"  # gitleaks:allow
API_KEY_TOKEN = "apikey-token-value"  # gitleaks:allow
EMAIL = "member@test.agenta.ai"
REFUSED_TOKEN = "refused-membership-token"  # gitleaks:allow
NO_ORGANIZATION_TOKEN = "no-organization-token"  # gitleaks:allow


def _fake_auth(state: dict):
    """Stands in for the auth middleware: it writes the request state, as the real one
    does, or refuses with 401."""

    async def middleware(request: Request, call_next):
        header = request.headers.get("authorization") or ""
        if header == f"Bearer {SESSION_TOKEN}":
            request.state.user_id = USER_ID
            request.state.user_email = EMAIL
            request.state.organization_id = ORGANIZATION_ID
            request.state.project_id = PROJECT_ID
            request.state.session_handle = "session-handle-1"
            request.state.principal = PrincipalRef(kind=PrincipalKind.HUMAN, id=USER_ID)
            request.state.credential_kind = RequestCredentialKind.BEARER_SESSION
            request.state.access_granted = True
        elif header == f"ApiKey {API_KEY_TOKEN}":
            request.state.user_id = USER_ID
            request.state.organization_id = ORGANIZATION_ID
            request.state.project_id = PROJECT_ID
            request.state.api_key_id = API_KEY_ID
            request.state.principal = PrincipalRef(
                kind=state.get("principal_kind", PrincipalKind.HUMAN), id=USER_ID
            )
            request.state.credential_kind = RequestCredentialKind.API_KEY
            request.state.access_granted = True
        elif header == f"Bearer {REFUSED_TOKEN}":
            # The session is verified, then the membership check refuses the request.
            request.state.session_handle = "session-handle-2"
            request.state.verified_user_id = USER_ID
            request.state.refusal_reason = RefusalReason.NO_MEMBERSHIP
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
        elif header == f"Bearer {NO_ORGANIZATION_TOKEN}":
            # A user with no organization on a route that allows it: no kind is set.
            request.state.session_handle = "session-handle-3"
            request.state.verified_user_id = USER_ID
            request.state.user_id = USER_ID
            request.state.organization_id = None
            request.state.project_id = None
            request.state.access_granted = True
        else:
            return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
        return await call_next(request)

    return middleware


def _app(state: dict):
    app = FastAPI()

    @app.get("/projects/{project_id}")
    async def read_project(project_id: str):
        return {"id": project_id}

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    @app.get("/boom")
    async def boom():
        raise RuntimeError("boom")

    app.middleware("http")(_fake_auth(state))
    # The same order as the composition root: the access log inside the prefix strip.
    app.add_middleware(AccessLogMiddleware)
    app.add_middleware(ApiPrefixStripMiddleware, routes=lambda: app.routes)
    return app


@pytest.fixture(autouse=True)
def _proxy_hops(monkeypatch):
    monkeypatch.setattr(env.agenta.access, "trusted_proxy_hops", 1)
    monkeypatch.setattr(env.agenta.access, "trust_cloudflare_ip", False)


@pytest.fixture
def lines(monkeypatch):
    recorded = []

    def _info(event, **fields):
        recorded.append({"event": event, **fields})

    monkeypatch.setattr(
        access_log, "log", SimpleNamespace(info=_info, warning=lambda *a, **k: None)
    )
    return recorded


async def _get(app, path, headers=None):
    transport = httpx.ASGITransport(
        app=app, raise_app_exceptions=False, client=("10.0.0.9", 1234)
    )
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        return await c.get(path, headers=headers or {})


@pytest.mark.asyncio
async def test_session_request_names_the_user_and_the_session(lines):
    response = await _get(
        _app({}),
        f"/api/projects/{PROJECT_ID}?project_id={PROJECT_ID}&token=secret",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "User-Agent": "curl/8.0",
            "X-Forwarded-For": "1.1.1.1, 203.0.113.7",
        },
    )

    assert response.status_code == 200
    [line] = lines
    assert line["event"] == "[access]"
    assert line["method"] == "GET"
    assert line["route"] == "/projects/{project_id}"
    assert line["status"] == 200
    assert line["user_id"] == USER_ID
    assert line["organization_id"] == ORGANIZATION_ID
    assert line["project_id"] == PROJECT_ID
    assert line["credential_kind"] == "session"
    assert line["credential_id"] == "session-handle-1"
    assert line["principal_kind"] == "human"
    assert line["auth_scheme"] == "bearer"
    assert line["client_ip"] == "203.0.113.7"
    assert line["peer_ip"] == "10.0.0.9"
    assert line["path"] is None
    assert line["user_agent"] == "curl/8.0"
    assert line["duration_ms"] >= 0
    assert line["started_at"].endswith("+00:00")

    rendered = repr(line)
    assert SESSION_TOKEN not in rendered
    assert EMAIL not in rendered
    assert "token=secret" not in rendered


@pytest.mark.asyncio
async def test_api_key_request_names_the_key_id_never_the_key(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={"Authorization": f"ApiKey {API_KEY_TOKEN}"},
    )

    [line] = lines
    assert line["credential_kind"] == "api_key"
    assert line["credential_id"] == API_KEY_ID
    assert line["auth_scheme"] == "apikey"
    assert API_KEY_TOKEN not in repr(line)


@pytest.mark.asyncio
async def test_service_account_key_is_a_service_key(lines):
    await _get(
        _app({"principal_kind": PrincipalKind.SERVICE_ACCOUNT}),
        f"/projects/{PROJECT_ID}",
        headers={"Authorization": f"ApiKey {API_KEY_TOKEN}"},
    )

    [line] = lines
    assert line["credential_kind"] == "service_key"
    assert line["credential_id"] == API_KEY_ID


@pytest.mark.asyncio
async def test_refused_request_is_logged_with_the_presented_scheme(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={"Authorization": "Bearer invalid-token"},
    )

    [line] = lines
    assert line["status"] == 401
    assert line["credential_kind"] == "none"
    assert line["user_id"] is None
    assert line["auth_scheme"] == "bearer"
    assert line["client_ip"] == "10.0.0.9"
    assert "invalid-token" not in repr(line)


def test_embed_visitor_id_from_the_state_is_the_credential():
    # The embed routes write the id once they accept the key; see the embed tests.
    assert credential_fields({"embed_visitor_id": "0123abcd"}) == (
        "embed_visitor",
        "0123abcd",
    )
    assert credential_fields({}) == ("none", None)


@pytest.mark.asyncio
async def test_membership_refusal_keeps_the_verified_session(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}?project_id={PROJECT_ID}",
        headers={"Authorization": f"Bearer {REFUSED_TOKEN}"},
    )

    [line] = lines
    assert line["status"] == 401
    assert line["refusal_reason"] == "no_membership"
    assert line["credential_kind"] == "session"
    assert line["credential_id"] == "session-handle-2"
    assert line["user_id"] == USER_ID
    # The requested project is not an authorized one.
    assert line["project_id"] is None
    assert line["organization_id"] is None


@pytest.mark.asyncio
async def test_user_without_an_organization_is_logged_as_a_session(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={"Authorization": f"Bearer {NO_ORGANIZATION_TOKEN}"},
    )

    [line] = lines
    assert line["status"] == 200
    assert line["credential_kind"] == "session"
    assert line["credential_id"] == "session-handle-3"
    assert line["user_id"] == USER_ID
    assert line["organization_id"] is None


@pytest.mark.asyncio
async def test_health_probe_is_not_logged(lines):
    await _get(_app({}), "/health")

    assert lines == []


@pytest.mark.asyncio
async def test_unhandled_error_is_logged_as_500(lines):
    await _get(_app({}), "/boom", headers={"Authorization": f"Bearer {SESSION_TOKEN}"})

    [line] = lines
    assert line["status"] == 500
    assert line["route"] == "/boom"
    assert line["user_id"] == USER_ID


@pytest.mark.asyncio
async def test_google_load_balancer_takes_the_second_value_from_the_end(
    lines, monkeypatch
):
    monkeypatch.setattr(env.agenta.access, "trusted_proxy_hops", 2)
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "X-Forwarded-For": "6.6.6.6, 198.51.100.4, 34.120.0.1",
        },
    )

    [line] = lines
    assert line["client_ip"] == "198.51.100.4"
    assert line["forwarded_for"] == '"6.6.6.6, 198.51.100.4, 34.120.0.1"'


@pytest.mark.asyncio
async def test_client_ip_is_the_peer_without_a_forwarding_header(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={"Authorization": f"Bearer {SESSION_TOKEN}"},
    )

    [line] = lines
    assert line["client_ip"] == "10.0.0.9"
    assert line["forwarded_for"] is None


@pytest.mark.asyncio
async def test_forwarding_header_lines_are_joined_in_order(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers=[
            ("Authorization", f"Bearer {SESSION_TOKEN}"),
            ("X-Forwarded-For", "203.0.113.50"),
            ("X-Forwarded-For", "198.51.100.4"),
        ],
    )

    [line] = lines
    # The proxy appended the last line; the first line is what the client sent.
    assert line["client_ip"] == "198.51.100.4"
    assert line["forwarded_for"] == '"203.0.113.50, 198.51.100.4"'


@pytest.mark.asyncio
async def test_scoped_ipv6_address_is_invalid_and_cannot_add_a_field(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "X-Forwarded-For": (
                "fe80::1%eth0\x85user_id=00000000-0000-0000-0000-000000000000"
            ).encode("latin-1"),
        },
    )

    [line] = lines
    assert line["client_ip"] == "invalid"
    text = _text_line(line)
    assert re.findall(r"(?:^| )user_id=", text) == [" user_id="]
    assert "\x85" not in text


def _text_line(line: dict) -> str:
    """The line as the default text log format writes it, without the colors."""

    rendered = colored_console_renderer()(None, None, dict(line))
    return re.sub(r"\x1b\[[0-9;]*m", "", rendered)


@pytest.mark.asyncio
async def test_header_values_cannot_add_a_field_or_a_line(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "User-Agent": (
                "curl/8 user_id=00000000-0000-0000-0000-000000000000\x85x"
            ).encode("latin-1"),
            "X-Forwarded-For": "a=b user_id=1, 203.0.113.7",
        },
    )

    [line] = lines
    text = _text_line(line)
    assert re.findall(r"(?:^| )user_id=", text) == [" user_id="]
    assert f" user_id={USER_ID} " in text
    assert "\x85" not in text and "\n" not in text and "\r" not in text
    assert line["user_agent"] == (
        '"curl/8 user_id\\x3d00000000-0000-0000-0000-000000000000\\x85x"'
    )


@pytest.mark.asyncio
async def test_client_ip_that_is_not_an_address_is_logged_as_invalid(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "X-Forwarded-For": "unknown",
        },
    )

    [line] = lines
    assert line["client_ip"] == "invalid"
    assert line["peer_ip"] == "10.0.0.9"


@pytest.mark.asyncio
async def test_direct_caller_cannot_hide_the_peer_address(lines):
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "X-Forwarded-For": "198.51.100.200",
        },
    )

    [line] = lines
    assert line["client_ip"] == "198.51.100.200"
    assert line["peer_ip"] == "10.0.0.9"


@pytest.mark.asyncio
async def test_request_without_a_route_logs_the_path_without_the_query(lines):
    await _get(
        _app({}),
        "/auth/session/refresh?token=secret",
        headers={"Authorization": f"Bearer {SESSION_TOKEN}"},
    )

    [line] = lines
    assert line["route"] is None
    assert line["path"] == "/auth/session/refresh"
    assert "token=secret" not in repr(line)


@pytest.mark.asyncio
async def test_long_path_is_cut(lines):
    await _get(
        _app({}),
        "/unknown/" + "a" * 1000,
        headers={"Authorization": f"Bearer {SESSION_TOKEN}"},
    )

    [line] = lines
    assert line["path"] == ("/unknown/" + "a" * 1000)[:256]


def test_client_text_escapes_what_could_start_a_field_or_a_line():
    assert client_text(None, 10) is None
    assert client_text("abc", 2) == "ab"
    assert client_text("a=b", 10) == "a\\x3db"
    assert client_text('a"b\\c', 10) == "a\\x22b\\x5cc"
    assert client_text("a\nb\u2028", 10) == "a\\x0ab\\u2028"
    # One fixed width per escape form, so an escape cannot be read as a shorter one.
    assert client_text("\U0001f6000", 10) == "\\U0001f6000"
    assert client_text("a b", 10) == '"a b"'


@pytest.mark.asyncio
async def test_email_addresses_are_removed_from_client_text(lines):
    await _get(
        _app({}),
        "/auth/user/someone.else@example.com/reset?email=x",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "User-Agent": "bot/1 (contact: ops@example.org)",
            "X-Forwarded-For": "a@b.example, 203.0.113.7",
        },
    )

    [line] = lines
    rendered = repr(line)
    assert "@" not in rendered
    assert line["path"] == "[email]"
    assert line["user_agent"] == '"bot/1 (contact: [email]"'
    assert line["forwarded_for"] == '"[email] 203.0.113.7"'


@pytest.mark.asyncio
async def test_address_fields_are_escaped_even_when_the_parser_keeps_text(
    lines, monkeypatch
):
    # A parser that keeps free text in an address, as ipaddress does for a scope id.
    monkeypatch.setattr(access_log, "normalize_ip", lambda value: value)
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "X-Forwarded-For": "fe80::1%eth0 user_id=00000000",
        },
    )

    [line] = lines
    text = _text_line(line)
    assert re.findall(r"(?:^| )user_id=", text) == [" user_id="]


@pytest.mark.parametrize(
    "value",
    [
        "user@example.com",
        '"first last"@example.com',
        "user@[192.0.2.1]",
        "user@exämple.de",
        "user.name+tag@sub.example.co.uk)",
        "contact u@",
        "user%40example.com",
        "user\uff20example.com",
        '"first last"%40example.com',
    ],
)
def test_every_form_of_e_mail_address_is_removed(value):
    text = client_text(f"before {value} after", 256)

    assert "@" not in text
    assert "[email]" in text
    # Nothing of the local part is left.
    assert "user" not in text and "first" not in text and "last" not in text


def test_an_address_cut_at_the_limit_is_removed():
    text = client_text("x " + "a" * 40 + "@example.com", 20)

    assert "@" not in text
    assert "a" * 5 not in text


@pytest.mark.asyncio
async def test_without_trusted_hops_the_client_ip_is_the_peer(lines, monkeypatch):
    monkeypatch.setattr(env.agenta.access, "trusted_proxy_hops", None)
    await _get(
        _app({}),
        f"/projects/{PROJECT_ID}",
        headers={
            "Authorization": f"Bearer {SESSION_TOKEN}",
            "X-Forwarded-For": "198.51.100.200",
        },
    )

    [line] = lines
    assert line["client_ip"] == "10.0.0.9"
    assert line["forwarded_for"] == "198.51.100.200"


@pytest.mark.asyncio
async def test_a_reason_outside_the_list_is_not_logged(lines):
    app = FastAPI()

    @app.get("/x")
    async def x(request: Request):
        request.state.refusal_reason = "Traceback: secret detail"
        return {}

    app.add_middleware(AccessLogMiddleware)
    await _get(app, "/x")

    [line] = lines
    assert line["refusal_reason"] is None


@pytest.mark.parametrize("source", ["envelope", "gateway_run_id"])
def test_a_run_id_cannot_add_a_field_or_a_line_and_is_bounded(source):
    run_id = 'turn-1\n" user_id=00000000-0000-0000-0000-000000000000 x' + "y" * 500
    state = {"credential_kind": RequestCredentialKind.RUN_CREDENTIAL}
    if source == "envelope":
        state["run_envelope"] = SimpleNamespace(context=SimpleNamespace(run_id=run_id))
    else:
        state["gateway_run_id"] = run_id

    kind, credential_id = credential_fields(state)

    assert kind == "run_credential"
    # Cut to 128 characters before escaping: at most 10 characters per escape, plus
    # the quotes.
    assert credential_id.count("y") < 128
    assert len(credential_id) <= 10 * 128 + 2
    assert "\n" not in credential_id
    text = _text_line({"event": "access", "credential_id": credential_id})
    assert "\n" not in text.strip()
    assert re.findall(r"(?:^| )user_id=", text) == []
    assert credential_id.startswith('"turn-1\\x0a\\x22 user_id\\x3d')


@pytest.mark.parametrize(
    "char", ["\r", "\n", "\x85", "\u2028", "\u2029", "\x1b", '"', "="]
)
def test_a_run_id_with_a_line_or_field_character_stays_one_field(char):
    state = {
        "credential_kind": RequestCredentialKind.RUN_CREDENTIAL,
        "gateway_run_id": f"turn-1{char} user_id=x",
    }

    _, credential_id = credential_fields(state)
    text = _text_line({"event": "access", "credential_id": credential_id})

    # The value has a space, so it is quoted; inside the quotes the character is escaped.
    assert credential_id.startswith('"turn-1\\') and credential_id.endswith('"')
    assert char not in credential_id[1:-1]
    assert len(text.strip().splitlines()) == 1
    assert re.findall(r"(?:^| )user_id=", text) == []


@pytest.mark.asyncio
async def test_route_of_an_included_router_keeps_the_router_prefix(lines):
    router = APIRouter()

    @router.get("/items/{item_id}")
    async def item(item_id: str):
        return {}

    app = FastAPI()
    app.include_router(router, prefix="/admin/things")
    app.add_middleware(AccessLogMiddleware)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        await c.get("/admin/things/items/1")

    [line] = lines
    assert line["route"] == "/admin/things/items/{item_id}"
    assert line["path"] is None
