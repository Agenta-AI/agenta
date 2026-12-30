"""The litellm in services/uv.lock sends provider calls under the outbound rules.

Every target is 127.0.0.1. The guard's address check is relaxed (insecure egress on) where
a test needs to reach a local server, and kept strict where it tests the check itself.
"""

import http.server
import json
import socket
import threading

import pytest

from agenta.sdk.utils import net
from agenta.sdk.litellm import egress

_COMPLETION = json.dumps(
    {
        "id": "x",
        "object": "chat.completion",
        "created": 0,
        "model": "m",
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": "hi"},
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }
).encode()


def _serve(answer):
    hits = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _any(self):
            self.rfile.read(int(self.headers.get("content-length") or 0))
            hits.append(self.path)
            answer(self)

        do_GET = do_POST = _any

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, hits


def _ok(handler):
    handler.send_response(200)
    handler.send_header("content-type", "application/json")
    handler.send_header("content-length", str(len(_COMPLETION)))
    handler.end_headers()
    handler.wfile.write(_COMPLETION)


@pytest.fixture
def litellm(monkeypatch):
    import litellm

    for cls, name, _ in net._GUARDS:
        monkeypatch.setattr(cls, name, getattr(cls, name))
    monkeypatch.setattr(litellm, "disable_aiohttp_transport", False)
    egress.install_litellm_egress_guard(litellm)
    litellm.in_memory_llm_clients_cache.flush_cache()
    yield litellm
    litellm.in_memory_llm_clients_cache.flush_cache()


@pytest.fixture
def servers():
    target, target_hits = _serve(_ok)
    port = target.server_address[1]

    def _redirect(handler):
        handler.send_response(307)
        handler.send_header("location", f"http://localhost:{port}{handler.path}")
        handler.send_header("content-length", "0")
        handler.end_headers()

    origin, origin_hits = _serve(_redirect)
    yield origin.server_address[1], origin_hits, target_hits
    origin.shutdown()
    target.shutdown()


async def _complete(litellm, model, api_base, **extra):
    with egress.litellm_egress():
        return await litellm.acompletion(
            model=model,
            api_base=api_base,
            api_key="sk-local-canary",
            messages=[{"role": "user", "content": "x"}],
            max_retries=0,
            **extra,
        )


@pytest.mark.parametrize(
    "model,extra",
    [
        ("openai/m", {}),
        ("azure/m", {"api_version": "2024-06-01"}),
        ("anthropic/m", {}),
    ],
    ids=["openai-compatible", "azure", "anthropic"],
)
async def test_a_redirect_to_another_host_is_not_followed(
    litellm, servers, monkeypatch, model, extra
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    origin_port, origin_hits, target_hits = servers

    with pytest.raises(Exception):
        await _complete(litellm, model, f"http://127.0.0.1:{origin_port}", **extra)

    assert len(origin_hits) == 1
    assert target_hits == []


async def test_a_provider_name_that_resolves_to_a_blocked_address_is_not_contacted(
    litellm, monkeypatch
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    listener.settimeout(0.5)
    port = listener.getsockname()[1]
    real = socket.getaddrinfo

    def _getaddrinfo(host, *args, **kwargs):
        if host == "provider.test":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port))]
        return real(host, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", _getaddrinfo)

    with pytest.raises(Exception) as raised:
        await _complete(litellm, "openai/m", f"https://provider.test:{port}/v1")

    chain, error = [], raised.value
    while error is not None:
        chain.append(error)
        error = error.__cause__ or error.__context__
    assert any(isinstance(error, egress.EgressRefused) for error in chain)
    with pytest.raises(socket.timeout):
        listener.accept()
    listener.close()


async def test_a_call_to_an_allowed_endpoint_still_completes(litellm, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    target, hits = _serve(_ok)
    try:
        response = await _complete(
            litellm, "openai/m", f"http://127.0.0.1:{target.server_address[1]}/v1"
        )
    finally:
        target.shutdown()

    assert response.choices[0].message.content == "hi"
    assert hits == ["/v1/chat/completions"]
