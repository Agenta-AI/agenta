from unittest.mock import patch

import pytest

from agenta.sdk.workflows import handlers as hook_handlers
from agenta.sdk.workflows.handlers import (
    _validate_webhook_url,
)

_HOOK_ALLOW_INSECURE_ENV_VARS = (
    "AGENTA_INSECURE_EGRESS_ALLOWED",
    "AGENTA_SERVICES_HOOK_ALLOW_INSECURE",
    "AGENTA_WEBHOOKS_ALLOW_INSECURE",
    "AGENTA_WEBHOOK_ALLOW_INSECURE",
)


@pytest.fixture
def resolve_hook_allow_insecure(monkeypatch):
    def _resolve(env=None):
        for name in _HOOK_ALLOW_INSECURE_ENV_VARS:
            monkeypatch.delenv(name, raising=False)
        for name, value in (env or {}).items():
            monkeypatch.setenv(name, value)
        return hook_handlers._hook_policy()

    return _resolve


@pytest.mark.allow_insecure_env
def test_allow_insecure_defaults_false(resolve_hook_allow_insecure):
    assert resolve_hook_allow_insecure() is False


@pytest.mark.allow_insecure_env
def test_allow_insecure_canonical_env_var(resolve_hook_allow_insecure):
    assert (
        resolve_hook_allow_insecure({"AGENTA_INSECURE_EGRESS_ALLOWED": "true"}) is True
    )


@pytest.mark.allow_insecure_env
def test_allow_insecure_legacy_alias_still_honored(resolve_hook_allow_insecure):
    assert (
        resolve_hook_allow_insecure({"AGENTA_SERVICES_HOOK_ALLOW_INSECURE": "true"})
        is True
    )


@pytest.mark.allow_insecure_env
def test_allow_insecure_ignores_ambient_env(resolve_hook_allow_insecure, monkeypatch):
    # The ambient shell may export it (a loaded dev env file); resolution must still start clean.
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    assert resolve_hook_allow_insecure() is False


class TestValidateWebhookUrlSecureDefault:
    def test_blocked_loopback_ip_rejected_by_default(self):
        with pytest.raises(ValueError, match="blocked IP"):
            _validate_webhook_url("https://127.0.0.1/hook")

    def test_blocked_private_ip_rejected_by_default(self):
        with pytest.raises(ValueError, match="blocked IP"):
            _validate_webhook_url("https://10.0.0.1/hook")

    def test_blocked_localhost_hostname_rejected_by_default(self):
        with pytest.raises(ValueError, match="not allowed"):
            _validate_webhook_url("https://localhost/hook")

    def test_http_scheme_rejected_by_default(self):
        with pytest.raises(ValueError, match="https"):
            _validate_webhook_url("http://93.184.216.34/hook")

    def test_public_ip_accepted_and_returned_literally(self):
        assert _validate_webhook_url("https://93.184.216.34/hook") == "93.184.216.34"

    def test_hostname_resolving_to_private_ip_rejected(self):
        with patch(
            "agenta.sdk.utils.net.socket.getaddrinfo",
            return_value=[(None, None, None, None, ("192.168.1.100", 0))],
        ):
            with pytest.raises(ValueError, match="blocked IP"):
                _validate_webhook_url("https://internal.example.com/hook")

    def test_hostname_resolving_to_public_ip_returns_literal(self):
        with patch(
            "agenta.sdk.utils.net.socket.getaddrinfo",
            return_value=[(None, None, None, None, ("93.184.216.34", 0))],
        ):
            assert _validate_webhook_url("https://example.com/hook") == "93.184.216.34"


class TestValidateWebhookUrlInsecureMode:
    def test_private_ip_allowed_when_insecure(self):
        with patch.dict("os.environ", AGENTA_INSECURE_EGRESS_ALLOWED="true"):
            assert _validate_webhook_url("http://127.0.0.1/hook") == "127.0.0.1"
