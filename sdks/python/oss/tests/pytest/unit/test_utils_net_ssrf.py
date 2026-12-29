"""Unit tests for agenta/sdk/utils/net.py — validate_endpoint_url.

Mirrors api/oss/src/core/webhooks/utils.py's test suite; pure function, no network
required (literal-IP cases plus a monkeypatched socket.getaddrinfo for hostnames).
"""

import socket

import pytest

from agenta.sdk.litellm.egress import litellm_egress
from agenta.sdk.utils import net


@pytest.mark.parametrize(
    "url",
    [
        "",
        "ftp://example.com/hook",
        "//example.com/hook",
        "https://",
        "https:///path",
        "https://user:pass@example.com/hook",
    ],
)
def test_format_errors_always_rejected(url, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    with pytest.raises(ValueError):
        net.validate_endpoint_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "http://93.184.216.34/v1",
        "https://localhost/v1",
        "https://127.0.0.1/v1",
        "https://10.0.0.1/v1",
        "https://172.16.0.1/v1",
        "https://192.168.1.1/v1",
        "https://169.254.0.1/v1",
    ],
)
def test_secure_mode_rejects_private_and_insecure_urls(url, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    with pytest.raises(ValueError):
        net.validate_endpoint_url(url)


def test_secure_mode_accepts_public_ip(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    assert net.validate_endpoint_url("https://93.184.216.34/v1") == "93.184.216.34"


def test_hostname_resolving_to_private_ip_is_rejected(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        net.socket,
        "getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("10.0.0.5", 0))],
    )
    with pytest.raises(ValueError, match="blocked IP"):
        net.validate_endpoint_url("https://internal.example.com/v1")


def test_hostname_resolving_to_public_ip_is_accepted(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        net.socket,
        "getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("93.184.216.34", 0))],
    )
    assert (
        net.validate_endpoint_url("https://gateway.example.com/v1") == "93.184.216.34"
    )


def test_unresolvable_hostname_raises(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        net.socket,
        "getaddrinfo",
        lambda *a, **kw: (_ for _ in ()).throw(
            socket.gaierror("Name or service not known")
        ),
    )
    with pytest.raises(ValueError, match="could not be resolved"):
        net.validate_endpoint_url("https://this-does-not-exist.invalid/v1")


_EGRESS_ENV_VARS = (
    "AGENTA_INSECURE_EGRESS_ALLOWED",
    "AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE",
    "AGENTA_WEBHOOKS_ALLOW_INSECURE",
    "AGENTA_WEBHOOK_ALLOW_INSECURE",
)


@pytest.fixture
def resolve_allow_insecure(monkeypatch):
    def _resolve(env=None):
        for name in _EGRESS_ENV_VARS:
            monkeypatch.delenv(name, raising=False)
        for name, value in (env or {}).items():
            monkeypatch.setenv(name, value)
        return net.insecure_egress_allowed()

    return _resolve


@pytest.mark.allow_insecure_env
def test_allow_insecure_defaults_false(resolve_allow_insecure):
    assert resolve_allow_insecure() is False


@pytest.mark.allow_insecure_env
def test_allow_insecure_canonical_env_var(resolve_allow_insecure):
    assert resolve_allow_insecure({"AGENTA_INSECURE_EGRESS_ALLOWED": "true"}) is True


@pytest.mark.allow_insecure_env
def test_only_model_calls_honor_custom_provider_alias(resolve_allow_insecure):
    assert not resolve_allow_insecure({"AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE": "true"})
    assert net.custom_provider_egress_allowed()
    with litellm_egress():
        assert net.insecure_egress_allowed()
    assert not net.insecure_egress_allowed()


@pytest.mark.allow_insecure_env
def test_allow_insecure_ignores_ambient_env(resolve_allow_insecure, monkeypatch):
    # The ambient shell may export it (a loaded dev env file); resolution must still start clean.
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    assert resolve_allow_insecure() is False


@pytest.mark.parametrize(
    "host", ["127.1", "foo.localhost.", "metadata.google.internal."]
)
def test_blocked_name_precedes_lookup(host, monkeypatch):
    monkeypatch.setattr(
        socket, "getaddrinfo", lambda *_: pytest.fail("unexpected lookup")
    )
    with pytest.raises(ValueError, match="URL hostname is not allowed"):
        net.checked_host_addresses(host)


def test_setting_changes_between_calls(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    assert net.checked_host_addresses("127.0.0.1") == ["127.0.0.1"]
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    with pytest.raises(ValueError, match="blocked IP"):
        net.checked_host_addresses("127.0.0.1")


@pytest.mark.allow_insecure_env
def test_first_nonempty_setting_wins(resolve_allow_insecure):
    settings = {
        "AGENTA_INSECURE_EGRESS_ALLOWED": "",
        "AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE": "false",
        "AGENTA_WEBHOOKS_ALLOW_INSECURE": "YES",
        "AGENTA_WEBHOOK_ALLOW_INSECURE": "false",
    }
    assert resolve_allow_insecure(settings)
    assert not net.custom_provider_egress_allowed()
    settings["AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE"] = ""
    assert resolve_allow_insecure(settings)
    assert net.custom_provider_egress_allowed()
    settings["AGENTA_INSECURE_EGRESS_ALLOWED"] = "false"
    settings["AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE"] = "true"
    assert not resolve_allow_insecure(settings)
    assert not net.custom_provider_egress_allowed()


@pytest.mark.parametrize(
    "host, expected",
    [
        ("localhost﹒", "localhost"),
        ("localhost․", "localhost"),
        ("127.0.0.⒈", "127.0.0.1"),
        ("bücher.example﹒", "xn--bcher-kva.example"),
        ("example㏂", "examplea.m"),
        ("example㏇", "exampleco"),
        ("example㏘", "examplep.m"),
    ],
)
def test_normalize_host_removes_one_idna_root_dot(host, expected):
    assert net.normalize_host(host) == expected
