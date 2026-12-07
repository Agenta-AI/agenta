"""Tests for the edit permission on code evaluator runs.

Covers all three services entry points (`/code/v0/invoke`,
`/auto_custom_code_run/v0/invoke`, and `/invoke`), pinned vs unpinned references,
request-body revisions, fail-closed behavior when auth is enabled without a
permission checker, and bounded handler unwrapping.
"""

from __future__ import annotations

import os
import subprocess
import sys
from functools import partial
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import agenta as ag
from agenta.sdk.contexts.routing import RoutingContext, routing_context_manager
from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.contexts.tracing import TracingContext, tracing_context_manager
from agenta.sdk.decorators.routing import (
    apply_invoke_prelude,
    create_app,
    get_request_tracing_context,
    handle_invoke_failure,
    handle_invoke_success,
    route,
)
from agenta.sdk.decorators.running import invoke_workflow, workflow
from agenta.sdk.engines.running.errors import CodeExecutionPermissionV0Error
from agenta.sdk.engines.running.handlers import (
    auto_custom_code_run_v0,
    auto_exact_match_v0,
    code_v0,
)
from agenta.sdk.middlewares.routing import auth as auth_module
from agenta.sdk.middlewares.running import resolver as resolver_module
from agenta.sdk.middlewares.running import vault as vault_module
from agenta.sdk.middlewares.running.resolver import (
    ResolverMiddleware,
    _is_code_execution_handler,
)
from agenta.sdk.models.workflows import WorkflowInvokeRequest, WorkflowRequestData
from agenta.sdk.utils.cache import TTLLRUCache

HARMLESS_CODE_V2 = "def evaluate(inputs, outputs, trace):\n    return 0.75\n"


def _build_services_test_app() -> FastAPI:
    """Mirror `services/entrypoints/main.py` mounts for the three code entry points."""
    root = FastAPI()

    code_app = create_app()
    route("/", app=code_app)(workflow(uri="agenta:custom:code:v0")(code_v0))
    root.mount("/code/v0", code_app)

    legacy_code_app = create_app()
    route("/", app=legacy_code_app)(
        workflow(uri="agenta:builtin:auto_custom_code_run:v0")(auto_custom_code_run_v0)
    )
    root.mount("/auto_custom_code_run/v0", legacy_code_app)

    exact_match_app = create_app()
    route("/", app=exact_match_app)(
        workflow(uri="agenta:builtin:auto_exact_match:v0")(auto_exact_match_v0)
    )
    root.mount("/auto_exact_match/v0", exact_match_app)

    dispatch_app = create_app()

    @dispatch_app.post("/invoke")
    async def services_invoke(req: Request, request: WorkflowInvokeRequest):
        credentials = req.state.auth.get("credentials")
        apply_invoke_prelude(req, request)
        try:
            with tracing_context_manager(get_request_tracing_context(req)):
                response = await invoke_workflow(
                    request=request,
                    credentials=credentials,
                )
            return await handle_invoke_success(req, response)
        except Exception as exception:
            return await handle_invoke_failure(exception)

    root.mount("/", dispatch_app)
    return root


class _FakePlatform:
    """Simulates the API permission check and evaluator revision retrieval endpoints."""

    def __init__(
        self,
        *,
        allowed_actions: Dict[str, set[str]],
        stored_revisions: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> None:
        self.allowed_actions = allowed_actions
        self.stored_revisions = stored_revisions or {}
        self.permission_checks: List[Dict[str, Any]] = []
        self.retrieve_calls: List[Dict[str, Any]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/api/access/permissions/check"):
            auth_header = request.headers.get("authorization", "")
            action = request.url.params.get("action", "")
            self.permission_checks.append(
                {
                    "authorization": auth_header,
                    "action": action,
                    "resource_type": request.url.params.get("resource_type"),
                }
            )
            allowed = action in self.allowed_actions.get(auth_header, set())
            if allowed:
                return httpx.Response(
                    200,
                    json={
                        "effect": "allow",
                        "credentials": f"Secret token-for-{auth_header}",
                    },
                )
            return httpx.Response(403, json={"detail": "Forbidden"})

        if path.endswith("/evaluators/revisions/retrieve") or path.endswith(
            "/workflows/revisions/retrieve"
        ):
            body = request.read()
            import json

            parsed = json.loads(body.decode("utf-8"))
            self.retrieve_calls.append({"path": path, "body": parsed})

            rev_key = (
                "evaluator_revision"
                if path.endswith("/evaluators/revisions/retrieve")
                else "workflow_revision"
            )
            rev_ref = parsed.get("evaluator_revision_ref") or parsed.get(
                "workflow_revision_ref"
            )
            eval_ref = parsed.get("evaluator_ref") or parsed.get("workflow_ref")

            lookup_id = None
            if isinstance(rev_ref, dict):
                lookup_id = (
                    rev_ref.get("id") or rev_ref.get("version") or rev_ref.get("slug")
                )
            elif isinstance(eval_ref, dict):
                lookup_id = eval_ref.get("id") or eval_ref.get("slug")

            revision_data = self.stored_revisions.get(str(lookup_id))
            if revision_data is None:
                return httpx.Response(200, json={rev_key: None})

            return httpx.Response(
                200,
                json={
                    rev_key: {"data": revision_data},
                    "retrieval_info": {"references": {}},
                },
            )

        return httpx.Response(404, json={"detail": f"Unhandled path: {path}"})


@pytest.fixture
def services_harness(monkeypatch):
    """Wire a TestClient over the real services routes + real AuthMiddleware."""
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", False)
    monkeypatch.setattr(auth_module, "_cache", TTLLRUCache())
    monkeypatch.setattr(
        vault_module, "get_secrets", AsyncMock(return_value=([], [], []))
    )
    monkeypatch.setattr(ag.DEFAULT_AGENTA_SINGLETON_INSTANCE, "host", "http://api.test")

    fake_async_api = MagicMock()
    fake_async_api._client_wrapper._base_url = "http://api.test/api"
    monkeypatch.setattr(ag, "async_api", fake_async_api)

    # Provide an offline no-op tracer so `@instrument()` on real handlers runs cleanly.
    span = MagicMock()
    span.is_recording.return_value = False
    span.get_span_context.return_value = MagicMock(trace_id=0, span_id=0)
    fake_tracing = MagicMock()
    fake_tracing.get_current_span.return_value = span
    fake_tracing.redact = None
    fake_tracer = MagicMock()
    fake_tracer.start_as_current_span.return_value.__enter__ = MagicMock(
        return_value=span
    )
    fake_tracer.start_as_current_span.return_value.__exit__ = MagicMock(
        return_value=None
    )
    monkeypatch.setattr(ag, "tracing", fake_tracing)
    monkeypatch.setattr(ag, "tracer", fake_tracer)

    platform = _FakePlatform(
        allowed_actions={
            "ApiKey viewer-key": {"run_service"},
            "ApiKey editor-key": {"run_service", "edit_evaluators"},
        },
        stored_revisions={
            "01900000-0000-7000-8000-000000000001": {
                "uri": "agenta:custom:code:v0",
                "script": HARMLESS_CODE_V2,
                "runtime": "python",
            },
            "2": {
                "uri": "agenta:custom:code:v0",
                "script": HARMLESS_CODE_V2,
                "runtime": "python",
            },
            "01900000-0000-7000-8000-000000000002": {
                "uri": "agenta:builtin:auto_custom_code_run:v0",
                "parameters": {
                    "code": HARMLESS_CODE_V2,
                    "version": "2",
                    "runtime": "python",
                },
            },
            "stored-code-eval": {
                "uri": "agenta:custom:code:v0",
                "script": HARMLESS_CODE_V2,
                "runtime": "python",
            },
            "stored-legacy-code-eval": {
                "uri": "agenta:builtin:auto_custom_code_run:v0",
                "parameters": {
                    "code": HARMLESS_CODE_V2,
                    "version": "2",
                    "runtime": "python",
                },
            },
            "latest": {
                "uri": "agenta:custom:code:v0",
                "script": HARMLESS_CODE_V2,
                "runtime": "python",
            },
            "rev-slug-only": {
                "uri": "agenta:custom:code:v0",
                "script": HARMLESS_CODE_V2,
                "runtime": "python",
            },
        },
    )

    real_async_client = httpx.AsyncClient
    transport = httpx.MockTransport(platform.handler)

    def _client_factory(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        kwargs.setdefault("transport", transport)
        return real_async_client(*args, **kwargs)

    monkeypatch.setattr(auth_module.httpx, "AsyncClient", _client_factory)
    monkeypatch.setattr(resolver_module.httpx, "AsyncClient", _client_factory)

    app = _build_services_test_app()
    client = TestClient(app)
    return client, platform


# ---------------------------------------------------------------------------
# 1. Viewer sending inline code to each of the three routes -> 403
# ---------------------------------------------------------------------------


def test_viewer_inline_code_on_code_v0_route_returns_403(services_harness):
    client, _platform = services_harness
    with patch(
        "agenta.sdk.engines.running.handlers.run_code_safely",
        new_callable=AsyncMock,
    ) as mock_run:
        resp = client.post(
            "/code/v0/invoke",
            headers={"Authorization": "ApiKey viewer-key"},
            json={
                "data": {
                    "parameters": {"code": HARMLESS_CODE_V2},
                    "inputs": {},
                    "outputs": "hello",
                }
            },
        )

    assert resp.status_code == 403
    assert (
        "You need permission to edit evaluators to run custom evaluator code."
        in resp.text
    )
    mock_run.assert_not_awaited()


def test_viewer_inline_code_on_auto_custom_code_run_v0_route_returns_403(
    services_harness,
):
    client, _platform = services_harness
    with patch(
        "agenta.sdk.engines.running.handlers.run_code_safely",
        new_callable=AsyncMock,
    ) as mock_run:
        resp = client.post(
            "/auto_custom_code_run/v0/invoke",
            headers={"Authorization": "ApiKey viewer-key"},
            json={
                "data": {
                    "parameters": {"code": HARMLESS_CODE_V2, "version": "2"},
                    "inputs": {},
                    "outputs": "hello",
                }
            },
        )

    assert resp.status_code == 403
    mock_run.assert_not_awaited()


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(
            {
                "data": {
                    "revision": {"data": {"uri": "agenta:custom:code:v0"}},
                    "parameters": {"code": HARMLESS_CODE_V2},
                    "inputs": {},
                    "outputs": "hello",
                }
            },
            id="invoke-code-v0-parameters-code",
        ),
        pytest.param(
            {
                "data": {
                    "revision": {
                        "data": {"uri": "agenta:builtin:auto_custom_code_run:v0"}
                    },
                    "parameters": {"code": HARMLESS_CODE_V2, "version": "2"},
                    "inputs": {},
                    "outputs": "hello",
                }
            },
            id="invoke-auto-custom-code-run-parameters-code",
        ),
    ],
)
def test_viewer_inline_code_on_invoke_route_returns_403(services_harness, payload):
    client, _platform = services_harness
    with patch(
        "agenta.sdk.engines.running.handlers.run_code_safely",
        new_callable=AsyncMock,
    ) as mock_run:
        resp = client.post(
            "/invoke",
            headers={"Authorization": "ApiKey viewer-key"},
            json=payload,
        )

    assert resp.status_code == 403
    mock_run.assert_not_awaited()


# ---------------------------------------------------------------------------
# 2. Viewer sending request-body revision with `script` -> 403
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/code/v0/invoke", "/invoke"])
def test_viewer_request_body_revision_script_returns_403(services_harness, path):
    client, _platform = services_harness
    with patch(
        "agenta.sdk.engines.running.handlers.run_code_safely",
        new_callable=AsyncMock,
    ) as mock_run:
        resp = client.post(
            path,
            headers={"Authorization": "ApiKey viewer-key"},
            json={
                # Even pairing a pinned reference with a request-body revision must be refused.
                "references": {
                    "evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"}
                },
                "data": {
                    "revision": {
                        "data": {
                            "uri": "agenta:custom:code:v0",
                            "script": HARMLESS_CODE_V2,
                        }
                    },
                    "inputs": {},
                    "outputs": "hello",
                },
            },
        )

    assert resp.status_code == 403
    mock_run.assert_not_awaited()


# ---------------------------------------------------------------------------
# 3. Viewer running a stored evaluator by pinned revision reference -> 200
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "path, references",
    [
        pytest.param(
            "/code/v0/invoke",
            {"evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"}},
            id="code-v0-pinned-id",
        ),
        pytest.param(
            "/code/v0/invoke",
            {
                "evaluator": {"slug": "stored-code-eval"},
                "evaluator_revision": {"version": "2"},
            },
            id="code-v0-pinned-version",
        ),
        pytest.param(
            "/auto_custom_code_run/v0/invoke",
            {"evaluator_revision": {"id": "01900000-0000-7000-8000-000000000002"}},
            id="auto-custom-code-run-pinned-id",
        ),
        pytest.param(
            "/invoke",
            {"evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"}},
            id="invoke-code-v0-pinned-id",
        ),
        pytest.param(
            "/invoke",
            {"evaluator_revision": {"id": "01900000-0000-7000-8000-000000000002"}},
            id="invoke-auto-custom-code-run-pinned-id",
        ),
    ],
)
def test_viewer_stored_evaluator_by_pinned_reference_works(
    services_harness, path, references
):
    client, platform = services_harness
    resp = client.post(
        path,
        headers={"Authorization": "ApiKey viewer-key"},
        json={
            "references": references,
            "data": {"inputs": {}, "outputs": "hello"},
        },
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["data"]["outputs"]["score"] == pytest.approx(0.75)
    assert body["data"]["outputs"]["success"] is True
    # Pinned stored code only needs `run_service`, never `edit_evaluators`.
    actions = [c["action"] for c in platform.permission_checks]
    assert "run_service" in actions
    assert "edit_evaluators" not in actions


# ---------------------------------------------------------------------------
# 4. Viewer using an unpinned (evaluator-only / latest) reference -> 403
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "path, references",
    [
        pytest.param(
            "/code/v0/invoke",
            {"evaluator": {"slug": "stored-code-eval"}},
            id="code-v0-evaluator-only-slug",
        ),
        pytest.param(
            "/auto_custom_code_run/v0/invoke",
            {"evaluator": {"slug": "stored-legacy-code-eval"}},
            id="auto-custom-code-run-evaluator-only-slug",
        ),
        pytest.param(
            "/invoke",
            {"evaluator": {"slug": "stored-code-eval"}},
            id="invoke-evaluator-only-slug",
        ),
        pytest.param(
            "/invoke",
            {
                "evaluator": {"slug": "stored-code-eval"},
                "evaluator_revision": {"version": "latest"},
            },
            id="invoke-evaluator-revision-version-latest",
        ),
        pytest.param(
            "/invoke",
            {
                "evaluator": {"slug": "stored-code-eval"},
                "evaluator_revision": {"slug": "rev-slug-only"},
            },
            id="invoke-evaluator-revision-slug-only",
        ),
    ],
)
def test_viewer_unpinned_reference_to_stored_code_returns_403(
    services_harness, path, references
):
    client, _platform = services_harness
    with patch(
        "agenta.sdk.engines.running.handlers.run_code_safely",
        new_callable=AsyncMock,
    ) as mock_run:
        resp = client.post(
            path,
            headers={"Authorization": "ApiKey viewer-key"},
            json={
                "references": references,
                "data": {"inputs": {}, "outputs": "hello"},
            },
        )

    assert resp.status_code == 403
    mock_run.assert_not_awaited()


# ---------------------------------------------------------------------------
# 5. Editor sending inline code works on all three routes -> 200
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "path, payload",
    [
        pytest.param(
            "/code/v0/invoke",
            {
                "data": {
                    "parameters": {"code": HARMLESS_CODE_V2},
                    "inputs": {},
                    "outputs": "hello",
                }
            },
            id="editor-code-v0-parameters-code",
        ),
        pytest.param(
            "/code/v0/invoke",
            {
                "data": {
                    "revision": {
                        "data": {
                            "uri": "agenta:custom:code:v0",
                            "script": HARMLESS_CODE_V2,
                        }
                    },
                    "inputs": {},
                    "outputs": "hello",
                }
            },
            id="editor-code-v0-revision-script",
        ),
        pytest.param(
            "/auto_custom_code_run/v0/invoke",
            {
                "data": {
                    "parameters": {"code": HARMLESS_CODE_V2, "version": "2"},
                    "inputs": {},
                    "outputs": "hello",
                }
            },
            id="editor-auto-custom-code-run-parameters-code",
        ),
        pytest.param(
            "/invoke",
            {
                "data": {
                    "revision": {
                        "data": {
                            "uri": "agenta:custom:code:v0",
                            "script": HARMLESS_CODE_V2,
                        }
                    },
                    "inputs": {},
                    "outputs": "hello",
                }
            },
            id="editor-invoke-revision-script",
        ),
    ],
)
def test_editor_inline_code_works(services_harness, path, payload):
    client, platform = services_harness
    resp = client.post(
        path,
        headers={"Authorization": "ApiKey editor-key"},
        json=payload,
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["data"]["outputs"]["score"] == pytest.approx(0.75)
    assert body["data"]["outputs"]["success"] is True
    actions = [c["action"] for c in platform.permission_checks]
    assert "edit_evaluators" in actions


def test_edit_permission_is_checked_again_after_a_role_change(
    services_harness, monkeypatch
):
    monkeypatch.setattr(auth_module, "_CACHE_ENABLED", True)
    client, platform = services_harness
    payload = {
        "data": {
            "parameters": {"code": HARMLESS_CODE_V2},
            "inputs": {},
            "outputs": "hello",
        }
    }
    headers = {"Authorization": "ApiKey editor-key"}

    first = client.post("/code/v0/invoke", headers=headers, json=payload)
    assert first.status_code == 200, first.text

    # The member becomes a Viewer: the next inline run is refused at once.
    platform.allowed_actions["ApiKey editor-key"] = {"run_service"}
    with patch(
        "agenta.sdk.engines.running.handlers.run_code_safely",
        new_callable=AsyncMock,
    ) as mock_run:
        second = client.post("/code/v0/invoke", headers=headers, json=payload)

    assert second.status_code == 403, second.text
    mock_run.assert_not_awaited()


@pytest.mark.parametrize(
    "references",
    [
        pytest.param(
            {
                "application": {},
                "evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"},
                "environment": {"slug": "production"},
            },
            id="unused-pin-with-environment",
        ),
        pytest.param(
            {
                "evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"},
                "environment": {"slug": "production"},
            },
            id="pin-with-environment",
        ),
        pytest.param(
            {
                "application": {"slug": "stored-code-eval"},
                "evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"},
            },
            id="pin-in-unused-family",
        ),
    ],
)
def test_pin_that_does_not_drive_the_lookup_does_not_exempt(references):
    assert resolver_module._retrieval_used_a_pinned_revision(references) is False


def test_pin_that_drives_the_lookup_exempts():
    assert (
        resolver_module._retrieval_used_a_pinned_revision(
            {"evaluator_revision": {"id": "01900000-0000-7000-8000-000000000001"}}
        )
        is True
    )
    assert (
        resolver_module._retrieval_used_a_pinned_revision(
            {"evaluator": {"slug": "e"}, "evaluator_revision": {"version": "2"}}
        )
        is True
    )


# ---------------------------------------------------------------------------
# 6. Viewer keeps RUN_SERVICE for non-code workflows
# ---------------------------------------------------------------------------


def test_viewer_can_still_run_non_code_workflow(services_harness):
    client, platform = services_harness
    resp = client.post(
        "/auto_exact_match/v0/invoke",
        headers={"Authorization": "ApiKey viewer-key"},
        json={
            "data": {
                "parameters": {"correct_answer_key": "correct_answer"},
                "inputs": {"correct_answer": "hello"},
                "outputs": "hello",
            }
        },
    )

    assert resp.status_code == 200, resp.text
    actions = [c["action"] for c in platform.permission_checks]
    assert "run_service" in actions
    assert "edit_evaluators" not in actions


# ---------------------------------------------------------------------------
# 7. Fail closed when auth is enabled and permission checker is missing/broken
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_auth_enabled_without_permission_checker_fails_closed(monkeypatch):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth_module, "_SERVES_REQUESTS", True)

    request = WorkflowInvokeRequest(
        data=WorkflowRequestData(
            revision={
                "data": {
                    "uri": "agenta:custom:code:v0",
                    "script": HARMLESS_CODE_V2,
                }
            },
            inputs={},
            outputs="hello",
        )
    )
    mw = ResolverMiddleware()
    call_next = AsyncMock(return_value="should-not-run")

    with (
        routing_context_manager(RoutingContext()),
        running_context_manager(RunningContext()),
        tracing_context_manager(TracingContext()),
    ):
        with pytest.raises(CodeExecutionPermissionV0Error) as exc_info:
            await mw(request, call_next)

    assert exc_info.value.code == 403
    call_next.assert_not_awaited()


@pytest.mark.asyncio
async def test_auth_enabled_with_failing_permission_checker_fails_closed(monkeypatch):
    monkeypatch.setattr(auth_module, "_AUTH_ENABLED", True)

    async def _broken_checker(_action: str) -> bool:
        raise RuntimeError("permission service unreachable")

    request = WorkflowInvokeRequest(
        data=WorkflowRequestData(
            revision={"data": {"uri": "agenta:builtin:auto_custom_code_run:v0"}},
            parameters={"code": HARMLESS_CODE_V2, "version": "2"},
            inputs={},
            outputs="hello",
        )
    )
    mw = ResolverMiddleware()
    call_next = AsyncMock(return_value="should-not-run")

    with (
        routing_context_manager(RoutingContext(check_permission=_broken_checker)),
        running_context_manager(RunningContext()),
        tracing_context_manager(TracingContext()),
    ):
        with pytest.raises(CodeExecutionPermissionV0Error) as exc_info:
            await mw(request, call_next)

    assert exc_info.value.code == 403
    call_next.assert_not_awaited()


_LOCAL_SDK_SCRIPT = """
import asyncio
import agenta
from agenta.sdk.engines.running.handlers import code_v0
from agenta.sdk.middlewares.routing import auth
from agenta.sdk.middlewares.running.resolver import _enforce_code_execution_permission

assert auth._AUTH_ENABLED
assert not auth._SERVES_REQUESTS
asyncio.run(
    _enforce_code_execution_permission(
        handler=code_v0,
        uri="agenta:custom:code:v0",
        hydrated_from_pinned_reference=False,
    )
)
print("ok")
"""


def test_local_sdk_run_without_a_server_runs_code():
    # A script that imports the SDK and runs an evaluation serves no requests: there
    # is no caller to check, so the code evaluator runs on the user's own machine.
    # A fresh process, because `import agenta` must not mark it as a server.
    env = {k: v for k, v in os.environ.items() if not k.startswith("AGENTA_SERVICE")}
    result = subprocess.run(
        [sys.executable, "-c", _LOCAL_SDK_SCRIPT],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().endswith("ok")


def test_a_served_request_marks_the_process_as_a_server(services_harness, monkeypatch):
    monkeypatch.setattr(auth_module, "_SERVES_REQUESTS", False)
    client, _platform = services_harness

    client.get("/code/v0/inspect", headers={"Authorization": "ApiKey viewer-key"})

    assert auth_module._SERVES_REQUESTS is True


# ---------------------------------------------------------------------------
# 8. Bounded handler unwrap against dynamic mocks and cycles
# ---------------------------------------------------------------------------


def test_bounded_handler_unwrap_terminates_on_mocks_and_cycles():
    # Dynamic MagicMock fabricates a new MagicMock on every `__wrapped__` access.
    assert _is_code_execution_handler(MagicMock()) is False

    # Self-cycle and 2-node cycle on `__wrapped__`.
    def a():
        return None

    def b():
        return None

    a.__wrapped__ = b  # type: ignore[attr-defined]
    b.__wrapped__ = a  # type: ignore[attr-defined]
    assert _is_code_execution_handler(a) is False

    # Deep partial chain.
    def _noop() -> None:
        return None

    deep: Any = _noop
    for _ in range(50):
        deep = partial(deep)
    assert _is_code_execution_handler(deep) is False

    # Wrapped code_v0 is still detected through Workflow/wraps/partial layers.
    wrapped = workflow(uri="agenta:custom:code:v0")(code_v0)
    assert _is_code_execution_handler(wrapped) is True
    assert _is_code_execution_handler(partial(auto_custom_code_run_v0)) is True
