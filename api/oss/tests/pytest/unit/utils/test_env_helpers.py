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

from oss.src.utils.env import env
from oss.src.utils.helpers import (
    validate_platform_runtime_key,
    validate_required_env_vars,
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

