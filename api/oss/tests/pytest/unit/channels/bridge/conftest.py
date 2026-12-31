"""Shared fixtures for bridge adapter unit tests.

`BridgeAdapter._deliver` resolves and pins its target through
`core/gateways/egress.py::open_egress`. Unit tests must not make live DNS
queries (`.example` names do not resolve at all), so every test in this
directory gets a deterministic public DNS answer and inline resolution by
default, mirroring `unit/gateways/conftest.py`. A test that wants a different
DNS answer calls `resolves_to`.
"""

import pytest

from oss.src.core.gateways import egress

PUBLIC_ADDRESS = "93.184.216.34"
LOOPBACK_ADDRESS = "127.0.0.1"
LINK_LOCAL_ADDRESS = "169.254.169.254"
PRIVATE_ADDRESS = "10.0.0.7"


def _addrinfo(*addresses: str):
    return [(None, None, None, None, (address, 0)) for address in addresses]


@pytest.fixture
def resolves_to(monkeypatch):
    """Make every hostname resolve to the given addresses, in order."""
    calls: list[str] = []

    def _apply(*addresses: str):
        def _getaddrinfo(host, *_args, **_kwargs):
            calls.append(host)
            return _addrinfo(*addresses)

        monkeypatch.setattr(
            "oss.src.core.webhooks.utils.socket.getaddrinfo", _getaddrinfo
        )
        return calls

    return _apply


@pytest.fixture(autouse=True)
def _public_dns_by_default(monkeypatch):
    monkeypatch.setattr(
        "oss.src.core.webhooks.utils.socket.getaddrinfo",
        lambda *_args, **_kwargs: _addrinfo(PUBLIC_ADDRESS),
    )


@pytest.fixture(autouse=True)
def _resolve_without_the_pool(monkeypatch):
    async def _inline(resolve, *, timeout=None):
        return resolve()

    monkeypatch.setattr(egress, "resolve_offloaded", _inline)
