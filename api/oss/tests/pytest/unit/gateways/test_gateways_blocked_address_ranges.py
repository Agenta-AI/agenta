"""Check the shared address rule and its API callers."""

import ipaddress
import json
from pathlib import Path

import pytest

from agenta.sdk.utils import net
from oss.src.core.gateways.mcps.oauth import registration
from oss.src.core.webhooks import utils as webhook_utils
from oss.tests.pytest.unit.gateways.conftest import PUBLIC_ADDRESS


_VECTORS = (
    Path(__file__).resolve().parents[6]
    / "sdks"
    / "python"
    / "oss"
    / "tests"
    / "pytest"
    / "unit"
    / "golden"
    / "ssrf_guard_vectors.json"
)


def _vectors() -> list:
    # Read at collection, so a fixture that moved is a loud error naming the path rather
    # than a suite that parametrizes over nothing and reports green.
    assert _VECTORS.exists(), f"the vector fixture is not at {_VECTORS}"
    return json.loads(_VECTORS.read_text())


@pytest.mark.parametrize(
    "host,blocked", [("100.64.0.1", True), (PUBLIC_ADDRESS, False)]
)
def test_api_address_checks(host, blocked, monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")
    assert webhook_utils.is_internal_ip(host) is blocked
    assert (
        registration.is_publicly_resolvable(
            "https://example.com", resolve=lambda _: [host]
        )
        is not blocked
    )


@pytest.mark.parametrize(
    "host",
    [
        "100.64.0.0",
        "100.64.0.1",
        "100.127.255.255",
        "::ffff:100.64.0.1",
    ],
)
def test_carrier_grade_nat_is_refused(host):
    ip = ipaddress.ip_address(host)

    assert net.is_blocked_ip(ip, allow_insecure=False) is True


@pytest.mark.parametrize("host", ["100.63.255.255", "100.128.0.0"])
def test_the_addresses_either_side_of_it_are_untouched(host):
    ip = ipaddress.ip_address(host)

    assert net.is_blocked_ip(ip, allow_insecure=False) is False


def test_the_opt_out_still_admits_it():
    """The range joins the others rather than overriding the operator's own decision: a
    deployment that turns the guard off is one host and one network, and turning it off is
    what that switch is for."""
    ip = ipaddress.ip_address("100.64.0.1")

    assert net.is_blocked_ip(ip, allow_insecure=True) is False


def _ip_vectors():
    for vector in _vectors():
        try:
            ip = ipaddress.ip_address(vector["host"].strip("[]"))
        except ValueError:
            continue
        yield ip, vector["blocked"]


@pytest.mark.parametrize("ip,blocked", list(_ip_vectors()))
def test_ip_vectors(ip, blocked):
    assert net.is_blocked_ip(ip, allow_insecure=False) is blocked


@pytest.mark.parametrize(
    "host,blocked",
    [(str(ip), blocked) for ip, blocked in _ip_vectors() if ip.version == 4],
)
def test_an_ipv4_mapped_address_gets_the_answer_of_the_address_it_carries(
    host, blocked
):
    mapped = ipaddress.ip_address(f"::ffff:{host}")

    assert net.is_blocked_ip(mapped, allow_insecure=False) is blocked


class _MappedAsOldPythons(ipaddress.IPv6Address):
    """An IPv4-mapped address with the predicate answers some Python versions give: every
    `::ffff:` address reserved and none of them loopback, link-local or private. The test
    then does not depend on the interpreter that runs it."""

    is_reserved = True
    is_private = False
    is_loopback = False
    is_link_local = False
    is_multicast = False
    is_unspecified = False


@pytest.mark.parametrize(
    "host,blocked",
    [
        (f"::ffff:{PUBLIC_ADDRESS}", False),
        ("::ffff:127.0.0.1", True),
        ("::ffff:169.254.169.254", True),
        ("::ffff:10.0.0.1", True),
        ("::ffff:100.64.0.1", True),
    ],
)
def test_the_answer_for_a_mapped_address_comes_from_the_address_it_carries(
    host, blocked
):
    mapped = _MappedAsOldPythons(host)

    assert net.is_blocked_ip(mapped, allow_insecure=False) is blocked
