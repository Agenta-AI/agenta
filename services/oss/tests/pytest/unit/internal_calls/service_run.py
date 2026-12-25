"""Drives the services app through one full agent run. `test_internal_calls_direct.py` starts
this file in its own process, because the SDK reads its addresses and the trace exporter its
settings when they are imported.

Prints one JSON object: the status and the body of each request to the app.
"""

import asyncio
import base64
import json
import os
import socket
from types import SimpleNamespace

_resolve = socket.getaddrinfo


def _resolve_test_hosts(host, *args, **kwargs):
    # `parse_url` turns `localhost` into this name inside a bridge network.
    if host in ("host.docker.internal", b"host.docker.internal"):
        host = "127.0.0.1"
    return _resolve(host, *args, **kwargs)


socket.getaddrinfo = _resolve_test_hosts

from fastapi.testclient import TestClient  # noqa: E402

import agenta as ag  # noqa: E402
from agenta.sdk.agents.connections.models import (  # noqa: E402
    Connection,
    ModelRef,
    RuntimeAuthContext,
)
from agenta.sdk.agents.connections.errors import (  # noqa: E402
    ConnectionResolutionError,
)
from agenta.sdk.agents.platform.connections import (  # noqa: E402
    VaultConnectionResolver,
)
from agenta.sdk.agents.platform.secrets import resolve_provider_keys  # noqa: E402
from agenta.sdk.agents.utils.ts_runner import deliver_http_result  # noqa: E402
from agenta.sdk.engines.running.runners import daytona  # noqa: E402
from agenta.sdk.managers.secrets import SecretsManager  # noqa: E402
from agenta.sdk.middlewares.running.vault import (  # noqa: E402
    _allow_local_secrets,
)
from agenta.sdk.utils.client import authed_api, authed_async_api  # noqa: E402

from entrypoints.main import app  # noqa: E402


def _token(claims: dict) -> str:
    def part(value: dict) -> str:
        raw = base64.urlsafe_b64encode(json.dumps(value).encode()).decode()
        return raw.rstrip("=")

    return f"Secret {part({'alg': 'HS256'})}.{part(claims)}.signature"


RUN_CREDENTIAL = _token({"project_id": "p", "grants": ["secret-resolve"]})

APPROVAL = {
    "role": "tool",
    "content": [
        {
            "type": "tool_result",
            "toolCallId": "call-1",
            "output": {"approved": True, "interactionToken": "token-1"},
        }
    ],
}


class _Sandbox:
    """The Daytona client itself is a third party: only its sandbox is replaced."""

    process = SimpleNamespace(
        code_run=lambda *_args, **_kwargs: SimpleNamespace(
            result='{"result": 1.0}', exit_code=0
        )
    )

    def delete(self) -> None:
        return None


daytona._load_daytona = lambda: (
    lambda _config: SimpleNamespace(create=lambda _params: _Sandbox()),
    lambda **options: SimpleNamespace(**options),
    None,
    lambda **options: SimpleNamespace(**options),
)

client = TestClient(app)
report = {}


def _post(name: str, path: str, credential: str, body: dict) -> None:
    response = client.post(path, json=body, headers={"Authorization": credential})
    report[name] = {"status": response.status_code, "body": response.text[:2000]}


user_turn = {"role": "user", "content": "hi"}

# A person's turn: the app forwards it to the API. It also answers an approval card.
_post(
    "forwarded_turn",
    "/agent/v0/invoke",
    "ApiKey person",
    {
        "session_id": "s-1",
        "data": {"inputs": {"messages": [user_turn, APPROVAL]}},
    },
)
# The run that the API starts: admitted, then its agent is read and run on the runner.
_post(
    "agent_run",
    "/agent/v0/invoke",
    RUN_CREDENTIAL,
    {
        "session_id": "s-1",
        "on_busy": "queue",
        "references": {"application_revision": {"id": os.environ["TEST_REVISION_ID"]}},
        "data": {"inputs": {"messages": [user_turn]}},
    },
)
_post(
    "subscription_status",
    "/agent/v0/runtime/subscription-status",
    RUN_CREDENTIAL,
    {},
)
_post(
    "code_evaluator",
    "/code/v0/invoke",
    RUN_CREDENTIAL,
    {
        "data": {
            "inputs": {},
            "outputs": "x",
            "parameters": {"code": "def evaluate(inputs, outputs, trace): return 1.0"},
        }
    },
)


def _sdk_calls() -> None:
    authed_api()("GET", "/sync-manager")
    ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.resolve_scopes()
    ag.api.secrets.with_raw_response.list_secrets()
    # The evaluator above ran with a credential without grants, which needs no exchange.
    daytona._sandbox_credentials(
        RUN_CREDENTIAL, ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.api_url
    )


async def _resolve_login(slug: str, **connection) -> None:
    """Read a subscription login. The API holds none, so the answer is always an error."""
    model = ModelRef(
        provider="openai",
        model="gpt-5.5",
        connection=Connection(mode="self_managed", slug=slug, **connection),
    )
    try:
        await VaultConnectionResolver().resolve(
            model=model, context=RuntimeAuthContext(harness="pi_core")
        )
    except ConnectionResolutionError as exc:
        report[slug] = type(exc).__name__


async def _async_sdk_calls() -> None:
    await _resolve_login("project-login")
    await _resolve_login("organization-login", scope="organization")
    api_url = ag.DEFAULT_AGENTA_SINGLETON_INSTANCE.api_url
    await _allow_local_secrets(api_url.removesuffix("/api"), RUN_CREDENTIAL, None, None)
    await authed_async_api()("GET", "/async-manager")
    await SecretsManager.retrieve_secrets()
    await resolve_provider_keys()
    await ag.async_api.secrets.with_raw_response.list_secrets()
    await deliver_http_result(os.environ["AGENTA_RUNNER_INTERNAL_URL"], {})


_sdk_calls()
asyncio.run(_async_sdk_calls())

ag.tracing.tracer_provider.force_flush()
ag.tracing.tracer_provider.shutdown()

print("REPORT " + json.dumps(report))
