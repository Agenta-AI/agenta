import json

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient
from supertokens_python.recipe.thirdparty.exceptions import ClientTypeNotFoundError

import oss.src.middlewares.supertokens_errors as module
from oss.src.middlewares.supertokens_errors import (
    MAX_BODY_BYTES,
    SuperTokensHTTPExceptionMiddleware,
    SuperTokensPassedMarker,
)
from oss.src.utils.exceptions import UnauthorizedException

ORIGIN = "https://cloud.agenta.ai"

_INVALID = {"detail": "This request is not valid."}
_TOO_LARGE = {"detail": "This request is too large."}
_FAULT = {"detail": "Something went wrong. Please try again."}


def _supertokens_like_middleware(error: Exception | None, seen: list):
    """Stands in for SuperTokens: answers /auth/* itself, except /auth/own, which it
    passes on as it does for a route of the app. Raises `error` when it has one."""

    class _Middleware:
        def __init__(self, app):
            self.app = app

        async def __call__(self, scope, receive, send):
            if (
                scope["type"] == "http"
                and scope["path"].startswith("/auth/")
                and scope["path"] != "/auth/own"
            ):
                body = await Request(scope, receive).body()
                seen.append(body)
                if error is not None:
                    raise error
                await send(
                    {"type": "http.response.start", "status": 200, "headers": []}
                )
                await send({"type": "http.response.body", "body": b"handled"})
                return
            await self.app(scope, receive, send)

    return _Middleware


def _client(error: Exception | None = None) -> TestClient:
    app = FastAPI()
    seen: list = []

    @app.get("/health")
    async def health():
        return {"ok": True}

    @app.get("/invalid")
    async def invalid():
        return module.JSONResponse({"detail": "route error"}, status_code=400)

    @app.post("/auth/own")
    async def own(request: Request):
        await request.body()
        raise RuntimeError("route fault with a secret detail")

    # Same order as entrypoints/routers.py.
    app.add_middleware(SuperTokensPassedMarker)
    app.add_middleware(_supertokens_like_middleware(error, seen))
    app.add_middleware(SuperTokensHTTPExceptionMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[ORIGIN],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    client = TestClient(app, raise_server_exceptions=False)
    client.seen = seen
    return client


@pytest.fixture
def log_events(monkeypatch):
    events = []
    for level in ("info", "warning", "error"):
        monkeypatch.setattr(
            module.log,
            level,
            lambda *args, _level=level, **kwargs: events.append((_level, args, kwargs)),
        )
    return events


def test_turnstile_rejection_returns_401_with_message_and_cors():
    client = _client(
        UnauthorizedException(message="Please complete the security check.")
    )

    response = client.post("/auth/signin", headers={"Origin": ORIGIN})

    assert response.status_code == 401
    assert response.json() == {
        "detail": {"message": "Please complete the security check."}
    }
    assert response.headers["access-control-allow-origin"] == ORIGIN


def test_non_auth_routes_pass_through():
    client = _client(UnauthorizedException())

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {"ok": True}


@pytest.mark.asyncio
async def test_reraises_when_response_already_started():
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        raise UnauthorizedException()

    async def receive():
        return {"type": "http.request"}

    async def send(message):
        pass

    with pytest.raises(UnauthorizedException):
        await SuperTokensHTTPExceptionMiddleware(app)({"type": "http"}, receive, send)


# --- before SuperTokens: the body check ----------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        b"[]",
        b'"x"',
        b"5",
        b"null",
        b"true",
        b'{"email": 123}',
        b'{"email": ["a@b.co"]}',
        b'{"email": {"a": 1}}',
        b'{"deviceId": 5, "preAuthSessionId": 5}',
        b'{"userInputCode": 123456}',
        b'{"thirdPartyId": ["a"]}',
        b'{"thirdPartyId": "google", "clientType": {}}',
        b'{"thirdPartyId": "google", "redirectURIInfo": "x"}',
        b'{"thirdPartyId": "google", "redirectURIInfo": {"redirectURIOnProviderDashboard": 5}}',
        b'{"thirdPartyId": "google", "redirectURIInfo": {"redirectURIQueryParams": "x"}}',
        b'{"thirdPartyId": "google", "oAuthTokens": "x"}',
        b'{"formFields": {}}',
        b'{"shouldTryLinkingWithSessionUser": "yes"}',
        b'{"email": "a\\u0000@b.co"}',
        b'{"email": "a@b.co\\r\\nBcc: x@y.co"}',
        b'{"deviceId": "x\\u0000"}',
        b'{"a\\u0000": 1}',
        b'{"formFields": [{"id": "email", "value": "a\\u001b"}]}',
        b'{"redirectURIInfo": {"redirectURIQueryParams": {"code": "a\\u0000"}}}',
        b"{bad",
        b"\xff\xfe",
        b"grant_type=authorization_code&code=x",
        b'{"formFields": [null]}',
        b'{"formFields": ["email"]}',
        b'{"formFields": [{"id": 5, "value": "x"}]}',
        b'{"formFields": [{"id": null, "value": "x"}]}',
        b'{"formFields": [{"value": "x"}]}',
        b'{"email": "a\\ud800@b.co"}',
        b'{"a\\udfff": 1}',
        b'{"x": NaN}',
        b'{"x": [Infinity]}',
        b'{"x": -Infinity}',
        # Deeper than the check walks: refused, not searched.
        b'{"x": ' + b"[" * 17 + b'"a\\u0000"' + b"]" * 17 + b"}",
        b'{"x": ' + b"[" * 700 + b"]" * 700 + b"}",
        b'{"x": ' + b'{"y": ' * 700 + b"1" + b"}" * 700 + b"}",
        b"[" * 30000 + b"]" * 30000,
    ],
)
def test_refuses_a_body_of_the_wrong_shape(body, log_events):
    client = _client()

    response = client.post(
        "/auth/signinup",
        content=body,
        headers={"Origin": ORIGIN, "content-type": "application/json"},
    )

    assert response.status_code == 400
    assert response.json() == _INVALID
    assert response.headers["access-control-allow-origin"] == ORIGIN
    assert client.seen == []
    assert [level for level, _, _ in log_events] == ["info"]


@pytest.mark.parametrize("prefix", ["/auth", "/api/auth"])
def test_body_check_covers_both_spellings_of_the_prefix(prefix):
    app_calls = []

    async def app(scope, receive, send):
        app_calls.append(scope["path"])

    client = TestClient(SuperTokensHTTPExceptionMiddleware(app))

    response = client.post(f"{prefix}/signinup", content=b"[]")

    assert response.status_code == 400
    assert app_calls == []


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b"   ",
        b"{}",
        b'{"email": "a@b.co"}',
        b'{"email": null}',
        b'{"x": ' + b"[" * 15 + b'"deep"' + b"]" * 15 + b"}",
        b'{"deviceId": "d", "preAuthSessionId": "p", "userInputCode": "123456"}',
        json.dumps(
            {
                "thirdPartyId": "google",
                "clientType": "web",
                "redirectURIInfo": {
                    "redirectURIOnProviderDashboard": "https://app.example/cb",
                    "redirectURIQueryParams": {"code": "c", "state": "s"},
                    "pkceCodeVerifier": "v",
                },
            }
        ).encode(),
        b'{"formFields": [{"id": "email", "value": "a@b.co"}]}',
        b'{"unknownField": [1, {"x": "y"}]}',
    ],
)
def test_hands_an_ordinary_body_to_supertokens_unchanged(body):
    client = _client()

    response = client.post("/auth/signinup", content=body)

    assert response.status_code == 200
    assert client.seen == [body]


_FORM = {"content-type": "application/x-www-form-urlencoded; charset=utf-8"}


def test_hands_a_form_post_to_supertokens_unchanged():
    client = _client()
    body = b"code=x&state=eyJhIjoxfQ%3D%3D"

    response = client.post("/auth/callback/apple", content=body, headers=_FORM)

    assert response.status_code == 200
    assert client.seen == [body]


@pytest.mark.parametrize(
    "body", [b"[]", b'{"email": 5}', b'{"a": "b\\u0000"}', b"state=x&code=\xff"]
)
def test_json_or_broken_text_in_a_form_post_is_refused(body):
    client = _client()

    response = client.post("/auth/signinup/code", content=body, headers=_FORM)

    assert response.status_code == 400
    assert client.seen == []


@pytest.mark.asyncio
async def test_a_client_that_leaves_mid_body_reaches_nothing():
    app_calls = []
    sent = []

    async def app(scope, receive, send):
        app_calls.append(scope)

    messages = [
        {"type": "http.request", "body": b'{"email": "a\\u0000', "more_body": True},
        {"type": "http.disconnect"},
    ]

    async def receive():
        return messages.pop(0)

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/auth/signinup/code"}
    await SuperTokensHTTPExceptionMiddleware(app)(scope, receive, send)

    assert app_calls == []
    assert sent == []


@pytest.mark.asyncio
async def test_a_body_that_does_not_arrive_in_time_gets_408(monkeypatch, log_events):
    import asyncio

    monkeypatch.setattr(module, "BODY_READ_SECONDS", 0.05)
    app_calls = []
    sent = []

    async def app(scope, receive, send):
        app_calls.append(scope)

    first = [{"type": "http.request", "body": b'{"email": ', "more_body": True}]

    async def receive():
        if first:
            return first.pop()
        await asyncio.sleep(3600)

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/auth/signinup/code"}
    await SuperTokensHTTPExceptionMiddleware(app)(scope, receive, send)

    assert app_calls == []
    assert sent[0]["status"] == 408
    assert json.loads(sent[1]["body"]) == {
        "detail": "This request took too long. Please try again."
    }
    assert [fields["reason"] for _, _, fields in log_events] == ["body_too_slow"]


def test_refuses_a_body_over_the_limit():
    client = _client()

    response = client.post("/auth/signinup", content=b"a" * (MAX_BODY_BYTES + 1))

    assert response.status_code == 413
    assert response.json() == _TOO_LARGE
    assert client.seen == []


def test_takes_a_body_at_the_limit():
    client = _client()
    body = b'{"x": "' + b"a" * (MAX_BODY_BYTES - 9) + b'"}'
    assert len(body) == MAX_BODY_BYTES

    response = client.post("/auth/signinup", content=body)

    assert response.status_code == 200
    assert client.seen == [body]


def test_body_of_another_surface_is_not_checked():
    seen = []

    async def app(scope, receive, send):
        seen.append(await Request(scope, receive).body())
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    client = TestClient(SuperTokensHTTPExceptionMiddleware(app))
    body = b"[" + b"1," * MAX_BODY_BYTES + b"1]"

    assert client.post("/workflows/", content=body).status_code == 200
    assert seen == [body]


# --- after SuperTokens: failures inside it --------------------------------------------


def _core_error(status: int) -> Exception:
    return Exception(
        "SuperTokens core threw an error for a GET request to path: "
        f"'/recipe/signinup/codes' with status code: {status} and message: "
        "Input encoding error in deviceId with a secret detail"
    )


@pytest.mark.parametrize(
    "error",
    [
        _core_error(400),
        _core_error(404),
        ClientTypeNotFoundError("no client with a secret detail"),
        httpx.InvalidURL("URL component 'query' too long"),
    ],
)
def test_refused_request_values_return_400_with_a_fixed_text(error, log_events):
    client = _client(error)

    response = client.post("/auth/signinup/code/resend", headers={"Origin": ORIGIN})

    assert response.status_code == 400
    assert response.json() == _INVALID
    assert response.headers["access-control-allow-origin"] == ORIGIN
    [(level, args, fields)] = log_events
    assert level == "warning"
    assert fields["reason"] == "refused_by_sign_in_service"
    assert fields["error_type"] == type(error).__name__
    assert "exc_info" not in fields
    assert "secret detail" not in json.dumps(log_events)


@pytest.mark.parametrize(
    "error",
    [
        RuntimeError("boom with a secret detail"),
        AttributeError("'NoneType' object has no attribute 'get'"),
        Exception("No SuperTokens core available to query"),
        _core_error(401),
        _core_error(402),
        _core_error(429),
        _core_error(500),
        _core_error(503),
        # Only the SDK's own plain Exception counts, not a subclass with the same text.
        ValueError(str(_core_error(400))),
        Exception("prefix " + str(_core_error(400))),
    ],
)
def test_a_server_fault_returns_500_with_a_fixed_text_and_is_logged(error, log_events):
    client = _client(error)

    response = client.post("/auth/signin", headers={"Origin": ORIGIN})

    assert response.status_code == 500
    assert response.json() == _FAULT
    assert "secret detail" not in response.text
    assert response.headers["access-control-allow-origin"] == ORIGIN
    [(level, args, fields)] = log_events
    assert level == "error"
    assert fields["error_type"] == type(error).__name__
    assert "exc_info" not in fields
    assert "secret detail" not in json.dumps(log_events)


def test_route_keeps_its_own_bad_request_response():
    response = _client().get("/invalid")
    assert response.status_code == 400
    assert response.json() == {"detail": "route error"}


def test_a_fault_of_a_route_behind_supertokens_passes_through(log_events):
    client = _client()

    response = client.post("/auth/own", content=b"{}")

    # Starlette's own answer for an unhandled route failure, as before.
    assert response.status_code == 500
    assert response.text == "Internal Server Error"
    assert log_events == []


def test_log_path_has_no_raw_control_character(log_events):
    client = _client(RuntimeError("boom"))

    client.post("/auth/x%0A%1By")

    [(_, _, fields)] = log_events
    assert fields["path"] == "%2Fauth%2Fx%0A%1By"


def test_real_app_keeps_the_order_the_wrapper_relies_on():
    from starlette.middleware.cors import CORSMiddleware as StarletteCORS

    from entrypoints.routers import app as real_app
    from oss.src.middlewares.request_guard import RequestTextGuardMiddleware

    # Outermost first.
    order = [middleware.cls for middleware in real_app.user_middleware]
    names = [cls.__name__ for cls in order]
    cors = order.index(StarletteCORS)
    guard = order.index(RequestTextGuardMiddleware)
    wrapper = order.index(SuperTokensHTTPExceptionMiddleware)
    marker = order.index(SuperTokensPassedMarker)

    assert cors < guard < wrapper
    # SuperTokens sits between the wrapper and the marker, with nothing else there.
    assert marker == wrapper + 2
    assert names[wrapper + 1] == "ASGIMiddleware"


def _password_body(password: str) -> bytes:
    fields = [
        {"id": "email", "value": "user@example.com"},
        {"id": "password", "value": password},
    ]
    return json.dumps({"formFields": fields}).encode()


def test_a_password_may_hold_a_control_character():
    body = _password_body("Strong\tPassword1!")

    assert module._body_refusal_reason(body, is_form=False) is None


@pytest.mark.parametrize("password", ["Strong\x00Password1!", "Strong\ud800Password1!"])
def test_a_password_that_cannot_be_stored_is_refused(password):
    reason = module._body_refusal_reason(_password_body(password), is_form=False)

    assert reason == "control_character_in_body"


def test_an_email_with_a_control_character_is_refused():
    body = json.dumps(
        {"formFields": [{"id": "email", "value": "user\t@example.com"}]}
    ).encode()

    assert (
        module._body_refusal_reason(body, is_form=False) == "control_character_in_body"
    )
