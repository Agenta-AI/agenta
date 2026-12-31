"""The credential check of the routing auth middleware answers bad caller input with a
4xx and a fixed text. Its answers never carry the API address or an exception text."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Dict, Optional

import httpx
import pytest

from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.utils.cache import TTLLRUCache

_HOST = "http://internal-api.test:8000"
_INVALID_CREDENTIALS = (
    "Invalid credentials. Please check your credentials or login again."
)
_INVALID_REQUEST = "This request is not valid."
_CHECK_FAILED = "Could not verify credentials. Please try again later."


class _FakeRequest:
    method = "GET"
    url = SimpleNamespace(path="/agent/v0/invoke")

    def __init__(
        self,
        authorization: Optional[str] = "ApiKey caller-key",
        access_token: Optional[str] = None,
    ) -> None:
        self.headers = {"authorization": authorization} if authorization else {}
        self.cookies = {"sAccessToken": access_token} if access_token else {}
        self.state = SimpleNamespace(otel={"baggage": {}})
        self.query_params: Dict[str, str] = {}


class _FakeResponse:
    def __init__(self, status_code: int, body: Any) -> None:
        self.status_code = status_code
        self._body = body
        self.headers: Dict[str, str] = {}

    def json(self) -> Any:
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


class _FakeAsyncClient:
    calls = 0
    cookies: Any = None
    outcome: Any = None

    async def __aenter__(self) -> "_FakeAsyncClient":
        return self

    async def __aexit__(self, *args: Any) -> None:
        return None

    async def get(self, *args: Any, **kwargs: Any) -> _FakeResponse:
        type(self).calls += 1
        type(self).cookies = kwargs.get("cookies")
        if isinstance(type(self).outcome, Exception):
            raise type(self).outcome
        return type(self).outcome


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    _FakeAsyncClient.calls = 0
    _FakeAsyncClient.outcome = _FakeResponse(
        200, {"effect": "allow", "credentials": "Secret run"}
    )
    monkeypatch.setattr(auth_module.httpx, "AsyncClient", _FakeAsyncClient)
    return _FakeAsyncClient


async def _denial(request: _FakeRequest) -> auth_module.DenyException:
    with pytest.raises(auth_module.DenyException) as denied:
        await auth_module.get_credentials(request, _HOST)  # type: ignore[arg-type]
    assert _HOST not in str(denied.value.content)
    return denied.value


@pytest.mark.parametrize("access_token", [" stale", "a\nb", "\u00e9"])
async def test_a_cookie_that_cannot_be_sent_does_not_block_an_api_key(
    api, access_token
):
    request = _FakeRequest(access_token=access_token)

    credentials = await auth_module.get_credentials(request, _HOST)  # type: ignore[arg-type]
    assert credentials == "Secret run"
    assert api.cookies is None

    allowed = await auth_module.check_permission(request, _HOST, action="run_service")  # type: ignore[arg-type]
    assert allowed is True
    assert api.cookies is None


async def test_a_failed_permission_check_logs_no_exception_text(api, monkeypatch):
    api.outcome = httpx.LocalProtocolError("Illegal header value b'the-key '")
    events = []
    monkeypatch.setattr(
        auth_module.log, "warning", lambda *args, **kwargs: events.append(kwargs)
    )

    with pytest.raises(auth_module.PermissionCheckUnavailable) as failed:
        await auth_module.check_permission(
            _FakeRequest(),  # type: ignore[arg-type]
            _HOST,
            action="run_service",
        )

    assert str(failed.value) == ""
    assert failed.value.__cause__ is None
    assert events == [{"action": "run_service", "error_type": "LocalProtocolError"}]


async def test_an_unexpected_error_keeps_its_traceback_in_the_log(api, monkeypatch):
    shown = []
    monkeypatch.setattr(auth_module, "_SERVES_REQUESTS", False)
    monkeypatch.setattr(auth_module, "display_exception", shown.append)
    middleware = auth_module.AuthMiddleware(app=None)
    middleware.host = _HOST

    async def failing_handler(request):
        raise RuntimeError("handler detail")

    response = await middleware.dispatch(_FakeRequest(), failing_handler)

    assert response.status_code == 500
    assert b"handler detail" not in response.body
    assert shown == ["Auth Middleware Exception"]


async def test_an_ordinary_credential_is_exchanged(api):
    credentials = await auth_module.get_credentials(_FakeRequest(), _HOST)  # type: ignore[arg-type]

    assert credentials == "Secret run"
    assert api.calls == 1


@pytest.mark.parametrize(
    "request_",
    [
        _FakeRequest(authorization="ApiKey éÿ"),
        _FakeRequest(authorization="ApiKey ☃"),
        _FakeRequest(authorization="ApiKey a\nb"),
        _FakeRequest(authorization="ApiKey a\x00b"),
        _FakeRequest(authorization="ApiKey a\x7fb"),
        _FakeRequest(authorization=None, access_token="a\nb"),
        _FakeRequest(authorization=None, access_token="é☃"),
        # A quoted cookie keeps its inner spaces.
        _FakeRequest(authorization=None, access_token="abc "),
        _FakeRequest(authorization=None, access_token=" abc"),
    ],
)
async def test_a_credential_that_cannot_be_one_is_refused_without_a_call(
    api, monkeypatch, request_
):
    events = []
    monkeypatch.setattr(
        auth_module.log, "info", lambda *args, **kwargs: events.append(kwargs)
    )

    denied = await _denial(request_)

    assert events == [{"reason": "credential_not_sendable"}]

    assert denied.status_code == 401
    assert denied.content == _INVALID_CREDENTIALS
    assert api.calls == 0


@pytest.mark.parametrize(
    "outcome",
    [
        httpx.InvalidURL("URL component 'query' too long"),
        _FakeResponse(400, {"detail": "bad"}),
        _FakeResponse(422, {"detail": [{"loc": ["query", "project_id"]}]}),
    ],
)
async def test_values_the_api_cannot_take_return_400(api, outcome):
    api.outcome = outcome

    denied = await _denial(_FakeRequest())

    assert denied.status_code == 400
    assert denied.content == _INVALID_REQUEST


@pytest.mark.parametrize(
    "outcome, status_code",
    [
        (httpx.ReadTimeout("timed out"), 504),
        (httpx.ConnectError("refused by internal-api.test"), 503),
        (httpx.ReadError("reset"), 503),
        (httpx.RemoteProtocolError("peer closed"), 502),
        # The caller's credential was checked before; what is left is our own header.
        (httpx.LocalProtocolError("Illegal header value"), 502),
        (_FakeResponse(404, {"detail": "Not Found"}), 500),
        (_FakeResponse(500, "Internal Server Error"), 500),
        (_FakeResponse(200, ValueError("not json: <html>secret</html>")), 500),
        (_FakeResponse(200, ["allow"]), 500),
        (RuntimeError("boom at http://internal-api.test:8000 with a secret"), 500),
    ],
)
async def test_a_failed_check_keeps_its_status_and_gets_a_fixed_text(
    api, outcome, status_code
):
    api.outcome = outcome

    denied = await _denial(_FakeRequest())

    assert denied.status_code == status_code
    assert denied.content == _CHECK_FAILED


async def test_refusals_of_the_api_keep_their_answers(api):
    api.outcome = _FakeResponse(401, {"detail": "Unauthorized"})
    denied = await _denial(_FakeRequest())
    assert (denied.status_code, denied.content) == (401, _INVALID_CREDENTIALS)

    api.outcome = _FakeResponse(200, {"effect": "deny"})
    denied = await _denial(_FakeRequest())
    assert denied.status_code == 403


@pytest.mark.parametrize(
    "status_code, level", [(422, "warning"), (404, "error"), (503, "error")]
)
async def test_the_log_keeps_the_status_the_api_answered(
    api, monkeypatch, status_code, level
):
    events = []
    for name in ("warning", "error"):
        monkeypatch.setattr(
            auth_module.log,
            name,
            lambda *args, _name=name, **kwargs: events.append((_name, kwargs)),
        )
    api.outcome = _FakeResponse(status_code, {"detail": "x"})

    await _denial(_FakeRequest())

    # The missing-runtime-key notice may come first; it has no fields.
    assert [event for event in events if event[1]] == [
        (level, {"status_code": status_code})
    ]


@pytest.mark.parametrize("access_token", ["abc ", "a\nb", "\u00e9"])
def test_a_cookie_the_http_client_cannot_send_is_not_sendable(access_token):
    """The real client: h11 refuses these header values when the request is written."""
    import h11

    request = httpx.Request("GET", _HOST, cookies={"sAccessToken": access_token})
    connection = h11.Connection(h11.CLIENT)
    try:
        connection.send(
            h11.Request(method="GET", target="/", headers=list(request.headers.raw))
        )
        refused_by_client = False
    except (h11.LocalProtocolError, UnicodeError):
        refused_by_client = True

    assert auth_module._is_sendable(access_token) is False
    if access_token.isascii():
        assert refused_by_client


async def test_dispatch_logs_only_status_and_error_type_for_invalid_url(
    api, monkeypatch
):
    api.outcome = httpx.InvalidURL("private request detail")
    events = []
    monkeypatch.setattr(auth_module, "_SERVES_REQUESTS", False)
    monkeypatch.setattr(
        auth_module.log,
        "warning",
        lambda message, **fields: events.append((message, fields)),
    )
    middleware = auth_module.AuthMiddleware(app=None)
    middleware.host = _HOST
    response = await middleware.dispatch(_FakeRequest(), None)
    assert response.status_code == 400
    assert events[-1] == (
        "Auth request denied",
        {"status_code": 400, "error_type": "InvalidURL"},
    )


@pytest.mark.parametrize(
    "outcome, status_code, is_stamped",
    [
        (_FakeResponse(403, {}), 403, True),
        (_FakeResponse(429, {}), 429, True),
        (_FakeResponse(500, {}), 500, True),
        (httpx.ReadTimeout("slow"), 504, True),
        # The API tries a bare 503 again.
        (httpx.ConnectError("down"), 503, False),
    ],
)
async def test_a_refusal_says_that_this_service_made_it(
    api, monkeypatch, outcome, status_code, is_stamped
):
    api.outcome = outcome
    monkeypatch.setattr(auth_module, "_SERVES_REQUESTS", False)
    middleware = auth_module.AuthMiddleware(app=None)
    middleware.host = _HOST

    response = await middleware.dispatch(_FakeRequest(), None)

    assert response.status_code == status_code
    assert ("x-ag-refused" in response.headers) is is_stamped
