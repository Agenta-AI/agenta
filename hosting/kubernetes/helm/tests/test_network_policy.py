# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart coverage for the network policies between the pods of a release.

- `networkPolicy.enabled`: the stores, the runner, SuperTokens and the api's private port
  admit only the pods that call them.
- `networkPolicy.ingressControllerFrom`: the three ports that the Ingress serves admit
  only these sources and their callers. Without it they stay open, and NOTES.txt says so.
- `networkPolicy.egress.enabled`: the services pods and the runner pods open connections
  only to the pods they call, the name server, internet addresses and the extra rules.

CALLERS repeats the chart's table on purpose: a change of the table must change this file.
`check_network_policies.py` checks the same promises on a cluster.

Run: uv run hosting/kubernetes/helm/tests/test_network_policy.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import copy
import ipaddress
import json
import subprocess
import tempfile
from pathlib import Path

import yaml
from test_notes_default_secrets import REAL_KEY_ARGS, render_notes

CHART_DIR = Path(__file__).resolve().parents[1]
GUARD_RANGES = (
    CHART_DIR.parents[2] / "services/runner/src/tools/outbound_blocked_ranges.json"
)
RELEASE = "netpol-chart-test"
FULLNAME = f"{RELEASE}-agenta"
API_INTERNAL_URL = f"http://{FULLNAME}-api:8000"
BASE_VALUES = {
    "agenta": {
        "webUrl": "https://agenta.example.com",
        "apiUrl": "https://agenta.example.com/api",
        "servicesUrl": "https://agenta.example.com/services",
        "authKey": "test-auth-key",
        "cryptKey": "test-crypt-key",
        "adminKey": "test-admin-key-0123456789abcdef0123",  # gitleaks:allow
        "maintenanceKey": "test-maintenance-key-0123456789abcdef",  # gitleaks:allow
        "secretTokenKey": "test-secret-token-key-0123456789abcdef",  # gitleaks:allow
        "servicesInternalKey": "test-services-internal-key",
        "runnerToken": "test-runner-token",
    },
    "supertokens": {"apiKey": "test-only-supertokens-core-key-0000"},  # gitleaks:allow
    "postgres": {"password": "test-postgres-password"},
    "store": {"enabled": True},
}

# target: (port, callers)
CALLERS = {
    "redis-volatile": (6379, ["api", "worker-queues", "worker-streams", "alembic"]),
    "redis-durable": (6381, ["api", "worker-queues", "worker-streams"]),
    "seaweedfs": (8333, ["api", "worker-queues", "worker-streams", "runner"]),
    "supertokens": (3567, ["api", "test-connection"]),
    "runner": (8765, ["services", "api", "worker-queues"]),
    "services": (80, ["api", "worker-queues", "worker-streams"]),
    "api": (
        8000,
        ["services", "runner", "web-mobile", "seaweedfs", "test-connection"],
    ),
    "web-mobile": (3000, ["test-connection"]),
}
STORES = ["redis-volatile", "redis-durable", "seaweedfs"]
# The targets whose port the Ingress serves. Every other row is closed by the parent switch.
SERVED = ["services", "api", "web-mobile"]
ALWAYS_CLOSED = [target for target in CALLERS if target not in SERVED]
CONTROLLER = {
    "namespaceSelector": {"matchLabels": {"kubernetes.io/metadata.name": "traefik"}},
    "podSelector": {"matchLabels": {"app.kubernetes.io/name": "traefik"}},
}
DNS_RULE = {
    "to": [
        {
            "namespaceSelector": {
                "matchLabels": {"kubernetes.io/metadata.name": "kube-system"}
            },
            "podSelector": {
                "matchExpressions": [
                    {
                        "key": "k8s-app",
                        "operator": "In",
                        "values": ["kube-dns", "node-local-dns"],
                    }
                ]
            },
        }
    ],
    "ports": [{"port": 53, "protocol": "UDP"}, {"port": 53, "protocol": "TCP"}],
}
STORE_RULE = {
    "to": [{"ipBlock": {"cidr": "10.20.0.15/32"}}],
    "ports": [{"port": 9000, "protocol": "TCP"}],
}


def merge(base: dict, extra: dict) -> dict:
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            merge(base[key], value)
        else:
            base[key] = value
    return base


def helm_template(values: dict) -> subprocess.CompletedProcess[str]:
    with tempfile.NamedTemporaryFile("w", suffix=".yaml") as file:
        yaml.safe_dump(merge(copy.deepcopy(BASE_VALUES), values), file)
        file.flush()
        return subprocess.run(
            ["helm", "template", RELEASE, str(CHART_DIR), "-f", file.name],
            capture_output=True,
            text=True,
        )


def render(values: dict | None = None) -> list[dict]:
    result = helm_template(values or {})
    assert result.returncode == 0, result.stderr
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def refusal(values: dict) -> str:
    result = helm_template(values)
    assert result.returncode != 0, f"the chart rendered with {values}"
    return result.stderr


def policies(docs: list[dict]) -> dict[str, dict]:
    """The chart's own policies by name, without the release name. The PostgreSQL subchart
    renders its own policy, with another app.kubernetes.io/name."""
    return {
        doc["metadata"]["name"].removeprefix(f"{FULLNAME}-"): doc["spec"]
        for doc in docs
        if doc["kind"] == "NetworkPolicy"
        and doc["metadata"]["labels"]["app.kubernetes.io/name"] == "agenta"
    }


def ingress_rule(target: str, *more: dict) -> dict:
    port, callers = CALLERS[target]
    return {
        "ports": [{"port": port, "protocol": "TCP"}],
        "from": [*(peer(caller) for caller in callers), *more],
    }


def selector(component: str) -> dict:
    return {
        "matchLabels": {
            "app.kubernetes.io/name": "agenta",
            "app.kubernetes.io/instance": RELEASE,
            "app.kubernetes.io/component": component,
        }
    }


def peer(component: str) -> dict:
    return {"podSelector": selector(component)}


PRIVATE_RULE = {"ports": [{"port": 8001, "protocol": "TCP"}], "from": [peer("cron")]}


def pod_labels(docs: list[dict]) -> dict[str, dict]:
    """The labels of each pod that the chart creates, by component."""
    found = {}
    for doc in docs:
        if doc["kind"] == "Pod":
            labels = doc["metadata"]["labels"]
        elif doc["kind"] in ("Deployment", "StatefulSet", "Job"):
            labels = doc["spec"]["template"]["metadata"]["labels"]
        else:
            continue
        if labels["app.kubernetes.io/name"] == "agenta":
            found[labels["app.kubernetes.io/component"]] = labels
    return found


def egress_on(**egress: object) -> dict:
    return {
        "agenta": {"apiInternalUrl": API_INTERNAL_URL},
        "networkPolicy": {"enabled": True, "egress": {"enabled": True, **egress}},
    }


def test_no_policy_by_default() -> None:
    assert policies(render()) == {}


def test_parent_switch_closes_every_target_but_the_ingress_ports() -> None:
    docs = render({"networkPolicy": {"enabled": True}})
    rendered = policies(docs)

    assert sorted(rendered) == sorted([*ALWAYS_CLOSED, "api"])
    for target in ALWAYS_CLOSED:
        assert rendered[target] == {
            "podSelector": selector(target),
            "policyTypes": ["Ingress"],
            "ingress": [ingress_rule(target)],
        }, target
    # No `from` on the public port: every source reaches it.
    assert rendered["api"] == {
        "podSelector": selector("api"),
        "policyTypes": ["Ingress"],
        "ingress": [{"ports": [{"port": 8000, "protocol": "TCP"}]}, PRIVATE_RULE],
    }


def test_every_selector_matches_a_pod_of_the_chart() -> None:
    labels = pod_labels(render())
    for target, (_, callers) in CALLERS.items():
        assert (
            selector(target)["matchLabels"].items() <= labels.get(target, {}).items()
        ), target
        for caller in callers:
            wanted = peer(caller)["podSelector"]["matchLabels"]
            assert wanted.items() <= labels.get(caller, {}).items(), caller


def test_ingress_controller_closes_the_three_ingress_ports() -> None:
    rendered = policies(
        render(
            {"networkPolicy": {"enabled": True, "ingressControllerFrom": [CONTROLLER]}}
        )
    )

    assert sorted(rendered) == sorted([*ALWAYS_CLOSED, "api", "services", "web-mobile"])
    for target in ("services", "web-mobile"):
        assert rendered[target] == {
            "podSelector": selector(target),
            "policyTypes": ["Ingress"],
            "ingress": [ingress_rule(target, CONTROLLER)],
        }, target
    assert rendered["api"]["ingress"] == [ingress_rule("api", CONTROLLER), PRIVATE_RULE]
    for target in ALWAYS_CLOSED:
        assert rendered[target]["ingress"] == [ingress_rule(target)], target


def test_extra_ingress_from_applies_to_the_stores_only() -> None:
    extra = [
        {"ipBlock": {"cidr": "130.211.0.0/22"}},
        {"ipBlock": {"cidr": "35.191.0.0/16"}},
    ]
    rendered = policies(
        render(
            {
                "networkPolicy": {
                    "enabled": True,
                    "extraIngressFrom": extra,
                    "ingressControllerFrom": [CONTROLLER],
                }
            }
        )
    )
    for target in STORES:
        assert rendered[target]["ingress"] == [ingress_rule(target, *extra)], target
    for target in ("runner", "supertokens"):
        assert rendered[target]["ingress"] == [ingress_rule(target)], target
    for target in ("services", "web-mobile", "api"):
        assert rendered[target]["ingress"][0] == ingress_rule(target, CONTROLLER)


def test_a_component_that_is_not_deployed_gets_no_policy() -> None:
    rendered = policies(
        render(
            {
                "networkPolicy": {
                    "enabled": True,
                    "ingressControllerFrom": [CONTROLLER],
                },
                "store": {"enabled": False},
                "agentRunner": {"enabled": False},
                "services": {"enabled": False},
                "redisVolatile": {
                    "enabled": False,
                    "external": {"uri": "redis://redis.example.com:6379/0"},
                },
            }
        )
    )
    assert sorted(rendered) == ["api", "redis-durable", "supertokens", "web-mobile"]


def test_custom_ports_land_in_both_kinds_of_policy() -> None:
    rendered = policies(
        render(
            merge(
                egress_on(),
                {"redisVolatile": {"port": 6390}, "agentRunner": {"port": 9765}},
            )
        )
    )
    assert rendered["redis-volatile"]["ingress"][0]["ports"][0]["port"] == 6390
    assert rendered["runner"]["ingress"][0]["ports"][0]["port"] == 9765
    assert {
        "to": [peer("runner")],
        "ports": [{"port": 9765, "protocol": "TCP"}],
    } in rendered["services-egress"]["egress"]


def test_a_port_without_a_number_stops_the_render() -> None:
    """Kubernetes reads `port: null` as every port."""
    values = {
        "redisVolatile.port": lambda port: {"redisVolatile": {"port": port}},
        "redisDurable.port": lambda port: {"redisDurable": {"port": port}},
        "store.seaweedfs.port": lambda port: {"store": {"seaweedfs": {"port": port}}},
        "supertokens.port": lambda port: {"supertokens": {"port": port}},
        "agentRunner.port": lambda port: {"agentRunner": {"port": port}},
        "services.port": lambda port: {"services": {"port": port}},
        "api.port": lambda port: {"api": {"port": port}},
        "webMobile.port": lambda port: {"webMobile": {"port": port}},
    }
    assert len(values) == len(CALLERS)
    for name, with_port in values.items():
        error = refusal(merge(egress_on(), with_port(" ")))
        assert f"{name} is empty or not such a number" in error, error
    for port in ("~", "http", "0", "65536"):
        error = refusal(
            merge({"networkPolicy": {"enabled": True}}, {"agentRunner": {"port": port}})
        )
        assert "agentRunner.port is empty or not such a number" in error, (port, error)
    # Without the policies the value is not this check's concern.
    render({"agentRunner": {"port": " "}})


def guard_ranges() -> list[str]:
    table = json.loads(GUARD_RANGES.read_text())
    ranges = [*table["blocked"], *table["metadata"]]
    ipv4 = [ipaddress.ip_network(cidr) for cidr in ranges if ":" not in cidr]
    # The chart lists neighbouring ranges as one.
    return [str(network) for network in ipaddress.collapse_addresses(ipv4)]


def test_egress_policies() -> None:
    rendered = policies(render(egress_on()))

    assert sorted(rendered) == sorted(
        [*ALWAYS_CLOSED, "api", "services-egress", "runner-egress"]
    )
    internet = {
        "to": [
            {
                "ipBlock": {
                    "cidr": "0.0.0.0/0",
                    "except": [*guard_ranges(), "168.63.129.16/32"],
                }
            }
        ]
    }
    for source in ("services", "runner"):
        spec = rendered[f"{source}-egress"]
        assert spec["podSelector"] == selector(source)
        assert spec["policyTypes"] == ["Egress"]
        *pods, dns, last = spec["egress"]
        # The pod destinations are the rows of the table that name this source.
        expected = [
            {"to": [peer(target)], "ports": [{"port": port, "protocol": "TCP"}]}
            for target, (port, callers) in sorted(CALLERS.items())
            if source in callers
        ]
        assert pods == expected, source
        assert dns == DNS_RULE
        assert last == internet


def test_egress_leaves_out_a_store_that_is_not_bundled() -> None:
    rendered = policies(
        render(merge(egress_on(), {"store": {"seaweedfs": {"enabled": False}}}))
    )
    assert peer("seaweedfs") not in [
        destination
        for rule in rendered["runner-egress"]["egress"]
        for destination in rule["to"]
    ]


def test_egress_values() -> None:
    dns = {
        "to": [{"ipBlock": {"cidr": "169.254.20.10/32"}}],
        "ports": [{"port": 53, "protocol": "UDP"}],
    }
    rendered = policies(
        render(
            egress_on(
                dnsRules=[dns],
                extraRules={"runner": [STORE_RULE]},
                extraBlockedCidrs=["8.8.8.0/24"],
            )
        )
    )
    for source in ("services", "runner"):
        rules = rendered[f"{source}-egress"]["egress"]
        assert dns in rules
        assert DNS_RULE not in rules
        blocked = next(
            rule["to"][0]["ipBlock"]["except"]
            for rule in rules
            if rule["to"][0].get("ipBlock", {}).get("cidr") == "0.0.0.0/0"
        )
        assert blocked == [*guard_ranges(), "168.63.129.16/32", "8.8.8.0/24"]
        # The list is per pod: the runner's file store stays closed to evaluator code.
        assert (STORE_RULE in rules) == (source == "runner")


def test_blocked_ranges_are_valid_exceptions() -> None:
    """The cluster refuses a policy whose `except` has a range that is not strictly
    inside the block."""
    rendered = policies(render(egress_on()))
    block = next(
        rule["to"][0]["ipBlock"]
        for rule in rendered["runner-egress"]["egress"]
        if "ipBlock" in rule["to"][0]
    )
    everything = ipaddress.ip_network(block["cidr"])
    for cidr in block["except"]:
        network = ipaddress.ip_network(cidr)
        assert network != everything and network.subnet_of(everything), cidr


def test_the_group_needs_the_parent_switch() -> None:
    error = refusal({"networkPolicy": {"ingressControllerFrom": [CONTROLLER]}})
    assert "networkPolicy.ingressControllerFrom needs networkPolicy.enabled" in error


def test_egress_stops_in_order() -> None:
    """Each step fixes the case before it, so the next message must appear."""
    outside = "http://runner.example.com:8765"
    name = "AGENTA_RUNNER_INTERNAL_URL"
    values: dict = {
        "networkPolicy": {"egress": {"enabled": True}},
        "agentRunner": {"externalUrl": outside},
    }
    assert "networkPolicy.egress.enabled needs networkPolicy.enabled" in refusal(values)

    values["networkPolicy"]["enabled"] = True
    for setting, cause in (
        (
            {"agentRunner": {"externalUrl": outside}},
            "agentRunner.externalUrl is set",
        ),
        ({"services": {"env": {name: outside}}}, f"services.env sets {name}"),
        (
            {"services": {"extraEnv": [{"name": name, "value": outside}]}},
            f"services.extraEnv sets {name}",
        ),
    ):
        # With and without an internal api address: the runner case comes first.
        for address in (API_INTERNAL_URL, ""):
            own = {"services": {"env": {"AGENTA_API_INTERNAL_URL": address}}}
            error = refusal(
                merge(copy.deepcopy(setting), own)
                | {"networkPolicy": values["networkPolicy"]}
            )
            assert "does not support a runner outside this release" in error
            assert cause in error
            assert "agenta.apiInternalUrl" not in error

    # An empty entry of the pod replaces every address that the chart gives it.
    empty = {"services": {"env": {"AGENTA_API_INTERNAL_URL": ""}}}
    error = refusal(merge(egress_on(), empty))
    assert "needs an internal api address for the services pods" in error
    assert f"Set agenta.apiInternalUrl, for example to {API_INTERNAL_URL}." in error


def services_api_address(docs: list[dict]) -> str:
    """The internal api address in the env of the services container. The last entry wins."""
    (container,) = next(
        doc["spec"]["template"]["spec"]["containers"]
        for doc in docs
        if doc["kind"] == "Deployment"
        and doc["metadata"]["name"] == f"{FULLNAME}-services"
    )
    found = [
        entry.get("value")
        for entry in container["env"]
        if entry["name"] == "AGENTA_API_INTERNAL_URL"
    ]
    return (found[-1] or "").strip() if found else ""


def test_egress_needs_the_api_address_that_the_services_pod_gets() -> None:
    """The rendered pod decides, so this holds for each default that the chart can have."""
    name = "AGENTA_API_INTERNAL_URL"
    other = "http://api.example.com:8000"
    agenta = {"agenta": {"apiInternalUrl": API_INTERNAL_URL}}
    env = {"env": {name: other}}
    extra = [{"name": name, "value": other}]
    empty_extra = [{"name": name, "value": ""}]
    switch = {"networkPolicy": {"enabled": True, "egress": {"enabled": True}}}
    # The last item is the address where the values alone decide it.
    for values, expected in (
        ({}, None),
        ({"agentRunner": env}, None),
        (agenta, API_INTERNAL_URL),
        ({"services": env}, other),
        ({"services": {"extraEnv": extra}}, other),
        ({"services": {"env": {name: ""}, "extraEnv": extra}}, other),
        ({"services": {"env": {name: ""}}}, ""),
        ({**agenta, "services": {"env": {name: ""}}}, ""),
        ({**agenta, "services": {"env": {name: " "}}}, ""),
        ({**agenta, "services": {**env, "extraEnv": empty_extra}}, ""),
    ):
        address = services_api_address(render(values))
        assert expected in (None, address), (values, address)
        result = helm_template({**values, **switch})
        if address:
            assert result.returncode == 0, (values, address, result.stderr)
            docs = [doc for doc in yaml.safe_load_all(result.stdout) if doc]
            assert "services-egress" in policies(docs), values
        else:
            assert result.returncode != 0, values
            text = "needs an internal api address for the services pods"
            assert text in result.stderr, (values, result.stderr)


def test_egress_refuses_an_api_address_that_the_render_cannot_see() -> None:
    name = "AGENTA_API_INTERNAL_URL"
    switch = {"networkPolicy": {"enabled": True, "egress": {"enabled": True}}}
    # The render cannot see the value of a reference, and it can be empty.
    entry = {
        "name": name,
        "valueFrom": {"configMapKeyRef": {"name": "addresses", "key": "api"}},
    }
    for values in (switch, egress_on()):
        error = refusal(
            merge(copy.deepcopy(values), {"services": {"extraEnv": [entry]}})
        )
        assert "services.extraEnv reads it with valueFrom" in error
        assert "Set a literal value" in error
    # Without the egress switch the entry is allowed, as before.
    render({"services": {"extraEnv": [entry]}})


def test_schema_refuses_rules_that_open_more_than_they_say() -> None:
    port = [{"port": 53, "protocol": "UDP"}]
    to = [{"ipBlock": {"cidr": "10.20.0.15/32"}}]
    null_labels = {"namespaceSelector": {"matchLabels": None}}
    misspelled = {"podSelector": {"matchLabel": {"app": "store"}}}
    # An empty selector {} says "all". These two would say it by accident.
    empty_labels = {"podSelector": {"matchLabels": {}}}
    empty_expressions = {"namespaceSelector": {"matchExpressions": []}}
    # Only the prefix counts, so these ranges are every address.
    zero_prefixes = [
        {"ipBlock": {"cidr": cidr}}
        for cidr in ("10.0.0.0/0", "10.0.0.0/00", "fd00::/0")
    ]
    # The prefix ends before the IPv4 address, so these are every IPv4 address too.
    embedded_ipv4 = [
        {"ipBlock": {"cidr": cidr}}
        for cidr in (
            "::ffff:10.0.0.0/96",
            "0:0:0:0:0:FFFF:a00:0/96",
            "64:ff9b::10.0.0.0/96",
        )
    ]
    # Clusters and network plugins do not agree on how to read these.
    loose_notation = [
        {"ipBlock": {"cidr": cidr}}
        for cidr in ("010.0.0.0/8", "10.0.0.0/08", "10/8", "10.0.0.0", " 10.0.0.0/8")
    ]
    # A network plugin can skip an exception that it cannot read, and the block is then wider.
    loose_exceptions = [
        {"ipBlock": {"cidr": "0.0.0.0/0", "except": [cidr]}}
        for cidr in ("::ffff:10.0.0.0/104", "010.0.0.0/8", " ")
    ]
    # NotIn with a blank value matches every pod that has the label with a value, and every
    # pod without the label.
    blank_values = [
        {
            "podSelector": {
                "matchExpressions": [
                    {"key": "app", "operator": "NotIn", "values": [value]}
                ]
            }
        }
        for value in ("", " ")
    ]
    bad_rules = {
        "missing to": {"ports": port},
        "null to": {"to": None, "ports": port},
        "empty to": {"to": [], "ports": port},
        "empty peer": {"to": [{}], "ports": port},
        "null labels": {"to": [null_labels], "ports": port},
        "misspelled selector key": {"to": [misspelled], "ports": port},
        "empty labels": {"to": [empty_labels], "ports": port},
        "empty expressions": {"to": [empty_expressions], "ports": port},
        "private range with /0": {"to": zero_prefixes[:1], "ports": port},
        "IPv4 inside IPv6": {"to": embedded_ipv4[:1], "ports": port},
        "exception in IPv6 notation": {"to": loose_exceptions[:1], "ports": port},
        "blank expression value": {"to": blank_values[:1], "ports": port},
        "missing ports": {"to": to},
        "empty ports": {"to": to, "ports": []},
        "empty port entry": {"to": to, "ports": [{}]},
        "null port": {"to": to, "ports": [{"port": None, "protocol": "TCP"}]},
        "misspelled port key": {"to": to, "ports": [{"port": 1, "endport": 2}]},
    }
    for case, rule in bad_rules.items():
        for egress in (
            {"dnsRules": [rule]},
            {"extraRules": {"services": [rule]}},
            {"extraRules": {"runner": [rule]}},
        ):
            error = refusal(egress_on(**egress))
            assert "values don't meet the specifications" in error, (case, error)
            assert next(iter(egress)) in error, (case, error)

    for cidr in ("fd00::/8", "10.0.0.0", "0.0.0.0/0", "300.0.0.0/8", "10.0.0.0/33"):
        error = refusal(egress_on(extraBlockedCidrs=[cidr]))
        assert "values don't meet the specifications" in error, (cidr, error)
        assert "extraBlockedCidrs" in error, (cidr, error)

    for bad_peer in (
        {},
        {"podSelector": None},
        {"selector": {}},
        null_labels,
        misspelled,
        empty_labels,
        empty_expressions,
        *zero_prefixes,
        *embedded_ipv4,
        *loose_notation,
        *loose_exceptions,
        *blank_values,
    ):
        for key in ("ingressControllerFrom", "extraIngressFrom"):
            error = refusal({"networkPolicy": {"enabled": True, key: [bad_peer]}})
            assert "values don't meet the specifications" in error, (bad_peer, error)
            assert key in error, (bad_peer, error)


def test_schema_accepts_wide_rules_that_say_so() -> None:
    everything = {
        "to": [{"namespaceSelector": {}}],
        "ports": [{"port": 1, "endPort": 65535, "protocol": "TCP"}],
    }
    rendered = policies(render(egress_on(extraRules={"runner": [everything]})))
    assert everything in rendered["runner-egress"]["egress"]
    every_pod = {"podSelector": {}}
    rendered = policies(
        render({"networkPolicy": {"enabled": True, "extraIngressFrom": [every_pod]}})
    )
    assert every_pod in rendered["seaweedfs"]["ingress"][0]["from"]
    ranges = [
        {"ipBlock": {"cidr": cidr}}
        for cidr in ("0.0.0.0/0", "::/0", "10.0.0.0/8", "10.20.0.15/32", "fd00::/8")
    ]
    rendered = policies(
        render({"networkPolicy": {"enabled": True, "ingressControllerFrom": ranges}})
    )
    assert rendered["services"]["ingress"][0]["from"][-len(ranges) :] == ranges


def test_services_pod_waits_for_no_store() -> None:
    services = next(
        doc
        for doc in render()
        if doc["kind"] == "Deployment"
        and doc["metadata"]["name"] == f"{FULLNAME}-services"
    )
    assert "initContainers" not in services["spec"]["template"]["spec"]


def test_notes_name_the_open_ports() -> None:
    start = "NOTE: networkPolicy.ingressControllerFrom is empty"
    on = [*REAL_KEY_ARGS, "--set", "networkPolicy.enabled=true"]

    line = next(
        line for line in render_notes(on).splitlines() if line.startswith(start)
    )
    for port in ("api port 8000", "services port 80", "web-mobile port 3000"):
        assert port in line, line

    controller = "networkPolicy.ingressControllerFrom[0].ipBlock.cidr=10.0.0.0/24"
    assert start not in render_notes([*on, "--set", controller])
    assert start not in render_notes(REAL_KEY_ARGS)


def test_notes_advise_the_policies_only_when_they_are_off() -> None:
    off = render_notes(REAL_KEY_ARGS)
    on = render_notes([*REAL_KEY_ARGS, "--set", "networkPolicy.enabled=true"])
    for notes in (off, on):
        assert "bundled Redis is running without a password" in notes
        assert "`redisDurable.password` in your values file." in notes
    for text in ("Any pod in the cluster can connect", "`networkPolicy.enabled: true`"):
        assert text in off, off
        assert text not in on, on
    # The chart cannot know whether the cluster enforces the policies.
    assert "If the network plugin of the cluster\nenforces NetworkPolicy" in off, off
    exposure = (
        "does not\nenforce NetworkPolicy, any pod in the cluster can connect to it."
    )
    assert exposure in on, on


def main() -> int:
    tests = [
        value
        for name, value in globals().items()
        if name.startswith("test_") and callable(value)
    ]
    for test in tests:
        test()
        print(f"OK: {test.__name__}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
