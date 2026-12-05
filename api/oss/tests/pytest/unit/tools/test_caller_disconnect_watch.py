"""The session waits learn that the runner closed its request through
`CallerDisconnectWatch`, because `Request.is_disconnected()` never sees it behind a
`BaseHTTPMiddleware`."""

import asyncio
from types import SimpleNamespace

import pytest

from oss.src.apis.fastapi.tools.router import CallerDisconnectWatch


def _request(disconnect_after: float):
    async def receive():
        await asyncio.sleep(disconnect_after)
        return {"type": "http.disconnect"}

    return SimpleNamespace(receive=receive)


@pytest.mark.asyncio
async def test_a_closed_request_reads_as_gone():
    watch = CallerDisconnectWatch(_request(0.05))
    assert await watch() is False
    await asyncio.sleep(0.1)
    assert await watch() is True
    watch.close()


@pytest.mark.asyncio
async def test_an_open_request_reads_as_there_and_close_stops_the_listener():
    watch = CallerDisconnectWatch(_request(60))
    assert await watch() is False
    task = watch._task
    watch.close()
    await asyncio.sleep(0)
    assert task.cancelled() or task.done()


@pytest.mark.asyncio
async def test_a_call_that_never_checks_starts_no_listener():
    watch = CallerDisconnectWatch(_request(0))
    watch.close()
    assert watch._task is None


@pytest.mark.asyncio
async def test_a_request_without_receive_reads_as_there():
    watch = CallerDisconnectWatch(SimpleNamespace())
    assert await watch() is False


@pytest.mark.asyncio
async def test_a_failing_transport_reads_as_there():
    async def receive():
        raise RuntimeError("transport gone")

    watch = CallerDisconnectWatch(SimpleNamespace(receive=receive))
    assert await watch() is False
    await asyncio.sleep(0)
    assert await watch() is False
