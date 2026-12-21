"""Startup validation for a misconfiguration the runtime cannot report itself.

A deployment using write-only secrets needs a platform runtime key, or runs cannot read
the secrets they were authorized to use. That failure surfaces as advice about provider
keys, which is right for a standalone run and useless here, so it has to be said at boot.
"""

import os
import subprocess
import sys

import pytest
import oss.src.utils.env as env_module
import oss.src.utils.helpers as helpers_module

from oss.src.utils.env import env
from oss.src.utils.helpers import (
    validate_platform_runtime_key,
    validate_private_port_keys,
    validate_required_env_vars,
    validate_run_credential_deadline,
)


def _configure(monkeypatch, *, runtime_key):
    monkeypatch.setattr(env.agenta, "services_internal_key", runtime_key)


@pytest.mark.parametrize("runtime_key", ["", "replace-me"])
def test_deployments_without_a_runtime_key_fail_startup(monkeypatch, runtime_key):
    _configure(monkeypatch, runtime_key=runtime_key)

    with pytest.raises(RuntimeError, match="AGENTA_SERVICES_INTERNAL_KEY"):
        validate_platform_runtime_key()


def test_a_configured_deployment_passes_validation(monkeypatch):
    _configure(monkeypatch, runtime_key="a-real-runtime-key")

    validate_platform_runtime_key()


def test_the_validation_does_not_depend_on_a_feature_gate(monkeypatch):
    _configure(monkeypatch, runtime_key="")

    with pytest.raises(RuntimeError, match="AGENTA_SERVICES_INTERNAL_KEY"):
        validate_platform_runtime_key()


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


# THE KEYS OF THE PRIVATE PORT --------------------------------------------------

_ADMIN_KEY = "admin-key-0123456789abcdef0123456789"  # gitleaks:allow
_MAINTENANCE_KEY = "maintenance-key-0123456789abcdef0123"  # gitleaks:allow
_OTHER_KEYS = {
    "AGENTA_AUTH_KEY": (env.agenta, "auth_key"),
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
