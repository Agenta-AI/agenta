"""Record where httpx really connects, and answer every connection from a local server.

A test that inspects a mock transport cannot see an outbound proxy or the connection's
host. Here the client under test is unchanged: only the TCP connect is redirected.
"""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import AsyncIterator, Dict, List, Tuple

from httpcore._backends.auto import AutoBackend


@dataclass
class SentRequest:
    target: str  # the request target as sent: path and query, or a full URL to a proxy
    headers: Dict[str, str]


@dataclass
class Connections:
    dialled: List[Tuple[str, int]] = field(default_factory=list)
    requests: List[SentRequest] = field(default_factory=list)


@asynccontextmanager
async def recorded_connections(
    monkeypatch,
    *,
    status_line: str = "200 OK",
    headers: Tuple[str, ...] = (),
) -> AsyncIterator[Connections]:
    recorded = Connections()
    body = b'{"ok": true}\n'

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        head = (await reader.readuntil(b"\r\n\r\n")).decode("latin-1")
        request_line, *lines = head.rstrip("\r\n").split("\r\n")
        sent = {
            name.lower(): value.strip()
            for name, _, value in (line.partition(":") for line in lines)
        }
        recorded.requests.append(
            SentRequest(target=request_line.split(" ")[1], headers=sent)
        )
        await reader.readexactly(int(sent.get("content-length", 0)))
        extra = "".join(f"{header}\r\n" for header in headers)
        writer.write(
            f"HTTP/1.1 {status_line}\r\ncontent-type: application/json\r\n"
            f"content-length: {len(body)}\r\nconnection: close\r\n{extra}\r\n".encode()
            + body
        )
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    local_port = server.sockets[0].getsockname()[1]
    connect_tcp = AutoBackend.connect_tcp

    async def connect(self, host, port, *args, **kwargs):
        recorded.dialled.append((host, port))
        return await connect_tcp(self, "127.0.0.1", local_port, *args, **kwargs)

    monkeypatch.setattr(AutoBackend, "connect_tcp", connect)
    try:
        yield recorded
    finally:
        monkeypatch.setattr(AutoBackend, "connect_tcp", connect_tcp)
        server.close()
        await server.wait_closed()
