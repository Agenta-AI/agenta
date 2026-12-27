"""A path with a control character, or a query string with a null character, gets a
400 with a fixed text before any route or lookup runs."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from oss.src.middlewares.request_guard import RequestTextGuardMiddleware
from oss.src.utils.request_text import INVALID_REQUEST_DETAIL
from entrypoints.routers import app as real_app

_REFUSAL = {"detail": INVALID_REQUEST_DETAIL}


@pytest.fixture
def client():
    app = FastAPI()
    seen = []

    @app.get("/items/{item_id}")
    async def item(item_id: str, q: str = ""):
        seen.append((item_id, q))
        return {"item_id": item_id, "q": q}

    app.add_middleware(RequestTextGuardMiddleware)
    test_client = TestClient(app, raise_server_exceptions=False)
    test_client.seen = seen
    return test_client


@pytest.mark.parametrize(
    "path",
    [
        "/items/x%00y",
        "/items/%00",
        "/items/x%0Ay",
        "/items/x%0D%0Ay",
        "/items/x%09y",
        "/items/x%1By",
        "/items/x%7Fy",
        "/items/x?q=a%00b",
        "/items/x?q=%00",
        "/items/x?a%00b=1",
        "/items/x?q=1&other=%00",
    ],
)
def test_refuses_text_that_cannot_be_an_address(client, path):
    response = client.get(path)

    assert response.status_code == 400
    assert response.json() == _REFUSAL
    assert client.seen == []


@pytest.mark.parametrize(
    "path, expected",
    [
        ("/items/plain", ("plain", "")),
        ("/items/a%20b", ("a b", "")),
        ("/items/%C3%A9", ("é", "")),
        ("/items/x?q=line%0Abreak", ("x", "line\nbreak")),
        ("/items/x?q=tab%09here", ("x", "tab\there")),
        ("/items/x?q=a+b%2500", ("x", "a b%00")),
    ],
)
def test_lets_ordinary_text_through(client, path, expected):
    response = client.get(path)

    assert response.status_code == 200
    assert client.seen == [expected]


def test_refusal_log_line_has_no_raw_control_character(client, monkeypatch):
    import oss.src.middlewares.request_guard as guard_module

    events = []
    monkeypatch.setattr(
        guard_module.log, "info", lambda *args, **kwargs: events.append((args, kwargs))
    )

    client.get("/items/x%00%1B%0Ay%20a=b")

    assert len(events) == 1
    args, fields = events[0]
    assert fields["reason"] == "control_character_in_path"
    assert fields["path"] == "%2Fitems%2Fx%00%1B%0Ay%20a%3Db"


# The real app: a null character in the path or the query string gets the fixed 400.
@pytest.mark.parametrize(
    "path",
    [
        "/api/auth/sso/callback/x%00y/y",
        "/api/auth/sso/callback/%00/bar",
        "/api/auth/sso/callback/agenta%00/google",
        "/auth/sso/callback/x/y%00",
        "/api/gateways/mcps/connect/callback?state=abc%00",
        "/api/gateways/mcps/connect/callback?state=%00&code=x",
        "/api/projects/%00",
        "/api/no-such-route/%00",
    ],
)
def test_real_app_refuses_null_characters_before_any_lookup(
    path, supertokens_initialized
):
    response = TestClient(real_app, raise_server_exceptions=False).get(path)

    assert response.status_code == 400
    assert response.json() == _REFUSAL


def test_real_app_refusal_can_be_read_by_the_web_app(supertokens_initialized):
    origin = "http://localhost:3000"

    response = TestClient(real_app, raise_server_exceptions=False).get(
        "/api/projects/?project_id=%00", headers={"Origin": origin}
    )

    assert response.status_code == 400
    assert response.json() == _REFUSAL
    assert response.headers["access-control-allow-origin"] == origin
