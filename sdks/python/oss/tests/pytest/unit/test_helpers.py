"""
Tests for sdks/python/agenta/sdk/utils/helpers.py
"""

import pytest
from agenta.sdk.utils.helpers import parse_url, strip_trailing_api_segment


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        # (url, expected)
        ("http://api:8000", "http://api:8000"),
        ("http://api:8000/api", "http://api:8000"),
        ("http://agenta-api:8000", "http://agenta-api:8000"),
        ("http://agenta-api:8000/api", "http://agenta-api:8000"),
        ("https://cloud.agenta.ai/api", "https://cloud.agenta.ai"),
        ("http://localhost:8000/api/", "http://localhost:8000"),
        ("http://api:8000/api/otlp/v1/traces", "http://api:8000/api/otlp/v1/traces"),
        ("http://api:8000/v1/api", "http://api:8000/v1"),
        ("http://example.com", "http://example.com"),
        # Query strings and fragments are DROPPED: callers use the result as a
        # string-concatenation base, so a preserved query would swallow any
        # appended path into the query string instead of being a real segment.
        ("http://example.com/api?x=1", "http://example.com"),
        ("https://cloud.agenta.ai?tenant=x", "https://cloud.agenta.ai"),
        ("http://api:8000/api?tenant=x#frag", "http://api:8000"),
    ],
)
def test_strip_trailing_api_segment(url, expected):
    assert strip_trailing_api_segment(url) == expected


def test_parse_url_schemeless_localhost_bridge_mode(monkeypatch):
    """Verify schemeless localhost in bridge mode rewrites to host.docker.internal."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert parse_url("localhost:8080/api") == "http://host.docker.internal:8080/api"


def test_parse_url_schemeless_non_local_host(monkeypatch):
    """Verify schemeless non-local URLs default to http:// across network modes."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert parse_url("my-agenta.example.com/api") == "http://my-agenta.example.com/api"

    monkeypatch.setenv("DOCKER_NETWORK_MODE", "host")
    assert parse_url("my-agenta.example.com/api") == "http://my-agenta.example.com/api"

    monkeypatch.delenv("DOCKER_NETWORK_MODE", raising=False)
    assert parse_url("my-agenta.example.com/api") == "http://my-agenta.example.com/api"


def test_parse_url_absolute_https_cloud_url_unchanged(monkeypatch):
    """Verify absolute https URLs remain unchanged across network modes."""
    for mode in ["bridge", "host", None]:
        if mode is not None:
            monkeypatch.setenv("DOCKER_NETWORK_MODE", mode)
        else:
            monkeypatch.delenv("DOCKER_NETWORK_MODE", raising=False)
        assert parse_url("https://cloud.agenta.ai/api") == "https://cloud.agenta.ai/api"


def test_parse_url_http_localhost_bridge_mode(monkeypatch):
    """Verify http localhost in bridge mode rewrites to host.docker.internal."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert (
        parse_url("http://localhost:8080/api") == "http://host.docker.internal:8080/api"
    )


def test_parse_url_http_localhost_host_mode_and_unset_mode(monkeypatch):
    """Verify http localhost in host mode and unset mode remains unchanged."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "host")
    assert parse_url("http://localhost:8080/api") == "http://localhost:8080/api"

    monkeypatch.delenv("DOCKER_NETWORK_MODE", raising=False)
    assert parse_url("http://localhost:8080/api") == "http://localhost:8080/api"


def test_parse_url_trailing_slash_stripped(monkeypatch):
    """Verify trailing slashes are stripped from URLs."""
    monkeypatch.delenv("DOCKER_NETWORK_MODE", raising=False)
    assert parse_url("http://localhost:8080/api/") == "http://localhost:8080/api"
    assert parse_url("localhost:8080/api/") == "http://localhost:8080/api"
    assert parse_url("https://cloud.agenta.ai/api/") == "https://cloud.agenta.ai/api"


def test_parse_url_schemeless_0000_bridge_mode(monkeypatch):
    """Verify schemeless 0.0.0.0 in bridge mode rewrites to host.docker.internal."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert parse_url("0.0.0.0:8080/api") == "http://host.docker.internal:8080/api"


def test_parse_url_ipv4_loopback_bridge_mode(monkeypatch):
    """Verify 127.0.0.1 in bridge mode rewrites to host.docker.internal."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert (
        parse_url("http://127.0.0.1:8080/api") == "http://host.docker.internal:8080/api"
    )
    assert parse_url("127.0.0.1:8080/api") == "http://host.docker.internal:8080/api"


def test_parse_url_ipv4_loopback_host_mode_and_unset_mode(monkeypatch):
    """Verify 127.0.0.1 in host mode and unset mode remains unchanged."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "host")
    assert parse_url("http://127.0.0.1:8080/api") == "http://127.0.0.1:8080/api"

    monkeypatch.delenv("DOCKER_NETWORK_MODE", raising=False)
    assert parse_url("http://127.0.0.1:8080/api") == "http://127.0.0.1:8080/api"


def test_parse_url_only_rewrites_an_exact_local_host(monkeypatch):
    """Verify a host that merely contains a local spelling is left alone."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert parse_url("http://127.0.0.10:8080/api") == "http://127.0.0.10:8080/api"


def test_parse_url_keeps_a_local_host_name_in_the_path(monkeypatch):
    """Verify only the host is rewritten, not the same text in the path."""
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")
    assert (
        parse_url("http://127.0.0.1:8080/proxy/127.0.0.1/api")
        == "http://host.docker.internal:8080/proxy/127.0.0.1/api"
    )
    assert (
        parse_url("http://127.0.0.1:pw@127.0.0.1:8080/api")
        == "http://127.0.0.1:pw@host.docker.internal:8080/api"
    )
