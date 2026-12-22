"""Startup validation for environment configuration helpers.

`AGENTA_SERVICES_INTERNAL_KEY` is not required at startup when services forwarding is
enabled: an unset or placeholder key logs a warning instead of stopping startup, while a
configured key is still honored by the direct exchange path.
"""

import json
import logging
import os
import subprocess
import sys
from uuid import uuid4

import pytest
from jwt import decode
from starlette.requests import Request

import oss.src.middlewares.auth as auth_module
import oss.src.utils.env as env_module
from oss.src.apis.fastapi.access import router as access_router_module
from oss.src.apis.fastapi.access.router import AccessRouter
from oss.src.core.access.context import reset_request_access, set_request_access
from oss.src.core.access.dtos import Decision, DecisionReason
from oss.src.middlewares.auth import SECRET_RESOLVE_GRANT
from oss.src.utils.context import (
    AuthContext,
    AuthScope,
    SecretCredentials,
    reset_auth_context,
    set_auth_context,
)
from oss.src.utils.env import env
from oss.src.utils.helpers import (
    validate_platform_runtime_key,
    validate_required_env_vars,
    validate_run_credential_deadline,
)
from oss.tests.pytest.utils.principals import envelope_for_claims, make_request_access


def _configure(monkeypatch, *, runtime_key):
    monkeypatch.setattr(env.agenta, "services_internal_key", runtime_key)


@pytest.mark.parametrize("runtime_key", [None, "", "   ", "replace-me"])
def test_deployments_without_a_runtime_key_warn_and_do_not_fail_startup(
    monkeypatch, caplog, runtime_key
):
    _configure(monkeypatch, runtime_key=runtime_key)
    monkeypatch.setattr(logging.getLogger("agenta_console"), "propagate", True)

    with caplog.at_level(logging.WARNING):
        validate_platform_runtime_key()

    warning_messages = [
        record.getMessage()
        for record in caplog.records
        if record.levelno == logging.WARNING
    ]
    assert any(
        "AGENTA_SERVICES_INTERNAL_KEY is unset or uses the placeholder" in message
        and "services forwarding" in message
        for message in warning_messages
    )


def test_a_configured_deployment_passes_validation_without_warning(monkeypatch, caplog):
    _configure(monkeypatch, runtime_key="a-real-runtime-key")
    monkeypatch.setattr(logging.getLogger("agenta_console"), "propagate", True)

    with caplog.at_level(logging.WARNING):
        validate_platform_runtime_key()

    warnings = [
        record for record in caplog.records if record.levelno == logging.WARNING
    ]
    assert warnings == []


@pytest.mark.asyncio
async def test_access_exchange_still_honors_a_configured_runtime_key(monkeypatch):
    secret_key = "unit-test-secret-key-with-32-bytes"
    runtime_key = "a-real-runtime-key"
    organization_id = uuid4()
    workspace_id = uuid4()
    project_id = uuid4()
    user_id = uuid4()

    monkeypatch.setattr(auth_module, "_SECRET_KEY", secret_key)
    _configure(monkeypatch, runtime_key=runtime_key)

    class _Access:
        async def check_request(self, **_kwargs):
            return Decision(allowed=True, reason=DecisionReason.ROLE)

    async def _allow_resource(**_kwargs):
        return True

    monkeypatch.setattr(access_router_module, "get_access_service", lambda: _Access())
    monkeypatch.setattr(access_router_module, "_check_resource_access", _allow_resource)

    request = Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/access/permissions/check",
            "headers": [(b"x-agenta-runtime-key", runtime_key.encode())],
            "query_string": b"",
            "scheme": "http",
            "server": ("testserver", 80),
            "root_path": "",
        }
    )
    request.state.token_grants = ()
    request.state.token_audience = None
    request.state.run_envelope = envelope_for_claims(
        user_id=user_id, project_id=project_id, organization_id=organization_id
    )
    access_token = set_request_access(
        make_request_access(
            envelope=request.state.run_envelope,
            credential_kind="bearer_session",
            acting_user_id=user_id,
        )
    )
    auth_token = set_auth_context(
        AuthContext(
            credentials=SecretCredentials(value="caller-token"),
            scope=AuthScope(
                organization_id=organization_id,
                workspace_id=workspace_id,
                project_id=project_id,
                user_id=user_id,
            ),
        )
    )
    try:
        response = await AccessRouter().check_permissions(
            request,
            action="run_service",
            scope_type=None,
            scope_id=None,
            resource_type="service",
            resource_id=None,
            without_grants=False,
            workflow_id=None,
            item_keys=None,
            session_id=None,
        )
    finally:
        reset_auth_context(auth_token)
        reset_request_access(access_token)

    body = json.loads(response.body)
    assert body["effect"] == "allow"
    assert body["credentials"].startswith("Secret ")
    claims = decode(
        jwt=body["credentials"][len("Secret ") :],
        key=secret_key,
        algorithms=["HS256"],
        options={"verify_exp": False, "verify_aud": False},
    )
    assert claims["grants"] == [SECRET_RESOLVE_GRANT]


def test_runtime_key_does_not_fall_back_to_the_admin_key(monkeypatch):
    monkeypatch.delenv("AGENTA_SERVICES_INTERNAL_KEY", raising=False)
    monkeypatch.setenv("AGENTA_AUTH_KEY", "administrator-key")

    assert env_module._services_internal_key_from_environment() is None


@pytest.mark.parametrize(
    ("configured", "expected"),
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("replace-me", None),
        ("  runtime-key  ", "runtime-key"),
    ],
)
def test_runtime_key_configuration_is_normalized(monkeypatch, configured, expected):
    if configured is None:
        monkeypatch.delenv("AGENTA_SERVICES_INTERNAL_KEY", raising=False)
    else:
        monkeypatch.setenv("AGENTA_SERVICES_INTERNAL_KEY", configured)

    assert env_module._services_internal_key_from_environment() == expected


def _configure_required_vars(
    monkeypatch,
    *,
    auth_key: str = "a-real-auth-key-32-bytes-long-00",
    crypt_key: str = "a-real-crypt-key-32-bytes-long-0",
):
    monkeypatch.setattr(env.agenta, "api_url", "http://localhost/api")
    monkeypatch.setattr(env.agenta, "auth_key", auth_key)
    monkeypatch.setattr(env.agenta, "crypt_key", crypt_key)
    monkeypatch.setattr(env.supertokens, "uri_core", "http://localhost:3567")
    monkeypatch.setattr(
        env.postgres, "uri_core", "postgresql+asyncpg://u:p@localhost/core"
    )
    monkeypatch.setattr(
        env.postgres, "uri_tracing", "postgresql+asyncpg://u:p@localhost/tracing"
    )
    monkeypatch.setattr(
        env.postgres, "uri_supertokens", "postgresql://u:p@localhost/st"
    )
    monkeypatch.setattr(env.alembic, "cfg_path_core", "/tmp/alembic_core.ini")
    monkeypatch.setattr(env.alembic, "cfg_path_tracing", "/tmp/alembic_tracing.ini")


@pytest.mark.parametrize("bad_key", ["", "   ", "replace-me", " replace-me "])
def test_validate_required_env_vars_rejects_unset_or_placeholder_auth_key(
    monkeypatch, bad_key
):
    _configure_required_vars(monkeypatch, auth_key=bad_key)

    with pytest.raises(RuntimeError, match="AGENTA_AUTH_KEY") as exc_info:
        validate_required_env_vars()

    assert "openssl rand -hex 32" in str(exc_info.value)


@pytest.mark.parametrize("bad_key", ["", "   ", "replace-me", " replace-me "])
def test_validate_required_env_vars_rejects_unset_or_placeholder_crypt_key(
    monkeypatch, bad_key
):
    _configure_required_vars(monkeypatch, crypt_key=bad_key)

    with pytest.raises(RuntimeError, match="AGENTA_CRYPT_KEY") as exc_info:
        validate_required_env_vars()

    assert "openssl rand -hex 32" in str(exc_info.value)


def test_validate_required_env_vars_reports_both_invalid_keys(monkeypatch):
    _configure_required_vars(monkeypatch, auth_key="replace-me", crypt_key="")

    with pytest.raises(RuntimeError) as exc_info:
        validate_required_env_vars()

    message = str(exc_info.value)
    assert "AGENTA_AUTH_KEY" in message
    assert "AGENTA_CRYPT_KEY" in message
    assert "openssl rand -hex 32" in message


def test_validate_required_env_vars_passes_with_real_keys(monkeypatch):
    _configure_required_vars(monkeypatch)

    validate_required_env_vars()


def test_unset_auth_and_crypt_keys_do_not_default_to_placeholder():
    clean_env = {
        key: value
        for key, value in os.environ.items()
        if key not in {"AGENTA_AUTH_KEY", "AGENTA_CRYPT_KEY"}
    }
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "from oss.src.utils.env import env; "
                "assert env.agenta.auth_key == '', repr(env.agenta.auth_key); "
                "assert env.agenta.crypt_key == '', repr(env.agenta.crypt_key)"
            ),
        ],
        env=clean_env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr or result.stdout


# --- the run credential deadline ---------------------------------------------------------


def test_the_default_deadline_is_above_the_default_runner_total_run_deadline(
    monkeypatch,
):
    monkeypatch.delenv("AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS", raising=False)
    monkeypatch.delenv("AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS", raising=False)
    deadline_seconds = env_module.RunCredentialConfig().deadline_seconds
    run_total_timeout_ms = env_module.RunnerConfig().run_total_timeout_ms
    assert deadline_seconds == 43200
    assert run_total_timeout_ms == 39_600_000

    monkeypatch.setattr(env.run_credential, "deadline_seconds", deadline_seconds)
    monkeypatch.setattr(env.runner, "run_total_timeout_ms", run_total_timeout_ms)
    validate_run_credential_deadline()


def test_the_deadline_setting_is_read_from_the_environment(monkeypatch):
    monkeypatch.setenv("AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS", "50000")
    monkeypatch.setenv("AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS", "7200000")

    assert env_module.RunCredentialConfig().deadline_seconds == 50000
    assert env_module.RunnerConfig().run_total_timeout_ms == 7_200_000


@pytest.mark.parametrize("value", ["0", "-1", "twelve"])
def test_a_deadline_that_is_not_a_positive_number_fails(monkeypatch, value):
    monkeypatch.setenv("AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS", value)

    with pytest.raises(ValueError, match="AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS"):
        env_module.RunCredentialConfig()


def test_a_deadline_below_the_runner_total_run_deadline_fails_startup(monkeypatch):
    monkeypatch.setattr(env.run_credential, "deadline_seconds", 3600)
    monkeypatch.setattr(env.runner, "run_total_timeout_ms", 3_600_001)

    with pytest.raises(RuntimeError) as raised:
        validate_run_credential_deadline()

    message = str(raised.value)
    assert "AGENTA_RUN_CREDENTIAL_DEADLINE_SECONDS (3600)" in message
    assert "AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS (3600001 ms)" in message
    # The smallest value that passes, rounded up to a whole second.
    assert "at least 3601" in message


def test_a_deadline_equal_to_the_runner_total_run_deadline_passes(monkeypatch):
    monkeypatch.setattr(env.run_credential, "deadline_seconds", 3600)
    monkeypatch.setattr(env.runner, "run_total_timeout_ms", 3_600_000)

    validate_run_credential_deadline()


def test_the_api_runs_the_deadline_check_before_it_serves():
    """The check stops a wrong setting only when startup calls it."""
    import ast
    from pathlib import Path

    routers = Path(__file__).resolve().parents[5] / "entrypoints" / "routers.py"
    lifespan = next(
        node
        for node in ast.walk(ast.parse(routers.read_text()))
        if isinstance(node, ast.AsyncFunctionDef) and node.name == "lifespan"
    )
    yield_line = min(
        node.lineno for node in ast.walk(lifespan) if isinstance(node, ast.Yield)
    )
    called_before_yield = {
        node.func.id
        for node in ast.walk(lifespan)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.lineno < yield_line
    }

    assert "validate_run_credential_deadline" in called_before_yield


def test_the_api_default_matches_the_runner_default(monkeypatch):
    """The API holds a copy of the runner's default total run deadline."""
    monkeypatch.delenv("AGENTA_RUNNER_RUN_TOTAL_TIMEOUT_MS", raising=False)
    import re
    from pathlib import Path

    run_limits = (
        Path(__file__).resolve().parents[6]
        / "services/runner/src/engines/sandbox_agent/run-limits.ts"
    )
    if not run_limits.exists():
        pytest.skip("The runner sources are not in this checkout.")
    match = re.search(
        r"DEFAULT_TOTAL_DEADLINE_MS = (\d+) \* 60 \* 60_000;", run_limits.read_text()
    )

    assert match is not None
    assert env_module.RunnerConfig().run_total_timeout_ms == (
        int(match.group(1)) * 60 * 60_000
    )
