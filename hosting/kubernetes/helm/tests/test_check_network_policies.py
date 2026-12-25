# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""The results and exit codes of check_network_policies.py, without a cluster.

A stand-in for the cluster answers the script's reads and probes. The script's exit code
decides whether an operator trusts the policies, so each code has a case here.

Run: uv run hosting/kubernetes/helm/tests/test_check_network_policies.py
"""

from __future__ import annotations

import contextlib
import io
import json

import check_network_policies as script

PORTS = {
    "api": {"http": 8000, "private": 8001},
    "cron": {},
    "services": {"http": 80},
    "runner": {"http": 8765},
    "supertokens": {"http": 3567},
    "redis-volatile": {"redis": 6379},
    "redis-durable": {"redis": 6381},
    "seaweedfs": {"s3": 8333},
    "web-mobile": {"http": 3000},
}
IPS = {component: f"10.0.0.{index}" for index, component in enumerate(PORTS, 1)}
ALLOWED = {
    ("runner", IPS["api"], 8000),
    ("runner", IPS["seaweedfs"], 8333),
    ("services", IPS["api"], 8000),
    ("services", IPS["runner"], 8765),
}
METADATA = "169.254.169.254"
API_SELECTOR = "app.kubernetes.io/instance=agenta,app.kubernetes.io/component=api"


class FakeCluster:
    """A release whose policies work. Each argument breaks or changes one thing."""

    command = ["true"]

    def __init__(
        self,
        mode: str,
        opened: tuple = (),
        dead: tuple = (),
        missing: tuple = (),
        endpoint: str = "10.96.0.9",
        api_services: int = 1,
        broken_probe: str = "",
    ) -> None:
        self.mode = mode
        self.opened = opened
        self.dead = dead
        self.missing = missing
        self.endpoint = endpoint
        self.api_services = api_services
        self.broken_probe = broken_probe

    def items(self, kind: str, *args: str) -> list[dict]:
        if kind == "networkpolicies":
            directions = ["Ingress"] + (["Egress"] if self.mode == "egress" else [])
            return [
                self.policy(component, direction)
                for direction in directions
                for component in ("api", "services", "runner")
                if (component, direction) != ("api", "Egress")
            ]
        if kind == "pods":
            return [self.pod(name) for name in PORTS if name not in self.missing]
        if kind == "services":
            assert API_SELECTOR in args, args
            return [{"metadata": {"name": "agenta-api"}}] * self.api_services
        assert kind == "endpointslices", kind
        return [
            {
                "endpoints": [{"addresses": [self.endpoint]}],
                "ports": [{"port": 6443}],
            }
        ]

    @staticmethod
    def policy(component: str, direction: str) -> dict:
        blocked = ["10.0.0.0/8", "100.64.0.0/10", "8.8.8.0/24"]
        internet = {"ipBlock": {"cidr": "0.0.0.0/0", "except": blocked}}
        return {
            "metadata": {
                "name": f"agenta-{component}-{direction}",
                "labels": {
                    "app.kubernetes.io/name": "agenta",
                    "app.kubernetes.io/instance": "agenta",
                    "app.kubernetes.io/component": component,
                },
            },
            "spec": {"policyTypes": [direction], "egress": [{"to": [internet]}]},
        }

    @staticmethod
    def pod(component: str) -> dict:
        ports = [
            {"name": name, "containerPort": port}
            for name, port in PORTS[component].items()
        ]
        return {
            "metadata": {
                "name": component,
                "labels": {"app.kubernetes.io/component": component},
            },
            "spec": {"nodeName": "node", "containers": [{"ports": ports}]},
            "status": {
                "podIP": IPS[component],
                "hostIP": "10.9.0.1",
                "conditions": [{"type": "Ready", "status": "True"}],
            },
        }

    def run(self, *args: str, stdin: str | None = None) -> str:
        if args[:2] == ("get", "service"):
            return json.dumps(
                {"spec": {"clusterIP": "10.96.0.1", "ports": [{"port": 443}]}}
            )
        if args[:2] == ("get", "pod"):
            return "10.5.0.9"
        if args[0] != "exec":
            return ""
        source = args[3]
        if args[-1] in ("verify", "insecure"):
            return "200"
        host, port = args[-4], int(args[-3])
        if host == self.broken_probe:
            raise script.CannotRun("the pod is gone")
        if host in self.dead:
            return "closed"
        is_open = (
            source in ("api", "cron")
            or (source, host, port) in ALLOWED
            or (source, host) in self.opened
            or host in ("1.1.1.1", "agenta-api.ns")
        )
        return "open" if is_open else "closed"


def run_script(cluster: FakeCluster | None, mode: str) -> tuple[int, str]:
    original = script.Cluster
    if cluster:
        script.Cluster = lambda context: cluster
    output = io.StringIO()
    try:
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = script.main(
                [
                    *("--namespace", "ns", "--release", "agenta", "--mode", mode),
                    *("--public-url", "https://agenta.example.com"),
                ]
            )
    finally:
        script.Cluster = original
    return code, output.getvalue()


def check(mode: str, code: int, *texts: str, **changes: object) -> None:
    got, output = run_script(FakeCluster(mode, **changes), mode)
    assert got == code, output
    for text in texts:
        assert text in output, output


def test_working_policies_exit_0() -> None:
    for mode in ("ingress", "egress"):
        check(mode, 0, "0 failed, 0 unproven, 0 skipped")


def test_an_open_store_exits_1() -> None:
    check(
        "ingress",
        1,
        "FAILED    services -> redis-volatile: must refuse, and answers",
        "1 failed, 0 unproven, 0 skipped",
        opened=(("services", IPS["redis-volatile"]),),
    )


def test_an_unproven_check_exits_3() -> None:
    check("egress", 3, "0 failed, 2 unproven, 0 skipped", dead=(METADATA,))


def test_a_failure_wins_over_an_unproven_check() -> None:
    check(
        "egress",
        1,
        "1 failed, 2 unproven",
        dead=(METADATA,),
        opened=(("runner", IPS["redis-volatile"]),),
    )


def test_skipped_targets_are_counted() -> None:
    check("ingress", 0, "0 failed, 0 unproven, 1 skipped", missing=("redis-durable",))


def test_a_late_stop_exits_2_and_keeps_the_counts() -> None:
    check(
        "egress",
        2,
        "CANNOT RUN: the pod is gone",
        "1 failed, 0 unproven, 0 skipped",
        opened=(("services", IPS["redis-volatile"]),),
        broken_probe=METADATA,
    )


def test_the_script_cannot_run() -> None:
    check("egress", 2, "found 2 api Services, expected one", api_services=2)
    check("egress", 2, "found 0 api Services, expected one", api_services=0)

    original = script.subprocess.run

    def no_kubectl(*_: object, **__: object) -> None:
        raise FileNotFoundError("kubectl")

    script.subprocess.run = no_kubectl
    try:
        code, output = run_script(None, "ingress")
    finally:
        script.subprocess.run = original
    assert code == 2 and "cannot start kubectl" in output, output


def test_the_policy_decides_what_the_control_plane_check_expects() -> None:
    # A shared address and an address from extraBlockedCidrs: both must refuse.
    for endpoint in ("100.64.0.5", "8.8.8.8"):
        check(
            "egress",
            1,
            "FAILED    runner -> kubernetes endpoint: must refuse, and answers",
            endpoint=endpoint,
            opened=(("runner", endpoint),),
        )
    check(
        "egress",
        0,
        "RECORDED  runner -> kubernetes endpoint (not in a blocked range): answers",
        endpoint="9.9.9.9",
        opened=(("runner", "9.9.9.9"),),
    )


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
