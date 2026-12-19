"""Unit tests for upstream generator cleanup on early stream disconnect."""

import asyncio
import importlib

import pytest
from agenta.sdk.decorators.routing import _ndjson_stream, _sse_stream


@pytest.mark.asyncio
async def test_vercel_sse_stream_closes_upstream_on_disconnect_between_parts(
    monkeypatch,
):
    monkeypatch.setenv("AGENTA_AGENT_SSE_KEEPALIVE_SECONDS", "1")
    sse_mod = importlib.reload(
        importlib.import_module("agenta.sdk.agents.adapters.vercel.sse")
    )

    closed = False

    async def parts():
        nonlocal closed
        try:
            yield {"type": "start"}
            yield {"type": "text-delta", "delta": "hi"}
        finally:
            closed = True

    stream = sse_mod.vercel_sse_stream(parts())
    first = await stream.__anext__()
    assert '"start"' in first
    await stream.aclose()

    assert closed is True


@pytest.mark.asyncio
async def test_vercel_sse_stream_closes_upstream_on_disconnect_during_keepalive(
    monkeypatch,
):
    monkeypatch.setenv("AGENTA_AGENT_SSE_KEEPALIVE_SECONDS", "0.02")
    sse_mod = importlib.reload(
        importlib.import_module("agenta.sdk.agents.adapters.vercel.sse")
    )

    closed = False

    async def parts():
        nonlocal closed
        try:
            await asyncio.sleep(10)
            yield {"type": "start"}
        finally:
            closed = True

    stream = sse_mod.vercel_sse_stream(parts())
    keepalive = await stream.__anext__()
    assert keepalive == sse_mod._KEEPALIVE_FRAME
    await stream.aclose()

    assert closed is True


@pytest.mark.asyncio
async def test_vercel_sse_stream_disabled_keepalive_closes_upstream(monkeypatch):
    monkeypatch.setenv("AGENTA_AGENT_SSE_KEEPALIVE_SECONDS", "0")
    sse_mod = importlib.reload(
        importlib.import_module("agenta.sdk.agents.adapters.vercel.sse")
    )

    closed = False

    async def parts():
        nonlocal closed
        try:
            yield {"type": "start"}
            yield {"type": "text-delta", "delta": "hi"}
        finally:
            closed = True

    stream = sse_mod.vercel_sse_stream(parts())
    first = await stream.__anext__()
    assert '"start"' in first
    await stream.aclose()

    assert closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize("wrapper", [_ndjson_stream, _sse_stream])
async def test_routing_stream_wrappers_close_upstream_on_disconnect(wrapper):
    closed = False

    async def parts():
        nonlocal closed
        try:
            yield {"a": 1}
            yield {"a": 2}
        finally:
            closed = True

    stream = wrapper(parts())
    await stream.__anext__()
    await stream.aclose()

    assert closed is True
