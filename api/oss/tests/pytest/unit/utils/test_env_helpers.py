"""Startup validation for environment configuration helpers.

`AGENTA_SERVICES_INTERNAL_KEY` is not required at startup when services forwarding is
enabled: an unset or placeholder key logs a warning instead of stopping startup, while a
configured key is still honored by the direct exchange path.
"""

import json
import logging
import os
import re
import signal
import subprocess
import sys
import time
import traceback
from contextlib import suppress
from pathlib import Path
from uuid import uuid4

import pytest
from jwt import decode
from starlette.requests import Request

import oss.src.utils.helpers as helpers_module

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
    validate_private_port_keys,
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

    monkeypatch.setattr(auth_module, "_SECRET_TOKEN_KEY", secret_key)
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
    monkeypatch.setenv("AGENTA_ADMIN_KEY", "administrator-key")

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
    auth_key: str = "",
    crypt_key: str = "a-real-crypt-key-32-bytes-long-0",
):
    monkeypatch.setattr(env.agenta, "api_url", "http://localhost/api")
    monkeypatch.setattr(env.agenta, "auth_key", auth_key)
    monkeypatch.setattr(env.agenta, "crypt_key", crypt_key)
    monkeypatch.setattr(env.agenta, "secret_token_key", _SECRET_TOKEN_KEY)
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


_OLD_KEY = "old-auth-key-0123456789abcdef01234567"  # gitleaks:allow
_NEW_KEYS = {
    "AGENTA_ADMIN_KEY": "admin_key",
    "AGENTA_MAINTENANCE_KEY": "maintenance_key",
    "AGENTA_SECRET_TOKEN_KEY": "secret_token_key",
}


@pytest.mark.parametrize("old_key", [_OLD_KEY, f" {_OLD_KEY}\n", "replace-me", "x"])
def test_startup_refuses_a_leftover_auth_key(monkeypatch, old_key):
    _configure_required_vars(monkeypatch, auth_key=old_key)

    with pytest.raises(RuntimeError, match="AGENTA_AUTH_KEY is set") as exc_info:
        validate_required_env_vars()

    message = str(exc_info.value)
    assert "Remove it" in message
    assert "private port" in message
    assert "AGENTA_ADMIN_KEY or AGENTA_MAINTENANCE_KEY" in message
    assert "must not keep the value" not in message
    assert _OLD_KEY not in message


@pytest.mark.parametrize("reused", [["AGENTA_ADMIN_KEY"], list(_NEW_KEYS)])
def test_the_leftover_auth_key_message_names_each_new_key_with_its_value(
    monkeypatch, reused
):
    _configure_required_vars(monkeypatch, auth_key=_OLD_KEY)
    for name in reused:
        monkeypatch.setattr(env.agenta, _NEW_KEYS[name], _OLD_KEY)

    with pytest.raises(RuntimeError) as exc_info:
        validate_required_env_vars()

    message = str(exc_info.value)
    assert f"{' and '.join(reused)} must not keep the value" in message
    assert "openssl rand -hex 32" in message
    assert _OLD_KEY not in message


def test_the_leftover_auth_key_message_never_asks_for_a_new_crypt_key(monkeypatch):
    # A new value there makes the stored secrets unreadable.
    _configure_required_vars(monkeypatch, auth_key=_OLD_KEY, crypt_key=_OLD_KEY)

    with pytest.raises(RuntimeError) as exc_info:
        validate_required_env_vars()

    assert "AGENTA_CRYPT_KEY" not in str(exc_info.value)


@pytest.mark.parametrize("empty", ["", "   "])
def test_an_empty_auth_key_does_not_stop_the_start(monkeypatch, empty):
    _configure_required_vars(monkeypatch, auth_key=empty)

    validate_required_env_vars()


@pytest.mark.parametrize("bad_key", ["", "   ", "replace-me", " replace-me "])
def test_validate_required_env_vars_rejects_unset_or_placeholder_crypt_key(
    monkeypatch, bad_key
):
    _configure_required_vars(monkeypatch, crypt_key=bad_key)

    with pytest.raises(RuntimeError, match="AGENTA_CRYPT_KEY") as exc_info:
        validate_required_env_vars()

    assert "openssl rand -hex 32" in str(exc_info.value)


def test_validate_required_env_vars_passes_with_real_keys(monkeypatch):
    _configure_required_vars(monkeypatch)

    validate_required_env_vars()


@pytest.mark.parametrize(
    "value",
    [
        None,
        "",
        "http://services:8080",
        "http://agenta-services:80/",
        "https://services.example.com/base",
        "http://10.0.0.5:8080",
        "http://[fd00::5]:8080",
        # The public address counts as unset, so it is not checked.
        "localhost/services/",
    ],
)
def test_a_good_services_internal_url_starts(monkeypatch, value):
    _configure_required_vars(monkeypatch)
    monkeypatch.setattr(env.agenta, "services_url", "localhost/services")
    monkeypatch.setattr(env.agenta, "services_internal_url", value)

    validate_required_env_vars()


@pytest.mark.parametrize(
    ("value", "rule"),
    [
        ("http://user:marker@services:8080", "a user name or a password"),
        ("http://marker@services:8080", "a user name or a password"),
        ("http://services:8080?token=marker", "a query"),
        ("http://services:8080/marker?", "a query"),
        ("http://services:8080#marker", "a fragment"),
        ("ftp://services:8080/marker", "http:// or https://"),
        ("services:8080/marker", "http:// or https://"),
        ("/", "http:// or https://"),
        ("http://:8080/marker", "must contain a host"),
        ("http://ser vices/marker", "a valid host"),
        ("http://services\\marker", "a valid host"),
        ("http://services:marker", "is not a valid URL"),
        ("http://user:marker@services:port", "is not a valid URL"),
        ("http://services:80\n80/marker", "is not a valid URL"),
        ("http://services:99999/marker", "a port between 1 and 65535"),
    ],
)
def test_a_bad_services_internal_url_stops_the_start(monkeypatch, caplog, value, rule):
    _configure_required_vars(monkeypatch)
    monkeypatch.setattr(env.agenta, "services_internal_url", value)

    with caplog.at_level(logging.DEBUG), pytest.raises(RuntimeError) as raised:
        validate_required_env_vars()

    message = str(raised.value)
    assert "AGENTA_SERVICES_INTERNAL_URL" in message
    assert rule in message
    shown = "".join(traceback.format_exception(raised.value)) + caplog.text
    assert "marker" not in shown.replace(__file__, "")
    assert raised.value.__context__ is None


@pytest.mark.parametrize(
    ("configured", "expected"),
    [(None, None), ("", None), ("  ", None), (" http://a:1 ", "http://a:1")],
)
def test_an_empty_services_internal_url_counts_as_unset(configured, expected):
    child_env = {
        key: value
        for key, value in os.environ.items()
        if key != "AGENTA_SERVICES_INTERNAL_URL"
    }
    if configured is not None:
        child_env["AGENTA_SERVICES_INTERNAL_URL"] = configured

    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from oss.src.utils.env import env; "
            "print(repr(env.agenta.services_internal_url))",
        ],
        env=child_env,
        capture_output=True,
        text=True,
        check=True,
    )

    assert result.stdout.strip().splitlines()[-1] == repr(expected)


def test_unset_crypt_key_does_not_default_to_placeholder():
    clean_env = {
        key: value for key, value in os.environ.items() if key != "AGENTA_CRYPT_KEY"
    }
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "from oss.src.utils.env import env; "
                "assert env.agenta.crypt_key == '', repr(env.agenta.crypt_key)"
            ),
        ],
        env=clean_env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr or result.stdout


# THE SECRET TOKEN KEY ----------------------------------------------------------

_SECRET_TOKEN_KEY = "secret-token-key-0123456789abcdef0123"  # gitleaks:allow


def test_startup_passes_with_a_strong_secret_token_key(monkeypatch):
    _configure_required_vars(monkeypatch)
    monkeypatch.setattr(env.agenta, "secret_token_key", _SECRET_TOKEN_KEY)

    validate_required_env_vars()


@pytest.mark.parametrize(
    ("bad_key", "problem"),
    [
        ("replace-me", "must not use the placeholder"),
        (" replace-me ", "must not use the placeholder"),
        ("", "it is required"),
        ("   ", "it is required"),
        (f" {_SECRET_TOKEN_KEY}", "must not start or end with white space"),
        (f"{_SECRET_TOKEN_KEY}\n", "must not start or end with white space"),
        ("k" * 31, "must have at least 32 characters"),
    ],
)
def test_startup_refuses_a_weak_secret_token_key(monkeypatch, bad_key, problem):
    _configure_required_vars(monkeypatch)
    monkeypatch.setattr(env.agenta, "secret_token_key", bad_key)

    with pytest.raises(RuntimeError) as exc_info:
        validate_required_env_vars()

    message = str(exc_info.value)
    assert "AGENTA_SECRET_TOKEN_KEY" in message
    assert problem in message
    assert "openssl rand -hex 32" in message


@pytest.mark.parametrize(
    ("config", "field", "name"),
    [
        (env.agenta, "crypt_key", "AGENTA_CRYPT_KEY"),
        (env.agenta, "services_internal_key", "AGENTA_SERVICES_INTERNAL_KEY"),
        (env.runner, "token", "AGENTA_RUNNER_TOKEN"),
        (env.agenta, "admin_key", "AGENTA_ADMIN_KEY"),
        (env.agenta, "maintenance_key", "AGENTA_MAINTENANCE_KEY"),
        (env.store, "access_key", "AGENTA_STORE_ACCESS_KEY"),
        (env.store, "secret_key", "AGENTA_STORE_SECRET_KEY"),
        (env.store, "signing_key", "AGENTA_STORE_SIGNING_KEY"),
        (env.supertokens, "api_key", "SUPERTOKENS_API_KEY"),
    ],
)
def test_startup_refuses_a_secret_token_key_that_reuses_another_key(
    monkeypatch, config, field, name
):
    _configure_required_vars(monkeypatch)
    monkeypatch.setattr(env.agenta, "secret_token_key", _SECRET_TOKEN_KEY)
    monkeypatch.setattr(config, field, _SECRET_TOKEN_KEY)

    with pytest.raises(RuntimeError) as exc_info:
        validate_required_env_vars()

    assert f"must not have the value of {name}" in str(exc_info.value)
    assert _SECRET_TOKEN_KEY not in str(exc_info.value)


def test_a_worker_without_the_private_port_keys_passes(monkeypatch):
    _configure_required_vars(monkeypatch)
    monkeypatch.setattr(env.agenta, "secret_token_key", _SECRET_TOKEN_KEY)
    monkeypatch.setattr(env.agenta, "admin_key", "")
    monkeypatch.setattr(env.agenta, "maintenance_key", "")
    monkeypatch.setattr(env.agenta, "services_internal_key", None)

    validate_required_env_vars()


_API_ROOT = Path(__file__).resolve().parents[5]
_ENTRYPOINTS = {
    "api": [
        *("-m", "gunicorn", "entrypoints.routers:app", "--bind", "127.0.0.1:0"),
        *("--worker-class", "entrypoints.uvicorn_worker.DrainingUvicornWorker"),
    ],
    "worker_streams": ["-m", "entrypoints.worker_streams"],
    "worker_queues": ["-m", "entrypoints.worker_queues"],
}


def test_the_api_and_both_workers_stop_at_start_with_a_leftover_auth_key(tmp_path):
    """Starts the three real processes, together because the imports take most of the
    time. Nothing listens on port 1, so a process that goes on past the check fails with
    another error, or runs until the time limit."""
    # The import of the API reads the migration folders. alembic.ini names their path in
    # the container.
    for chain in ("core", "tracing"):
        folder = _API_ROOT / "oss/databases/postgres/migrations" / chain
        (tmp_path / f"{chain}.ini").write_text(
            f"[alembic]\nscript_location = {folder}\n"
        )
    database = "postgresql+asyncpg://nobody@127.0.0.1:1/none"
    clean_env = {
        "PATH": os.environ["PATH"],
        "HOME": str(tmp_path),
        "AGENTA_AUTH_KEY": _OLD_KEY,
        "AGENTA_TELEMETRY_ENABLED": "false",
        "ALEMBIC_CFG_PATH_CORE": str(tmp_path / "core.ini"),
        "ALEMBIC_CFG_PATH_TRACING": str(tmp_path / "tracing.ini"),
        "POSTGRES_URI_CORE": database,
        "POSTGRES_URI_TRACING": database,
        "REDIS_URI_VOLATILE": "redis://127.0.0.1:1/0",
        "REDIS_URI_DURABLE": "redis://127.0.0.1:1/0",
        # The import of the API checks this key.
        "SUPERTOKENS_API_KEY": "supertokens-key-of-the-test",
    }
    processes = {}
    try:
        for name, arguments in _ENTRYPOINTS.items():
            with (tmp_path / name).open("w") as output:
                processes[name] = subprocess.Popen(
                    [sys.executable, *arguments],
                    cwd=_API_ROOT,
                    env=clean_env,
                    stdout=output,
                    stderr=subprocess.STDOUT,
                    start_new_session=True,
                )
        deadline = time.monotonic() + 120
        for name, process in processes.items():
            code = process.wait(timeout=max(0, deadline - time.monotonic()))
            output = (tmp_path / name).read_text()
            errors = re.findall(r"^ *([\w.]+(?:Error|Exception)\b.*)$", output, re.M)
            assert code != 0, name
            assert errors, f"{name}: {output[-2000:]}"
            # The last error, so nothing ran after the refusal.
            assert errors[-1].startswith("RuntimeError: AGENTA_AUTH_KEY is set"), (
                f"{name}: {errors[-1]}"
            )
            assert _OLD_KEY not in output, name
    finally:
        for process in processes.values():
            # The group, because gunicorn has a worker process of its own.
            with suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGKILL)
            process.wait()


# THE KEYS OF THE PRIVATE PORT --------------------------------------------------

_ADMIN_KEY = "admin-key-0123456789abcdef0123456789"  # gitleaks:allow
_MAINTENANCE_KEY = "maintenance-key-0123456789abcdef0123"  # gitleaks:allow
_OTHER_KEYS = {
    "AGENTA_CRYPT_KEY": (env.agenta, "crypt_key"),
    "AGENTA_SERVICES_INTERNAL_KEY": (env.agenta, "services_internal_key"),
    "AGENTA_RUNNER_TOKEN": (env.runner, "token"),
}


def _configure_private_port_keys(
    monkeypatch,
    *,
    admin_key: str = _ADMIN_KEY,
    maintenance_key: str = _MAINTENANCE_KEY,
    on_public_port: bool = False,
    test_stack: bool = False,
    stripe_key: str | None = None,
):
    monkeypatch.setattr(env.agenta, "admin_key", admin_key)
    monkeypatch.setattr(env.agenta, "maintenance_key", maintenance_key)
    for index, (config, field) in enumerate(_OTHER_KEYS.values()):
        monkeypatch.setattr(config, field, f"another-key-{index}-0123456789abcdef0123")
    monkeypatch.setattr(
        env.agenta.api, "private_routes_on_public_port_enabled", on_public_port
    )
    monkeypatch.setattr(env.agenta.api, "test_stack_enabled", test_stack)
    monkeypatch.setattr(env.stripe, "api_key", stripe_key)


def test_private_port_keys_pass_with_two_strong_distinct_values(monkeypatch):
    _configure_private_port_keys(monkeypatch)

    validate_private_port_keys()


def test_private_port_keys_pass_when_the_optional_keys_are_unset(monkeypatch):
    _configure_private_port_keys(monkeypatch)
    monkeypatch.setattr(env.agenta, "services_internal_key", None)
    monkeypatch.setattr(env.runner, "token", None)

    validate_private_port_keys()


@pytest.mark.parametrize("field", ["admin_key", "maintenance_key"])
@pytest.mark.parametrize("bad_key", ["", "   ", "replace-me", " replace-me "])
def test_private_port_key_must_be_set(monkeypatch, field, bad_key):
    _configure_private_port_keys(monkeypatch, **{field: bad_key})

    with pytest.raises(RuntimeError, match=f"AGENTA_{field.upper()} is required"):
        validate_private_port_keys()


@pytest.mark.parametrize("field", ["admin_key", "maintenance_key"])
def test_private_port_key_must_have_32_characters(monkeypatch, field):
    _configure_private_port_keys(monkeypatch, **{field: "k" * 31})

    with pytest.raises(
        RuntimeError, match=f"AGENTA_{field.upper()} must have at least 32"
    ):
        validate_private_port_keys()

    _configure_private_port_keys(monkeypatch, **{field: "k" * 32})
    validate_private_port_keys()


@pytest.mark.parametrize("field", ["admin_key", "maintenance_key"])
@pytest.mark.parametrize("padding", [(" ", ""), ("", " "), ("", "\n"), ("\t", "")])
def test_private_port_key_must_not_have_surrounding_white_space(
    monkeypatch, field, padding
):
    _configure_private_port_keys(
        monkeypatch, **{field: f"{padding[0]}{'k' * 40}{padding[1]}"}
    )

    with pytest.raises(
        RuntimeError, match=f"AGENTA_{field.upper()} must not start or end with"
    ):
        validate_private_port_keys()


def test_private_port_keys_must_differ_from_each_other(monkeypatch):
    _configure_private_port_keys(
        monkeypatch, admin_key=_ADMIN_KEY, maintenance_key=_ADMIN_KEY
    )

    with pytest.raises(RuntimeError, match="must be different values"):
        validate_private_port_keys()


@pytest.mark.parametrize("field", ["admin_key", "maintenance_key"])
@pytest.mark.parametrize("other_name", list(_OTHER_KEYS))
def test_private_port_key_must_not_reuse_another_key(monkeypatch, field, other_name):
    _configure_private_port_keys(monkeypatch)
    config, other_field = _OTHER_KEYS[other_name]
    reused = getattr(env.agenta, field)
    monkeypatch.setattr(config, other_field, reused)

    with pytest.raises(RuntimeError) as exc_info:
        validate_private_port_keys()

    message = str(exc_info.value)
    assert f"AGENTA_{field.upper()} must not have the value of {other_name}" in message
    assert reused not in message
    assert "openssl rand -hex 32" in message


def test_public_private_routes_require_test_stack_marker(monkeypatch):
    _configure_private_port_keys(monkeypatch, on_public_port=True)
    with pytest.raises(RuntimeError) as error:
        validate_private_port_keys()
    assert (
        "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED is for test stacks only "
        "and needs AGENTA_TEST_STACK_ENABLED=true."
    ) in str(error.value)


@pytest.mark.parametrize("stripe_key", ["sk_live_abc", "rk_live_abc"])
def test_private_routes_on_the_public_port_are_refused_with_a_live_stripe_key(
    monkeypatch, stripe_key
):
    _configure_private_port_keys(
        monkeypatch, on_public_port=True, test_stack=True, stripe_key=stripe_key
    )

    with pytest.raises(RuntimeError, match="STRIPE_API_KEY is a live key"):
        validate_private_port_keys()


@pytest.mark.parametrize(
    ("on_public_port", "stripe_key"),
    [(True, None), (True, ""), (True, "sk_test_abc"), (False, "sk_live_abc")],
)
def test_private_routes_on_the_public_port_are_allowed_otherwise(
    monkeypatch, on_public_port, stripe_key
):
    _configure_private_port_keys(
        monkeypatch,
        on_public_port=on_public_port,
        test_stack=on_public_port,
        stripe_key=stripe_key,
    )
    warnings = []
    monkeypatch.setattr(
        helpers_module.log, "warning", lambda message: warnings.append(message)
    )

    validate_private_port_keys()

    # The start log says so whenever the setting is on.
    assert len(warnings) == (1 if on_public_port else 0)


def test_private_port_settings_are_read_from_the_environment():
    script = (
        "from oss.src.utils.env import env; "
        "print([env.agenta.admin_key, env.agenta.maintenance_key, "
        "env.agenta.api.private_port, "
        "env.agenta.api.private_routes_on_public_port_enabled, env.agenta.api.test_stack_enabled])"
    )

    def _read(extra):
        clean_env = {
            key: value
            for key, value in os.environ.items()
            if not key.startswith("AGENTA_")
        }
        result = subprocess.run(
            [sys.executable, "-c", script],
            env={**clean_env, **extra},
            capture_output=True,
            text=True,
            check=True,
        )
        return result.stdout.strip().splitlines()[-1]

    assert _read({}) == "['', '', 8001, False, False]"
    assert (
        _read(
            {
                "AGENTA_ADMIN_KEY": "a",
                "AGENTA_MAINTENANCE_KEY": "m",
                "AGENTA_API_PRIVATE_PORT": "9001",
                "AGENTA_TEST_STACK_ENABLED": "true",
                "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED": "true",
            }
        )
        == "['a', 'm', 9001, True, True]"
    )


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


def _configure_bundled_store(monkeypatch, **overrides):
    _configure_required_vars(monkeypatch)
    values = {
        "signing_key": "a-signing-key",
        "access_key": "an-access-key",
        "secret_key": "a-secret-key",
        "jwt_private_key": "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----",
    }
    values.update(overrides)
    for name, value in values.items():
        monkeypatch.setattr(env.store, name, value)


@pytest.mark.parametrize(
    "field, setting, bad_value",
    [
        (field, setting, bad_value)
        for field, setting in (
            ("access_key", "AGENTA_STORE_ACCESS_KEY"),
            ("secret_key", "AGENTA_STORE_SECRET_KEY"),
        )
        for bad_value in (None, "", "replace-me")
    ]
    + [
        ("jwt_private_key", "AGENTA_STORE_JWT_PRIVATE_KEY", None),
        ("jwt_private_key", "AGENTA_STORE_JWT_PRIVATE_KEY", "  "),
    ],
)
def test_bundled_store_refuses_missing_or_placeholder_keys(
    monkeypatch, field, setting, bad_value
):
    _configure_bundled_store(monkeypatch, **{field: bad_value})

    with pytest.raises(RuntimeError, match=setting):
        validate_required_env_vars()


def test_bundled_store_refuses_a_placeholder_signing_key(monkeypatch):
    _configure_bundled_store(monkeypatch, signing_key="replace-me")

    with pytest.raises(RuntimeError, match="AGENTA_STORE_SIGNING_KEY"):
        validate_required_env_vars()


def test_bundled_store_with_its_own_keys_passes(monkeypatch):
    _configure_bundled_store(monkeypatch)

    validate_required_env_vars()


def test_a_remote_store_needs_no_web_identity_key(monkeypatch):
    _configure_bundled_store(
        monkeypatch, signing_key=None, jwt_private_key=None, access_key="replace-me"
    )

    validate_required_env_vars()
