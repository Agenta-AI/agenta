"""Unit tests for core/webhooks/utils.py — validate_webhook_url.

Pure function, no network required for IP-based cases.
DNS-dependent cases use a monkeypatched socket.getaddrinfo.
"""

import httpx
import pytest
from agenta.sdk.utils.net import insecure_egress_allowed, tenant_egress
from oss.src.core.webhooks.delivery import send_webhook_request

from oss.src.core.webhooks.utils import (
    is_internal_ip,
    resolve_validated_ip,
    resolve_validated_webhook_ip,
    validate_url_format_and_literal_ip,
    validate_webhook_url,
)


# ---------------------------------------------------------------------------
# Format errors — always rejected regardless of AGENTA_WEBHOOK_ALLOW_INSECURE
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "",
        "ftp://example.com/hook",
        "//example.com/hook",
        "https://",
        "https:///path",
        "https://user:pass@example.com/hook",
        "https://:pass@example.com/hook",
    ],
)
def test_format_errors_always_rejected(url, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    with pytest.raises(ValueError):
        validate_webhook_url(url)


# ---------------------------------------------------------------------------
# Secure mode (AGENTA_WEBHOOK_ALLOW_INSECURE=False)
# Tests use literal IP addresses so no DNS lookup is required.
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        # http not allowed when insecure is off
        "http://93.184.216.34/hook",
        # localhost hostnames
        "https://localhost/hook",
        "https://localhost.localdomain/hook",
        # loopback
        "https://127.0.0.1/hook",
        "https://127.0.0.2/hook",
        # RFC-1918 private ranges
        "https://10.0.0.1/hook",
        "https://172.16.0.1/hook",
        "https://192.168.1.1/hook",
        # link-local
        "https://169.254.0.1/hook",
    ],
)
def test_secure_mode_rejects_private_and_insecure_urls(url, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    with pytest.raises(ValueError):
        validate_webhook_url(url)


@pytest.mark.parametrize(
    "validate", [resolve_validated_ip, validate_url_format_and_literal_ip]
)
@pytest.mark.parametrize(
    "host, error",
    [
        ("127。0。0。1", "blocked IP range"),
        ("127.0.0.1.", "blocked IP range"),
        ("ｍetadata.google.internal", "hostname is not allowed"),
    ],
)
def test_normalized_hosts_rejected_before_dns(validate, host, error, monkeypatch):
    monkeypatch.setattr(
        "socket.getaddrinfo", lambda *_: pytest.fail("unexpected lookup")
    )
    with pytest.raises(ValueError, match=error):
        validate(f"https://{host}/hook", allow_insecure=False)


def test_secure_mode_accepts_public_ip(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    # 93.184.216.34 is example.com — a routable, non-private address
    validate_webhook_url("https://93.184.216.34/hook")


# ---------------------------------------------------------------------------
# Insecure mode (AGENTA_WEBHOOK_ALLOW_INSECURE=True)
# Allows http, localhost, and private IPs (dev/test environments).
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost/hook",
        "https://localhost/hook",
        "http://127.0.0.1/hook",
        "https://192.168.1.1/hook",
        "https://10.0.0.1/hook",
    ],
)
def test_insecure_mode_allows_local_urls(url, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    # Should not raise
    validate_webhook_url(url)


# ---------------------------------------------------------------------------
# Hostname DNS path — monkeypatched getaddrinfo, no real network needed
# ---------------------------------------------------------------------------


def test_unresolvable_hostname_raises(monkeypatch):
    import socket

    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: (_ for _ in ()).throw(
            socket.gaierror("Name or service not known")
        ),
    )
    with pytest.raises(ValueError, match="could not be resolved"):
        validate_webhook_url("https://this-does-not-exist.invalid/hook")


def test_hostname_resolving_to_private_ip_is_rejected(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("192.168.1.100", 0))],
    )
    with pytest.raises(ValueError, match="blocked IP"):
        validate_webhook_url("https://internal.example.com/hook")


def test_hostname_resolving_to_public_ip_is_accepted(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("93.184.216.34", 0))],
    )
    # Should not raise
    validate_webhook_url("https://example.com/hook")


# ---------------------------------------------------------------------------
# resolve_validated_webhook_ip — same validation, plus the literal IP to pin
# ---------------------------------------------------------------------------


def test_resolve_returns_the_literal_ip_for_a_hostname(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("93.184.216.34", 0))],
    )
    assert resolve_validated_webhook_ip("https://example.com/hook") == "93.184.216.34"


def test_resolve_returns_the_ip_itself_for_an_ip_literal_url(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    assert resolve_validated_webhook_ip("https://93.184.216.34/hook") == "93.184.216.34"


def test_resolve_rejects_blocked_ip_before_pinning(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *a, **kw: [(None, None, None, None, ("10.0.0.5", 0))],
    )
    with pytest.raises(ValueError, match="blocked IP"):
        resolve_validated_webhook_ip("https://internal.example.com/hook")


# ---------------------------------------------------------------------------
# Both validation paths use the current setting.


def test_webhook_setting_changes_per_call(monkeypatch):
    from oss.src.utils.env import WebhooksConfig

    url = "https://10.0.0.5/hook"
    monkeypatch.delenv("AGENTA_WEBHOOKS_ALLOW_INSECURE", raising=False)
    monkeypatch.delenv("AGENTA_WEBHOOK_ALLOW_INSECURE", raising=False)
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "")
    for name, value, expected in [
        ("AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE", "true", False),
        ("AGENTA_WEBHOOK_ALLOW_INSECURE", "yes", True),
        ("AGENTA_WEBHOOKS_ALLOW_INSECURE", "false", False),
        ("AGENTA_WEBHOOKS_ALLOW_INSECURE", "", True),
        ("AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE", "false", True),
        ("AGENTA_INSECURE_EGRESS_ALLOWED", "false", False),
        ("AGENTA_INSECURE_EGRESS_ALLOWED", "true", True),
    ]:
        monkeypatch.setenv(name, value)
        assert WebhooksConfig().allow_insecure is expected
        for check in (resolve_validated_webhook_ip, validate_url_format_and_literal_ip):
            if expected:
                check(url)
            else:
                with pytest.raises(ValueError, match="blocked IP"):
                    check(url)


@pytest.mark.parametrize("allowed", [True, False])
async def test_delivery_uses_webhook_policy_even_inside_another_policy(
    monkeypatch, allowed
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "")
    monkeypatch.setenv("AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE", str(not allowed))
    monkeypatch.setenv("AGENTA_WEBHOOKS_ALLOW_INSECURE", str(allowed))
    url = "https://10.0.0.5/hook"

    async def send(self, request, **kwargs):
        assert insecure_egress_allowed() is allowed
        return httpx.Response(200)

    monkeypatch.setattr(httpx.AsyncClient, "send", send)
    with tenant_egress(policy=lambda: not allowed):
        if allowed:
            resolve_validated_webhook_ip(url)
        else:
            with pytest.raises(ValueError, match="blocked IP"):
                resolve_validated_webhook_ip(url)
        await send_webhook_request(url=url, payload_json="{}", headers={})


# is_internal_ip — classifies IPs strictly even when allow_insecure is True
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "ip_str",
    [
        "127.0.0.1",
        "::1",
        "0.0.0.0",
        "::",
        "10.0.0.1",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "169.254.170.2",
        "fe80::1",
        "fd00:ec2::254",
        "100.64.0.1",
        "100.100.100.200",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:100.64.0.1",
        "not-an-ip",
        "",
    ],
)
def test_is_internal_ip_true_for_non_public_and_invalid_even_in_permissive_mode(
    ip_str, monkeypatch
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    assert is_internal_ip(ip_str) is True


@pytest.mark.parametrize(
    "ip_str",
    [
        "93.184.216.34",
        "1.1.1.1",
        "8.8.8.8",
        "2606:2800:220:1:248:1893:25c8:1946",
        "::ffff:93.184.216.34",
    ],
)
def test_is_internal_ip_false_for_public_ips(ip_str):
    assert is_internal_ip(ip_str) is False
