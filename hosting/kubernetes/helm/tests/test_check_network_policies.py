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
    ("web-mobile", IPS["web-mobile"], 3000),
}
# The ports that stay open without networkPolicy.ingressControllerFrom.
SERVED = [(IPS["api"], 8000), (IPS["services"], 80), (IPS["web-mobile"], 3000)]
METADATA = "169.254.169.254"
API_SELECTOR = "app.kubernetes.io/instance=agenta,app.kubernetes.io/component=api"


class FakeCluster:
    """A release whose policies work. Each argument breaks or changes one thing."""

    def __init__(
        self,
        mode: str,
        opened: tuple = (),
        dead: tuple = (),
        missing: tuple = (),
        endpoint: str = "10.96.0.9",
        api_services: int = 1,
        broken_probe: str = "",
        public_status: str = "200",
        closed: bool = True,
        delete_fails: bool = False,
        cut_off: bool = False,
        no_policy: tuple = (),
        own_policies: tuple = (),
        blocked: tuple = ("10.0.0.0/8", "100.64.0.0/10", "8.8.8.0/24", "34.1.2.3/24"),
    ) -> None:
        self.mode = mode
        self.opened = opened
        self.dead = dead
        self.missing = missing
        self.endpoint = endpoint
        self.api_services = api_services
        self.broken_probe = broken_probe
        self.public_status = public_status
        self.closed = closed
        self.delete_fails = delete_fails
        self.cut_off = cut_off
        self.no_policy = no_policy
        self.own_policies = own_policies
        self.blocked = blocked

    def items(self, kind: str, *args: str) -> list[dict]:
        if kind == "networkpolicies":
            charts = [(name, "Ingress") for name in PORTS if name != "cron"]
            if not self.closed:
                charts.remove(("services", "Ingress"))
                charts.remove(("web-mobile", "Ingress"))
            if self.mode == "egress":
                charts += [("services", "Egress"), ("runner", "Egress")]
            return [
                # The operator's own policies come first, as with a name that sorts first.
                *(
                    self.policy(*key, name="own", blocked=())
                    for key in self.own_policies
                ),
                *(self.policy(*key) for key in charts if key not in self.no_policy),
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

    def policy(
        self,
        component: str,
        direction: str,
        name: str = "agenta",
        blocked: tuple | None = None,
    ) -> dict:
        blocked = self.blocked if blocked is None else blocked
        internet = {"ipBlock": {"cidr": "0.0.0.0/0", "except": [*blocked]}}
        return {
            "metadata": {
                "name": f"{name}-{component}-{direction}".lower(),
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
        if args[0] == "delete" and self.delete_fails:
            raise script.CannotRun("no right to delete")
        if args[0] != "exec":
            return ""
        source = args[3]
        if args[-1] in ("verify", "insecure"):
            return self.public_status
        host, port = args[-4], int(args[-3])
        if host == self.broken_probe:
            raise script.CannotRun("the pod is gone")
        if host in self.dead or (source == "outside" and self.cut_off):
            return "closed"
        is_open = (
            source == "api"
            or (source == "cron" and host == IPS["api"])
            or (not self.closed and (host, port) in SERVED)
            # A pod without an ingress policy accepts every source.
            or any(
                host == IPS[name] for name, way in self.no_policy if way == "Ingress"
            )
            or (source, host, port) in ALLOWED
            or (source, host) in self.opened
            or host in ("1.1.1.1", "agenta-api.ns")
        )
        return "open" if is_open else "closed"


def run_script(
    cluster: FakeCluster | None, mode: str, controller: str, options: tuple = ()
) -> tuple[int, str]:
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
                    *("--ingress-controller-from", controller),
                    *options,
                ]
            )
    finally:
        script.Cluster = original
    return code, output.getvalue()


def check(
    mode: str,
    code: int,
    *texts: str,
    release_mode: str = "",
    controller: str = "",
    options: tuple = (),
    **changes: object,
) -> None:
    cluster = FakeCluster(release_mode or mode, **changes)
    controller = controller or ("set" if cluster.closed else "empty")
    got, output = run_script(cluster, mode, controller, options)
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


def test_a_target_that_must_answer_and_does_not_exits_1() -> None:
    check(
        "egress",
        1,
        "FAILED    runner -> internet address: must answer, and does not",
        "2 failed, 0 unproven, 0 skipped",
        dead=("1.1.1.1",),
    )
    check(
        "ingress",
        1,
        "FAILED    runner -> api public port: must answer, and does not",
        "FAILED    services -> api public port: must answer, and does not",
        dead=(IPS["api"],),
    )


def test_a_failing_public_address_exits_1() -> None:
    check(
        "ingress",
        1,
        "/api/health: must answer, got 502",
        "3 failed, 0 unproven, 0 skipped",
        public_status="502",
    )


def test_open_ingress_ports_are_named() -> None:
    check(
        "ingress",
        0,
        "networkPolicy.ingressControllerFrom is empty",
        "OK        outside -> api public port: answers",
        "0 failed, 0 unproven, 0 skipped",
        closed=False,
    )


def test_a_pod_of_the_release_that_does_not_call_the_runner_must_be_refused() -> None:
    """Something else than the chart's policy stops the pod in the other namespace."""
    check(
        "ingress",
        1,
        "OK        outside -> runner: refuses",
        "FAILED    cron -> runner: must refuse, and answers",
        "1 failed, 0 unproven, 0 skipped",
        cut_off=True,
        opened=(("cron", IPS["runner"]),),
    )


def test_the_pod_in_the_other_namespace_must_have_a_route() -> None:
    check(
        "ingress",
        1,
        "FAILED    outside -> api public port: must answer, and does not",
        "1 failed, 0 unproven, 0 skipped",
        closed=False,
        cut_off=True,
    )


def test_an_unproven_check_exits_3() -> None:
    check("egress", 3, "0 failed, 2 unproven, 0 skipped", dead=(METADATA,))


def test_a_target_that_is_down_is_unproven() -> None:
    """The public address answers through another replica, so it proves nothing here."""
    for target, count in (("web-mobile", 2), ("redis-volatile", 3), ("services", 2)):
        check(
            "ingress",
            3,
            f"UNPROVEN  outside -> {target}: no answer, but",
            "OK        outside -> https://agenta.example.com/m/__env.js: answers",
            f"0 failed, {count} unproven, 0 skipped",
            dead=(IPS[target],),
        )


def test_a_failure_wins_over_an_unproven_check() -> None:
    check(
        "egress",
        1,
        "1 failed, 2 unproven",
        dead=(METADATA,),
        opened=(("runner", IPS["redis-volatile"]),),
    )


def test_a_missing_ingress_policy_exits_1() -> None:
    for mode in ("ingress", "egress"):
        for component in ("services", "web-mobile"):
            check(
                mode,
                1,
                f"FAILED    {component}: the release has no ingress policy",
                f"FAILED    runner -> {component}: must refuse, and answers",
                f"FAILED    outside -> {component}: must refuse, and answers",
                "3 failed, 0 unproven, 0 skipped",
                no_policy=((component, "Ingress"),),
            )
        check(
            mode,
            1,
            "FAILED    api: the release has no ingress policy",
            "FAILED    outside -> api public port: must refuse, and answers",
            "FAILED    runner -> api private port: must refuse, and answers",
            no_policy=(("api", "Ingress"),),
        )


def test_a_missing_ingress_policy_fails_when_something_else_refuses() -> None:
    for component in ("redis-volatile", "seaweedfs", "supertokens", "runner"):
        cluster = FakeCluster("ingress", no_policy=((component, "Ingress"),))
        cluster.run = FakeCluster("ingress").run
        code, output = run_script(cluster, "ingress", "set")
        assert code == 1, output
        assert f"FAILED    {component}: the release has no ingress policy" in output
        assert "1 failed, 0 unproven, 0 skipped" in output, output


def test_the_statement_empty_must_fit_the_release() -> None:
    for missing, named in (((), "services"), (("services", "Ingress"), "web-mobile")):
        check(
            "ingress",
            2,
            f"--ingress-controller-from is empty, but the {named} pods have an ingress",
            controller="empty",
            no_policy=(missing,) if missing else (),
        )


def test_two_policies_for_one_component_exit_2() -> None:
    for component, direction in (("runner", "Egress"), ("services", "Ingress")):
        check(
            "egress",
            2,
            f"CANNOT RUN: more than one {direction.lower()} policy has the labels of the "
            f"{component} pods: own-{component}-{direction.lower()}, agenta-{component}",
            own_policies=((component, direction),),
            opened=((component, "10.96.0.9"),),
        )


def test_a_target_without_a_ready_pod_is_unproven() -> None:
    for component in ("redis-durable", "web-mobile"):
        check(
            "ingress",
            3,
            f"UNPROVEN  {component}: the release has no ready pod of it",
            "0 failed, 1 unproven, 0 skipped",
            missing=(component,),
        )
    check(
        "ingress",
        3,
        "UNPROVEN  postgresql: the release has no ready pod of it",
        options=("--postgresql",),
    )


def test_only_a_component_that_is_not_deployed_is_skipped() -> None:
    options = ("--not-deployed", "redis-durable")
    check(
        "ingress",
        1,
        "FAILED    redis-durable: the release has no ingress policy. If the release does "
        "not deploy it, add it to --not-deployed",
        "1 failed, 1 unproven, 0 skipped",
        missing=("redis-durable",),
        no_policy=(("redis-durable", "Ingress"),),
    )
    check(
        "ingress",
        0,
        "SKIPPED   redis-durable: not deployed, as --not-deployed says",
        "0 failed, 0 unproven, 1 skipped",
        missing=("redis-durable",),
        no_policy=(("redis-durable", "Ingress"),),
        options=options,
    )
    check(
        "ingress",
        2,
        "--not-deployed names redis-durable, but the release has an ingress policy",
        missing=("redis-durable",),
        options=options,
    )
    check(
        "ingress",
        2,
        "--not-deployed names redis-durable, but the release has a pod of it",
        no_policy=(("redis-durable", "Ingress"),),
        options=options,
    )


def test_a_late_stop_exits_2_and_keeps_the_counts() -> None:
    check(
        "egress",
        2,
        "CANNOT RUN: the pod is gone",
        "1 failed, 0 unproven, 0 skipped",
        opened=(("services", IPS["redis-volatile"]),),
        broken_probe=METADATA,
    )


def test_an_unexpected_error_exits_2_and_keeps_the_counts() -> None:
    check(
        "egress",
        2,
        "ValueError",
        "CANNOT RUN: unexpected error",
        "1 failed, 0 unproven, 0 skipped",
        opened=(("services", IPS["redis-volatile"]),),
        endpoint="not-an-address",
    )


def test_a_missing_egress_policy_exits_2() -> None:
    for component in ("services", "runner"):
        check(
            "egress",
            2,
            "CANNOT RUN: --mode egress needs networkPolicy.egress.enabled: true",
            f"The {component} pods have no egress policy",
            "0 failed, 0 unproven, 0 skipped",
            no_policy=((component, "Egress"),),
        )


def test_a_namespace_that_stays_is_named() -> None:
    check(
        "ingress",
        0,
        "Delete the namespace agenta-policy-check: no right to delete",
        "0 failed, 0 unproven, 0 skipped",
        delete_fails=True,
    )


def test_the_mode_must_fit_the_release() -> None:
    check(
        "ingress",
        2,
        "--mode ingress needs a namespace without egress policies",
        release_mode="egress",
    )
    check(
        "egress",
        2,
        "--mode egress needs networkPolicy.egress.enabled: true",
        release_mode="ingress",
    )


def test_the_script_cannot_run() -> None:
    check("ingress", 2, "no ready pod for: runner", missing=("runner",))
    check("egress", 2, "found 2 api Services, expected one", api_services=2)
    check("egress", 2, "found 0 api Services, expected one", api_services=0)

    original = script.subprocess.run

    def no_kubectl(*_: object, **__: object) -> None:
        raise FileNotFoundError("kubectl")

    script.subprocess.run = no_kubectl
    try:
        code, output = run_script(None, "ingress", "set")
    finally:
        script.subprocess.run = original
    assert code == 2 and "cannot start kubectl" in output, output


def test_a_policy_without_its_blocked_ranges_is_a_failure() -> None:
    """The policy must not decide alone what the control plane check expects."""
    for endpoint, options in (
        ("10.96.0.9", ()),
        ("100.64.0.5", ()),
        ("8.8.8.8", ("--extra-blocked-cidrs", "8.8.8.1/24")),
    ):
        check(
            "egress",
            1,
            "FAILED    runner -> kubernetes endpoint: must refuse, and answers",
            endpoint=endpoint,
            opened=(("runner", endpoint),),
            blocked=(),
            options=options,
        )


def test_the_policy_adds_to_what_the_control_plane_check_expects() -> None:
    # A shared address and two from extraBlockedCidrs, one in a range with host bits.
    for endpoint in ("100.64.0.5", "8.8.8.8", "34.1.2.99"):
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
