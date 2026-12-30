import ipaddress
import json
import re
from pathlib import Path

import pytest

from agenta.sdk.utils import net

ROOT = Path(__file__).resolve().parents[6]
SDK = ROOT / "sdks/python/agenta/sdk/utils"
VECTORS = json.loads(
    (Path(__file__).parent / "golden/ssrf_guard_vectors.json").read_text()
)


def test_range_table():
    table = (SDK / "outbound_blocked_ranges.json").read_bytes()
    runner = ROOT / "services/runner/src/tools/outbound_blocked_ranges.json"
    assert table == runner.read_bytes()
    groups = json.loads(table)
    assert groups.keys() == {"blocked", "metadata"}
    for group in groups.values():
        versions = [ipaddress.ip_network(cidr).version for cidr in group]
        assert versions == sorted(versions)
        assert set(versions) == {4, 6}


def test_no_ipaddress_predicates():
    predicate = re.compile(
        r"\.is_(private|reserved|global|loopback|link_local|multicast|unspecified)\b"
    )
    for path in (
        SDK / "net.py",
        ROOT / "api/oss/src/core/webhooks/utils.py",
        ROOT / "api/oss/src/core/gateways/mcps/oauth/registration.py",
        ROOT / "api/entrypoints/routers.py",
    ):
        assert not predicate.search(path.read_text()), path


def test_vector_count():
    assert len(VECTORS) >= 150


@pytest.mark.parametrize("row", VECTORS, ids=lambda row: row["host"])
def test_host_vector(row):
    assert row["source"]
    assert net.is_blocked_host(row["host"], allow_insecure=False) is row["blocked"]
    assert (
        net.is_blocked_host(row["host"], allow_insecure=True) is row["blocked_opt_out"]
    )
