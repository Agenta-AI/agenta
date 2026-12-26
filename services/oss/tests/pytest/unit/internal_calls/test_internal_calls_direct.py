"""With an outbound proxy in the environment, one full agent run sends no request for the API
or the runner through it.

The services app runs in its own process (`service_run.py`) with a real HTTP client. The API,
the runner and the proxy are small HTTP servers in this process that record what they get. The
proxy also answers for the sandbox provider, an outside address: the operator's proxy still
applies there, and a run that never reached the proxy would prove nothing.
"""

import base64
import json
import os
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

import pytest

SERVICES_DIR = Path(__file__).resolve().parents[5]
SERVICE_RUN = Path(__file__).with_name("service_run.py")

REVISION_ID = "019a0000-0000-7000-8000-000000000001"
ARTIFACT_ID = "019a0000-0000-7000-8000-000000000002"
REPLICA_ID = "runner-1"
SANDBOX_PROVIDER = "sandbox-provider.test"

# The code evaluator reads the claims of its credential: this one carries no grants.
_CLAIMS = base64.urlsafe_b64encode(json.dumps({"project_id": "p"}).encode()).decode()
PLAIN_CREDENTIAL = f"Secret header.{_CLAIMS}.signature"

AGENT = {
    "instructions": {"agents_md": "Be brief."},
    "llm": {
        "model": "gpt-5.5",
        "provider": "openai",
        "connection": {"mode": "agenta", "slug": "openai"},
    },
    "harness": {"kind": "pi_core"},
    "sandbox": {
        "kind": "local",
        "credentials": [
            {
                "secret": {"slug": "project-secret"},
                "binding": {"type": "env", "name": "PROJECT_SECRET"},
            },
            {
                "secret": {"account_source": "user"},
                "binding": {"type": "env", "name": "PERSON_SECRET"},
            },
        ],
    },
    "tools": [
        {
            "type": "gateway",
            "provider": "composio",
            "integration": "github",
            "action": "GET_USER",
            "connection": "c1",
        }
    ],
    "mcps": [
        {
            "name": "agenta",
            "connection": {
                "type": "gateway",
                "namespace": "builtin",
                "provider": "agenta",
            },
        },
        {
            "name": "linear",
            "connection": {
                "type": "gateway",
                "namespace": "custom",
                "slug": "linear",
            },
        },
    ],
}

# Every route of the API that the run must reach, with its answer.
API_ANSWERS = {
    "/access/permissions/check": {"effect": "allow", "credentials": PLAIN_CREDENTIAL},
    "/sessions/interactions/query": {
        "interactions": [{"token": "token-1", "id": "interaction-1", "turn_id": "t-1"}]
    },
    "/sessions/interactions/interaction-1/respond": {},
    "/services/invoke/agent/v0/invoke": {"forwarded": True},
    "/sessions/control/inputs/admit": {"execution_id": "execution-1"},
    "/applications/revisions/retrieve": {
        "application_revision": {
            "data": {
                "uri": "agenta:builtin:agent:v0",
                "parameters": {"agent": AGENT, "note": "@ag.embed[slug:note]"},
            }
        },
        "retrieval_info": {"references": {"application": {"id": ARTIFACT_ID}}},
    },
    "/workflows/revisions/resolve": {
        "workflow_revision": {"data": {"parameters": {"agent": AGENT}}}
    },
    "/workflows/revisions/requirements/query": {"requirements": []},
    f"/workflows/{ARTIFACT_ID}": {"workflow": {"name": "Agent", "slug": "agent"}},
    "/channels/tools/availability": {"tools": []},
    "/tools/resolve": {
        "custom": [
            {
                "name": "get_user",
                "description": "Get the user",
                "input_schema": {"type": "object"},
                "call_ref": "tools.composio.github.GET_USER.c1",
            }
        ]
    },
    "/gateways/credentials": {"credentials": "Secret gateway"},
    "/gateways/mcps/credentials/agenta": {"credentials": "Secret mcp"},
    "/gateways/llms/resolve": {
        "connection": {
            "namespace": "standard",
            "name": "openai",
            "provider_key": "openai",
            "model": "gpt-5.5",
            "deployment_kind": "direct",
        }
    },
    "/secrets/": [],
    "/secrets/project-secret": {
        "kind": "custom_secret",
        "data": {"secret": {"format": "text", "content": "value"}},
    },
    "/secrets/resolve": {"item_secrets": []},
    # The subscription login of an organization.
    "/secrets/organization-login": {},
    "/sessions/turns/query": {"turns": []},
    "/sync-manager": {},
    "/async-manager": {},
    "/projects/current": {
        "organization_id": "o",
        "workspace_id": "w",
        "project_id": "p",
    },
    "/otlp/v1/traces": {},
}
SESSION_STREAM = "/sessions/streams/"


class _Server:
    """An HTTP server on a free port that records the target of each request."""

    def __init__(self, answer) -> None:
        self.seen = seen = []

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def _serve(self) -> None:
                self.rfile.read(int(self.headers.get("content-length") or 0))
                seen.append(self.path)
                status, body = answer(self.path)
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = do_CONNECT = _serve

            def log_message(self, *_args) -> None:
                return None

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self._server.daemon_threads = True
        # The service process ends with open connections; that is not an error here.
        self._server.handle_error = lambda *_args: None
        self.port = self._server.server_address[1]
        Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()


def _json(value, status: int = 200):
    return status, json.dumps(value).encode()


def _api_path(target: str) -> str:
    return urlsplit(target).path.removeprefix("/api")


@pytest.fixture
def servers():
    def runner_answer(target):
        if target == "/health":
            return _json({"replicaId": REPLICA_ID})
        if target == "/subscription-status":
            return _json({"version": 1, "harnesses": {}})
        return _json({"kind": "result", "result": {"ok": True, "output": "done"}})

    runner = _Server(runner_answer)

    def api_answer(target):
        path = _api_path(target)
        if path == SESSION_STREAM:
            # Another host name than the configured runner URL: one runner pod.
            return _json(
                {
                    "stream": {"name": "Session"},
                    "runner_address": f"http://127.0.0.1:{runner.port}",
                    "runner_replica_id": REPLICA_ID,
                }
            )
        if path not in API_ANSWERS:
            return _json({"detail": "Not Found"}, status=404)
        return _json(API_ANSWERS[path])

    def proxy_answer(target):
        if urlsplit(target).hostname == SANDBOX_PROVIDER:
            snapshot = {
                "id": "snapshot-1",
                "name": "snapshot",
                "state": "active",
                "regionIds": ["eu"],
            }
            return _json({"items": [snapshot]})
        return api_answer(target)

    api, proxy = _Server(api_answer), _Server(proxy_answer)
    yield api, runner, proxy
    for server in (api, runner, proxy):
        server.close()


def _run_service(api, runner, proxy, **settings) -> dict:
    proxy_url = f"http://127.0.0.1:{proxy.port}"
    env = {
        name: value
        for name, value in os.environ.items()
        if not name.lower().endswith("_proxy")
        and not name.startswith(("AGENTA_", "DAYTONA_", "OTEL_", "PYTEST_"))
    }
    for name in ("http_proxy", "https_proxy", "all_proxy"):
        env[name] = env[name.upper()] = proxy_url
    env.update(
        PYTHONPATH=str(SERVICES_DIR),
        TEST_REVISION_ID=REVISION_ID,
        AGENTA_RUNNER_INTERNAL_URL=f"http://localhost:{runner.port}",
        AGENTA_RUNNER_TOKEN="runner-token",
        # A slow machine must not cut off the read that gives the address of the runner pod.
        AGENTA_AGENT_SESSION_CONTEXT_TIMEOUT="60",
        # litellm otherwise downloads its price list at import.
        LITELLM_LOCAL_MODEL_COST_MAP="true",
        AGENTA_API_KEY="process-key",
        AGENTA_SERVICES_CODE_SANDBOX_RUNNER="daytona",
        DAYTONA_API_URL=f"http://{SANDBOX_PROVIDER}/api",
        DAYTONA_API_KEY="provider-key",
        DAYTONA_SNAPSHOT="snapshot",
        DAYTONA_TARGET="eu",
        **settings,
    )
    done = subprocess.run(
        [sys.executable, str(SERVICE_RUN)],
        cwd=SERVICES_DIR,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    reports = [line for line in done.stdout.splitlines() if line.startswith("REPORT ")]
    assert done.returncode == 0 and reports, done.stdout[-6000:] + done.stderr[-6000:]
    return json.loads(reports[-1].removeprefix("REPORT ")) | {"log": done.stdout}


@pytest.mark.parametrize(
    ("internal", "settings"),
    [
        pytest.param(
            "http://127.0.0.1:{port}",
            {"AGENTA_API_URL": "https://agenta.example.com/api"},
            id="an address of its own",
        ),
        pytest.param(
            "http://localhost:{port}/api",
            {
                "AGENTA_API_URL": "https://agenta.example.com/api",
                "DOCKER_NETWORK_MODE": "bridge",
            },
            id="localhost, which the SDK rewrites",
        ),
        pytest.param(
            "http://localhost:{port}",
            {"AGENTA_API_URL": "http://localhost:1/api"},
            id="the host name of the public address",
        ),
    ],
)
def test_no_call_to_the_api_or_the_runner_uses_the_proxy(servers, internal, settings):
    api, runner, proxy = servers

    report = _run_service(
        api,
        runner,
        proxy,
        AGENTA_API_INTERNAL_URL=internal.format(port=api.port),
        **settings,
    )

    # Only the calls to the sandbox provider went through the proxy.
    assert {urlsplit(target).hostname for target in proxy.seen} == {SANDBOX_PROVIDER}

    for name in (
        "forwarded_turn",
        "agent_run",
        "subscription_status",
        "code_evaluator",
    ):
        assert report[name]["status"] == 200, (report[name], report["log"][-6000:])
    assert "forwarded" in report["forwarded_turn"]["body"]
    assert "connected" in report["subscription_status"]["body"]

    reached = {_api_path(target) for target in api.seen}
    assert set(API_ANSWERS) | {SESSION_STREAM} <= reached, report["log"][-6000:]
    assert set(runner.seen) == {"/health", "/run", "/subscription-status"}
    assert any("without_grants=true" in target for target in api.seen)
    # Two calls to routes that the run also reaches in another way.
    assert any("action=view_secret" in target for target in api.seen)
    assert report["project-login"] == "SubscriptionConnectionMissingError"


def test_the_same_run_uses_the_proxy_when_the_internal_address_is_the_public_one(
    servers,
):
    """The control: these calls do pass the proxy when nothing sets them apart from a call
    to a public address."""
    api, runner, proxy = servers
    public = f"http://127.0.0.1:{api.port}/api"

    _run_service(
        api,
        runner,
        proxy,
        AGENTA_API_URL=public,
        AGENTA_API_INTERNAL_URL=f"{public}/",
    )

    assert api.seen == []
    proxied = {_api_path(target) for target in proxy.seen}
    assert set(API_ANSWERS) | {SESSION_STREAM} <= proxied
