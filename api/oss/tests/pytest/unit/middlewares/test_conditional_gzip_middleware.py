import asyncio
import gzip

import pytest

from oss.src.middlewares.gzip import ConditionalGZipMiddleware


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "content_type", "chunk1", "chunk2"),
    [
        (
            "/services/invoke/agent/v0/invoke",
            b"text/event-stream",
            b"data: " + (b"a" * 1500) + b"\n\n",
            b'data: {"done":true}\n\n',
        ),
        (
            "/api/services/invoke/invoke",
            b"application/x-ndjson",
            b'{"chunk":"' + (b"b" * 1500) + b'"}\n',
            b'{"done":true}\n',
        ),
    ],
)
async def test_skips_gzip_on_services_invoke_paths_for_ndjson_and_sse(
    path,
    content_type,
    chunk1,
    chunk2,
):
    first_chunk_seen = asyncio.Event()
    release_second_chunk = asyncio.Event()
    sent_messages: list[dict] = []

    async def streaming_app(scope, receive, send):
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", content_type)],
            }
        )
        await send({"type": "http.response.body", "body": chunk1, "more_body": True})
        await release_second_chunk.wait()
        await send({"type": "http.response.body", "body": chunk2, "more_body": False})

    middleware = ConditionalGZipMiddleware(
        streaming_app,
        excluded_prefixes=("/services/invoke/", "/api/services/invoke/"),
        minimum_size=1000,
        compresslevel=5,
    )

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent_messages.append(message)
        if message["type"] == "http.response.body" and message.get("body"):
            first_chunk_seen.set()

    scope = {
        "type": "http",
        "method": "POST",
        "path": path,
        "headers": [(b"accept-encoding", b"gzip")],
    }

    task = asyncio.create_task(middleware(scope, receive, send))
    await asyncio.wait_for(first_chunk_seen.wait(), timeout=2.0)

    assert not task.done()
    body_chunks_so_far = [
        m["body"]
        for m in sent_messages
        if m["type"] == "http.response.body" and m.get("body")
    ]
    assert body_chunks_so_far == [chunk1]

    release_second_chunk.set()
    await asyncio.wait_for(task, timeout=2.0)

    start = next(m for m in sent_messages if m["type"] == "http.response.start")
    headers = {k.lower(): v for k, v in start["headers"]}
    assert b"content-encoding" not in headers

    full_body = b"".join(
        m.get("body", b"") for m in sent_messages if m["type"] == "http.response.body"
    )
    assert full_body == chunk1 + chunk2


@pytest.mark.asyncio
async def test_compresses_other_routes_above_minimum_size():
    payload = b"hello agenta " * 200
    sent_messages: list[dict] = []

    async def json_app(scope, receive, send):
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(payload)).encode("ascii")),
                ],
            }
        )
        await send({"type": "http.response.body", "body": payload, "more_body": False})

    middleware = ConditionalGZipMiddleware(
        json_app,
        excluded_prefixes=("/services/invoke/", "/api/services/invoke/"),
        minimum_size=1000,
        compresslevel=5,
    )

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        sent_messages.append(message)

    scope = {
        "type": "http",
        "method": "GET",
        "path": "/workflows/query",
        "headers": [(b"accept-encoding", b"gzip")],
    }

    await middleware(scope, receive, send)

    start = next(m for m in sent_messages if m["type"] == "http.response.start")
    headers = {k.lower(): v for k, v in start["headers"]}
    assert headers.get(b"content-encoding") == b"gzip"

    compressed = b"".join(
        m.get("body", b"") for m in sent_messages if m["type"] == "http.response.body"
    )
    assert gzip.decompress(compressed) == payload
