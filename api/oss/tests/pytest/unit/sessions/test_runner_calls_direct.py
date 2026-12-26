"""With an outbound proxy in the environment, the API's own calls to the runner stay direct:
to the runner's Service URL, and to the address of one runner pod."""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from unittest.mock import patch

import httpx
import pytest

from oss.src.core.secrets.subscription_login import SubscriptionLoginRunnerClient
from oss.src.core.sessions.streams.runner_client import (
    cancel_runner_execution,
    kill_runner_sandbox,
)

REPLICA_ID = "runner-1"


class _Server:
    def __init__(self) -> None:
        self.seen = seen = []

        class _Handler(BaseHTTPRequestHandler):
            def _serve(self) -> None:
                self.rfile.read(int(self.headers.get("content-length") or 0))
                seen.append((self.command, self.path))
                body = json.dumps({"replicaId": REPLICA_ID, "attemptId": "a"}).encode()
                self.send_response(200)
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = do_DELETE = _serve

            def log_message(self, *_args) -> None:
                return None

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}"
        Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


@pytest.fixture
def servers():
    service, pod, proxy = _Server(), _Server(), _Server()
    yield service, pod, proxy
    for server in (service, pod, proxy):
        server.close()


@pytest.mark.asyncio
async def test_no_runner_call_uses_the_proxy(servers, monkeypatch):
    service, pod, proxy = servers
    for name in ("no_proxy", "NO_PROXY"):
        monkeypatch.delenv(name, raising=False)
    for name in ("http_proxy", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, proxy.url)
        monkeypatch.setenv(name.upper(), proxy.url)
    # The control: a plain client does use this proxy.
    async with httpx.AsyncClient() as client:
        await client.get(f"{service.url}/control")
    assert proxy.seen == [("GET", f"{service.url}/control")]
    proxy.seen.clear()

    cancel = {
        "command_id": "c",
        "project_id": "p",
        "session_id": "s",
        "target_turn_id": "t",
        "created_at": "2026-01-01T00:00:00Z",
    }
    with patch("oss.src.core.sessions.streams.runner_client.env") as mock_env:
        mock_env.runner.internal_url = service.url
        mock_env.runner.token = "token"
        assert await kill_runner_sandbox(project_id="p", session_id="s")
        await cancel_runner_execution(**cancel)
        await cancel_runner_execution(
            **cancel, base_url=pod.url, runner_replica_id=REPLICA_ID
        )

    login = SubscriptionLoginRunnerClient(base_url=service.url, token="token")
    await login.start_attempt(provider="p", project_id="p", secret_id="s")
    assert await login.delete_attempt(attempt_id="a")
    assert await login.delete_attempt(
        attempt_id="a", base_url=pod.url, runner_replica_id=REPLICA_ID
    )

    assert proxy.seen == []
    assert service.seen == [
        ("POST", "/kill"),
        ("POST", "/cancel"),
        ("POST", "/subscription-login/attempts"),
        ("DELETE", "/subscription-login/attempts/a"),
    ]
    assert pod.seen == [
        ("GET", "/health"),
        ("POST", "/cancel"),
        ("GET", "/health"),
        ("DELETE", "/subscription-login/attempts/a"),
    ]
