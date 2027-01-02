"""`AGENTA_API_PROFILE` selects what one API process serves. `full` is the default. `agent`
leaves out the prompt management, evaluation, test set, billing and observability routes,
on the public and on the private port, and does not build their services."""

import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import pytest

from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment

# One worker runs these tests, so the two app processes start once.
_uses_apps = pytest.mark.xdist_group("api_profile")


_ADMIN_KEY = "unit-test-admin-key-0123456789abcdef"  # gitleaks:allow
_MAINTENANCE_KEY = "unit-test-maintenance-key-0123456789"  # gitleaks:allow


# The first path segment after any /admin, /preview and /simple prefix.
_DISABLED_DOMAINS = {
    "annotations",
    "applications",
    "billing",
    "environments",
    "evaluations",
    "evaluators",
    "invocations",
    "otlp",
    "queries",
    "queues",
    "spans",
    "testcases",
    "testsets",
    "traces",
    "tracing",
    "variants",
}
_DISABLED_PATHS = {
    "/ai/services/status",
    "/ai/services/tools/call",
    "/sessions/feedback/query",
}

_DISABLED_CLASSES = {
    "AnnotationsService",
    "ApplicationsService",
    "BillingRouter",
    "EvaluationsService",
    "EvaluatorsService",
    "InvocationsService",
    "QueriesService",
    "SimpleQueuesService",
    "TestcasesService",
    "TestsetsService",
    "TracingService",
    "WalletsService",
}
_KEPT_CLASSES = {
    "TracingRetentionService",
    "EnvironmentsService",
    "EventsService",
    "MountsService",
    "RecordsService",
    "SessionInteractionsService",
    "SessionTurnsService",
    "SessionsService",
    "WorkflowsService",
}

_PUBLIC_PROBES = (
    "/api/applications/query",
    "/api/preview/simple/applications/query",
    "/api/invocations/query",
    "/api/preview/invocations/query",
    "/api/billing/plans",
    "/api/sessions/feedback/query",
)
_PRIVATE_PROBES = (
    ("admin", "/admin/billing/plans/switch"),
    ("maintenance", "/admin/billing/usage/report"),
    ("maintenance", "/admin/evaluations/runs/refresh"),
)
_KEPT_PROBES = (
    ("maintenance", "/admin/spans/flush"),
    ("public", "/api/sessions/records/query"),
    ("public", "/api/workflows/query"),
    ("admin", "/admin/simple/accounts/"),
    ("maintenance", "/admin/triggers/schedules/refresh"),
    ("maintenance", "/admin/records/flush"),
)

# Each process prints what it serves and builds as one JSON line. The probes send the
# method TRACE, which no route accepts: a served path answers 405, an absent path answers
# 404, and no handler runs.
_SCRIPT = """
import gc
import json
import sys

from entrypoints.routers import app, private_app

from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient

import oss.src.middlewares.auth as auth
from oss.src.utils.env import env

probes = json.loads(sys.argv[1])
keys = {"admin": env.agenta.admin_key, "maintenance": env.agenta.maintenance_key}
check_credential = auth._check_authentication_token


async def accept_test_user(request):
    if request.headers.get("authorization") != "ApiKey test-user":
        return await check_credential(request)
    request.state.user_id = "00000000-0000-0000-0000-000000000001"


auth._check_authentication_token = accept_test_user


def routes(table):
    return sorted(
        {
            (method, context.path)
            for context in iter_route_contexts(table.routes)
            for method in context.methods or []
        }
    )


def client(port):
    return TestClient(
        app, base_url=f"http://testserver:{port}", raise_server_exceptions=False
    )


def probe(listener, path):
    if listener == "public":
        port, credential = 8000, "ApiKey test-user"
    else:
        port, credential = env.agenta.api.private_port, f"Access {keys[listener]}"
    headers = {"Authorization": credential}
    return client(port).request("TRACE", path, headers=headers).status_code


discovery = "/api/instance/operations"
found = client(8000).get(discovery, headers={"Authorization": "ApiKey test-user"})
print(json.dumps({
    "profile": env.agenta.api.profile,
    "public": routes(app),
    "admin": routes(private_app.admin_routes),
    "maintenance": routes(private_app.maintenance_routes),
    "classes": sorted({
        type(item).__name__
        for item in gc.get_objects()
        if str(type(item).__module__).startswith(("oss.src.", "ee.src."))
    }),
    "answers": {path: probe(listener, path) for listener, path in probes},
    "discovery": [found.status_code, found.json()],
    "discovery_without_credential": client(8000).get(discovery).status_code,
    "tags": [tag["name"] for tag in app.openapi()["tags"]],
    "schema_operations": sorted({
        operation["operationId"]
        for methods in app.openapi()["paths"].values()
        for operation in methods.values()
    }),
}))
"""


def _run(script: str, *args: str, **settings: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-c", script, *args],
        cwd=API_DIR,
        env={
            **profile_environment(),
            "AGENTA_ADMIN_KEY": _ADMIN_KEY,
            "AGENTA_MAINTENANCE_KEY": _MAINTENANCE_KEY,
            **settings,
        },
        capture_output=True,
        text=True,
        check=False,
        timeout=300,
    )


def _start_app(**settings: str) -> dict:
    probes = [("public", path) for path in _PUBLIC_PROBES]
    probes += [*_PRIVATE_PROBES, *_KEPT_PROBES]
    result = _run(_SCRIPT, json.dumps(probes), **settings)
    assert result.returncode == 0, result.stderr[-4000:]
    return json.loads(result.stdout.strip().splitlines()[-1])


@pytest.fixture(scope="module")
def apps() -> dict[str, dict]:
    with ThreadPoolExecutor() as pool:
        agent = pool.submit(_start_app, AGENTA_API_PROFILE="agent")
        default = pool.submit(_start_app)
        return {"agent": agent.result(), "default": default.result()}


def _is_disabled(path: str) -> bool:
    if path == "/admin/spans/flush":
        return False
    segments = [part for part in path.split("/") if part]
    while segments and segments[0] in ("admin", "preview", "simple"):
        segments.pop(0)
    return path in _DISABLED_PATHS or (
        bool(segments) and segments[0] in _DISABLED_DOMAINS
    )


@_uses_apps
def test_an_unset_profile_is_the_full_profile(apps):
    default = apps["default"]

    assert default["profile"] == "full"
    served = {
        segment
        for table in ("public", "admin", "maintenance")
        for _, path in default[table]
        if _is_disabled(path)
        for segment in path.split("/")
    }
    assert _DISABLED_DOMAINS <= served
    assert _DISABLED_PATHS <= {path for _, path in default["public"]}
    assert _DISABLED_CLASSES | _KEPT_CLASSES <= set(default["classes"])


def test_full_profile_registers_wallet_admission_without_cost_limits():
    full = _start_app(
        AGENTA_API_PROFILE="full",
        AGENTA_WALLETS_ENABLED="true",
        AGENTA_API_COST_LIMITS_ENABLED="false",
    )
    assert ["POST", "/wallets/sandboxes/admit"] in full["public"]


@_uses_apps
@pytest.mark.parametrize("table", ["public", "admin", "maintenance"])
def test_the_agent_profile_removes_only_the_disabled_routes(apps, table):
    full = {tuple(route) for route in apps["default"][table]}
    agent = {tuple(route) for route in apps["agent"][table]}

    assert sorted(route for route in agent if _is_disabled(route[1])) == []
    assert sorted(agent - full) == []
    missing = {route for route in full if not _is_disabled(route[1])} - agent
    assert sorted(missing) == []


@_uses_apps
def test_both_ports_answer_404_for_a_disabled_route(apps):
    disabled = {*_PUBLIC_PROBES, *(path for _, path in _PRIVATE_PROBES)}
    kept = {path for _, path in _KEPT_PROBES}

    assert apps["default"]["answers"] == dict.fromkeys(disabled | kept, 405)
    assert apps["agent"]["answers"] == {
        **dict.fromkeys(disabled, 404),
        **dict.fromkeys(kept, 405),
    }


@_uses_apps
def test_the_agent_profile_does_not_build_the_disabled_services(apps):
    built = set(apps["agent"]["classes"])

    assert sorted(_DISABLED_CLASSES & built) == []
    assert sorted(_KEPT_CLASSES - built) == []


@_uses_apps
@pytest.mark.parametrize("name", ["agent", "default"])
def test_discovery_lists_the_operations_of_the_public_schema(apps, name):
    status, body = apps[name]["discovery"]

    assert status == 200
    assert body == {
        "count": len(apps[name]["schema_operations"]),
        "operations": apps[name]["schema_operations"],
    }
    assert apps[name]["discovery_without_credential"] == 401


@_uses_apps
def test_discovery_names_what_each_profile_supports(apps):
    agent = set(apps["agent"]["discovery"][1]["operations"])
    full = set(apps["default"]["discovery"][1]["operations"])
    kept = {"query_records", "transition_interaction", "fetch_instance_operations"}
    disabled = {
        "query_session_feedback",
        "query_spans",
        "fetch_trace",
        "fetch_simple_application",
    }

    assert not {"Billing", "Applications", "Traces", "Evaluations", "Testsets"} & set(
        apps["agent"]["tags"]
    )
    assert kept <= agent
    assert not disabled & agent
    assert kept | disabled <= full


@pytest.mark.parametrize(
    ("settings", "message"),
    [
        (
            {"AGENTA_API_PROFILE": "agent", "AGENTA_WALLETS_ENABLED": "ture"},
            "AGENTA_API_PROFILE=agent cannot run with",
        ),
        ({"AGENTA_API_PROFILE": "agents"}, "input_value='agents'"),
        (
            {"AGENTA_API_PROFILE": "agent", "STRIPE_API_KEY": "unit-test"},
            "AGENTA_API_PROFILE=agent cannot run with",
        ),
        (
            {"AGENTA_API_PROFILE": "agent", "AGENTA_WALLETS_ENABLED": "true"},
            "AGENTA_API_PROFILE=agent cannot run with",
        ),
        (
            {"AGENTA_API_PROFILE": "agent", "AGENTA_API_COST_LIMITS_ENABLED": "true"},
            "AGENTA_API_PROFILE=agent cannot run with",
        ),
    ],
    ids=["invalid-wallet", "unknown", "stripe", "wallets", "cost-limits"],
)
def test_an_unsafe_setting_stops_the_start(settings, message):
    result = _run("import entrypoints.routers; print('STARTED')", **settings)

    assert result.returncode != 0
    assert "STARTED" not in result.stdout
    assert message in result.stderr, result.stderr[-4000:]


@pytest.mark.parametrize("profile", ["", "full"])
def test_the_full_profile_accepts_billing_wallets_and_cost_limits(profile):
    result = _run(
        "from oss.src.utils.env import env; print(env.agenta.api.profile)",
        AGENTA_API_PROFILE=profile,
        STRIPE_API_KEY="unit-test",
        AGENTA_WALLETS_ENABLED="true",
        AGENTA_API_COST_LIMITS_ENABLED="true",
    )

    assert result.returncode == 0, result.stderr[-4000:]
    assert result.stdout.strip().splitlines()[-1] == "full"
