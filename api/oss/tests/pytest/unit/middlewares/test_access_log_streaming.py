"""A streaming answer gets exactly one access line: when it completes, when the client
disconnects, and when the request task is cancelled."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.responses import StreamingResponse

from oss.src.middlewares import access_log
from oss.src.middlewares.access_log import AccessLogMiddleware


@pytest.fixture
def lines(monkeypatch):
    recorded = []
    monkeypatch.setattr(
        access_log,
        "log",
        SimpleNamespace(
            info=lambda event, **fields: recorded.append(fields),
            warning=lambda *a, **k: None,
        ),
    )
    return recorded


def _app(release: asyncio.Event):
    app = FastAPI()

    @app.get("/stream")
    async def stream():
        async def chunks():
            yield b"first"
            await release.wait()
            yield b"second"

        return StreamingResponse(chunks())

    return AccessLogMiddleware(app)


def _scope():
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/stream",
        "raw_path": b"/stream",
        "root_path": "",
        "query_string": b"",
        "headers": [(b"host", b"test")],
        "client": ("10.0.0.9", 1234),
        "server": ("test", 80),
    }


async def _receive_nothing():
    await asyncio.Event().wait()
    return {"type": "http.disconnect"}


@pytest.mark.asyncio
async def test_a_completed_stream_writes_one_line(lines):
    release = asyncio.Event()
    release.set()
    sent = []

    async def send(message):
        sent.append(message)

    await _app(release)(_scope(), _receive_nothing, send)

    [line] = lines
    assert line["status"] == 200
    assert sent[-1] == {"type": "http.response.body", "body": b"", "more_body": False}


@pytest.mark.asyncio
async def test_a_client_disconnect_writes_one_line(lines):
    release = asyncio.Event()
    release.set()

    async def send(message):
        if message["type"] == "http.response.body" and message.get("body") == b"second":
            raise OSError("client went away")

    with pytest.raises(OSError):
        await _app(release)(_scope(), _receive_nothing, send)

    [line] = lines
    assert line["status"] == 200


@pytest.mark.asyncio
async def test_a_cancelled_request_writes_one_line(lines):
    release = asyncio.Event()
    first_sent = asyncio.Event()

    async def send(message):
        if message["type"] == "http.response.body" and message.get("body") == b"first":
            first_sent.set()

    task = asyncio.create_task(_app(release)(_scope(), _receive_nothing, send))
    await first_sent.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    [line] = lines
    assert line["status"] == 200
