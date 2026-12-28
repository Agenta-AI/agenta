# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Check the chart's network policies on a running release.

The render tests prove what the chart writes. Only a cluster can prove that its network
plugin enforces it. This script opens connections from the pods of a release and from a
pod in another namespace, and compares each result with what the policies promise.

Run it twice. An egress policy can hide an ingress policy that does nothing, so the first
run needs a release without egress policies:

  1. networkPolicy.enabled: true, networkPolicy.egress.enabled: false
     uv run hosting/kubernetes/helm/tests/check_network_policies.py \
       --namespace agenta --release agenta --mode ingress \
       --ingress-controller-from set --public-url https://agenta.example.com
  2. networkPolicy.egress.enabled: true as well
     the same command with --mode egress

Some options say what the release contains. The script does not read that from the cluster,
because a policy that is missing would then lower the number of checks:

  --ingress-controller-from set    networkPolicy.ingressControllerFrom has an entry
  --ingress-controller-from empty  it has none, so the api public port, the services port and
                                   the web-mobile port stay open
  --not-deployed seaweedfs         the release does not deploy these components: any of
                                   redis-volatile, redis-durable, seaweedfs, supertokens
  --postgresql                     also check the bundled PostgreSQL
  --extra-blocked-cidrs RANGE      the ranges in networkPolicy.egress.extraBlockedCidrs, for
                                   --mode egress. A range that an egress policy does not
                                   block is a failure. Without this option, the script cannot
                                   see that a policy lost such a range.

The script stops when the release has something that an option denies. A component is part of
the release when it has a Deployment, a StatefulSet, a network policy or a pod, ready or not.

The script finds the chart's policies by their labels, so do not put the chart's component
labels on your own policy. It compares only the ranges in --extra-blocked-cidrs with a policy.
test_network_policy.py compares the chart's default ranges when it renders the chart.

The script needs `kubectl`. The README lists the permissions. The script creates the namespace
`<release>-policy-check` with one pod and deletes it at the end. It changes nothing in the
release.

A refused connection proves something only when the target answers another pod. So most
checks have a control: a pod that no policy keeps from the target. When the control gets no
answer either, the line says UNPROVEN. With --mode egress, a cluster without a metadata
address always ends with two UNPROVEN lines for it. A RECORDED line states a result that the
policies do not promise. It does not change the exit code.

The pod in the other namespace must also be able to reach the pods of the release when no
policy stops it. A run with --ingress-controller-from empty proves that: this pod must then
reach the public port of the api.

The last line has the number of failed, unproven and skipped checks. Only a target in
--not-deployed is skipped. Another target without a ready pod is unproven. The script needs a
ready api, cron, services and runner pod, and ends with 2 without one.

Exit codes:
  0  no check failed and none is unproven
  1  a check failed, or an ingress policy of the chart is missing. A check also fails when
     your own rule in extraRules or dnsRules opens a checked address or a stated range.
  2  the script could not run, or could not finish
  3  no check failed, but at least one is unproven
  120  the reader of the output went away, for example with `| head`; the same as 2
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import subprocess
import sys
import traceback
from collections.abc import Iterator

TIMEOUT_SECONDS = 4
OUTSIDE_POD = "outside"
# The components that a release can leave out.
OPTIONAL = ("redis-volatile", "redis-durable", "seaweedfs", "supertokens")
# The components that get an ingress policy with networkPolicy.enabled, and the ones that get
# it only when networkPolicy.ingressControllerFrom is set.
ALWAYS_CLOSED = (*OPTIONAL, "runner", "api")
CLOSED_WITH_CONTROLLER = ("services", "web-mobile")
OUTSIDE_PORT = 8080

# Both probes take: host, port, protocol, timeout in seconds. They print "open" when the
# target accepts the connection (TCP) or sends an answer (UDP), and "closed" when not.
PYTHON_PROBE = """
import socket, sys
host, port, protocol, timeout = sys.argv[1], int(sys.argv[2]), sys.argv[3], float(sys.argv[4])
try:
    if protocol == "tcp":
        socket.create_connection((host, port), timeout).close()
    else:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.settimeout(timeout)
            s.sendto(b"ping", (host, port))
            s.recvfrom(64)
    print("open")
except OSError:
    print("closed")
"""
NODE_PROBE = """
const [host, port, protocol, timeout] = process.argv.slice(1);
const end = (word) => { console.log(word); process.exit(0); };
setTimeout(() => end("closed"), Number(timeout) * 1000);
if (protocol === "tcp") {
  const s = require("net").connect(Number(port), host, () => end("open"));
  s.on("error", () => end("closed"));
} else {
  const s = require("dgram").createSocket("udp4");
  s.on("message", () => end("open"));
  s.on("error", () => end("closed"));
  s.send("ping", Number(port), host, (error) => { if (error) end("closed"); });
}
"""
HTTP_PROBE = """
import ssl, sys, urllib.request
context = ssl._create_unverified_context() if sys.argv[2] == "insecure" else None
try:
    with urllib.request.urlopen(sys.argv[1], timeout=15, context=context) as answer:
        print(answer.status)
except Exception as error:
    print(getattr(error, "code", None) or type(error).__name__)
"""
# The pod in the other namespace: a TCP listener on two ports and a UDP echo on port 53.
OUTSIDE_SERVER = """
import socketserver, threading
class Tcp(socketserver.BaseRequestHandler):
    def handle(self): pass
class Udp(socketserver.BaseRequestHandler):
    def handle(self): self.request[1].sendto(b"pong", self.client_address)
servers = [socketserver.ThreadingTCPServer(("0.0.0.0", port), Tcp) for port in (8080, 53)]
servers.append(socketserver.ThreadingUDPServer(("0.0.0.0", 53), Udp))
for server in servers[1:]:
    threading.Thread(target=server.serve_forever, daemon=True).start()
servers[0].serve_forever()
"""


class CannotRun(Exception):
    """The script cannot give a result, for a reason that is not a policy."""


class Cluster:
    def __init__(self, context: str | None) -> None:
        self.command = ["kubectl", *(["--context", context] if context else [])]

    def run(self, *args: str, stdin: str | None = None) -> str:
        try:
            result = subprocess.run(
                [*self.command, *args], input=stdin, capture_output=True, text=True
            )
        except OSError as error:
            raise CannotRun(f"cannot start kubectl: {error}") from error
        if result.returncode != 0:
            raise CannotRun(f"kubectl {' '.join(args[:4])}: {result.stderr.strip()}")
        return result.stdout

    def items(self, *args: str) -> list[dict]:
        return json.loads(self.run("get", *args, "-o", "json"))["items"]


class Checks:
    def __init__(self, cluster: Cluster, namespace: str, outside: str) -> None:
        self.cluster = cluster
        self.namespace = namespace
        self.outside = outside
        self.pods: dict[str, dict] = {}
        self.failed = 0
        self.unproven = 0
        self.skipped = 0

    def exec(self, source: str, *command: str) -> str:
        if source == OUTSIDE_POD:
            namespace, pod, container = self.outside, OUTSIDE_POD, OUTSIDE_POD
        else:
            namespace = self.namespace
            pod = self.pods[source]["metadata"]["name"]
            container = source  # each source pod names its container after itself
        return self.cluster.run(
            "exec", "-n", namespace, pod, "-c", container, "--", *command
        ).strip()

    def is_open(self, source: str, host: str, port: int, protocol: str) -> bool:
        program = (
            ("node", "-e", NODE_PROBE, "--")
            if source in ("runner", "web-mobile")
            else ("python", "-c", PYTHON_PROBE)
        )
        answer = self.exec(
            source, *program, host, str(port), protocol, str(TIMEOUT_SECONDS)
        )
        if answer not in ("open", "closed"):
            raise CannotRun(f"the probe in {source} printed {answer!r}")
        return answer == "open"

    def line(self, result: str, text: str) -> None:
        print(f"{result:<9} {text}", flush=True)

    def fails(self, text: str) -> None:
        self.failed += 1
        self.line("FAILED", text)

    def answers(self, source: str, name: str, host: str, port: int) -> None:
        if self.is_open(source, host, port, "tcp"):
            self.line("OK", f"{source} -> {name}: answers")
        else:
            self.fails(f"{source} -> {name}: must answer, and does not")

    def refuses(
        self,
        source: str,
        name: str,
        host: str,
        port: int,
        control: str,
        protocol: str = "tcp",
    ) -> None:
        if self.is_open(source, host, port, protocol):
            self.fails(f"{source} -> {name}: must refuse, and answers")
        elif not self.is_open(control, host, port, protocol):
            self.unproven += 1
            self.line(
                "UNPROVEN",
                f"{source} -> {name}: no answer, but {control} gets none either",
            )
        else:
            self.line("OK", f"{source} -> {name}: refuses")

    def records(self, source: str, name: str, host: str, port: int) -> None:
        state = "answers" if self.is_open(source, host, port, "tcp") else "refuses"
        self.line("RECORDED", f"{source} -> {name}: {state}")


def component_of(item: dict) -> str | None:
    return item["metadata"].get("labels", {}).get("app.kubernetes.io/component")


def ready_pods(objects: list[dict]) -> dict[str, dict]:
    """One ready pod per component, to run a probe in or to connect to."""
    found: dict[str, dict] = {}
    for pod in objects:
        if pod["kind"] != "Pod" or "deletionTimestamp" in pod["metadata"]:
            continue
        component = component_of(pod)
        ready = any(
            condition["type"] == "Ready" and condition["status"] == "True"
            for condition in pod["status"].get("conditions", [])
        )
        if component and ready:
            found.setdefault(component, pod)
    return found


def port_of(pod: dict, name: str) -> int:
    for container in pod["spec"]["containers"]:
        for port in container.get("ports", []):
            if port.get("name") == name:
                return port["containerPort"]
    raise CannotRun(f"pod {pod['metadata']['name']} has no port named {name}")


def start_outside_pod(cluster: Cluster, namespace: str, image: str) -> str:
    """Start the pod in the other namespace and return its IP address."""
    pod = {
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {"name": OUTSIDE_POD, "namespace": namespace},
        "spec": {
            "automountServiceAccountToken": False,
            "containers": [
                {
                    "name": OUTSIDE_POD,
                    "image": image,
                    "command": ["python", "-c", OUTSIDE_SERVER],
                    "readinessProbe": {"tcpSocket": {"port": OUTSIDE_PORT}},
                    "resources": {"requests": {"cpu": "50m", "memory": "64Mi"}},
                }
            ],
        },
    }
    cluster.run("apply", "-f", "-", stdin=json.dumps(pod))
    cluster.run(
        "wait",
        "-n",
        namespace,
        f"pod/{OUTSIDE_POD}",
        "--for=condition=Ready",
        "--timeout=180s",
    )
    return cluster.run(
        "get", "pod", OUTSIDE_POD, "-n", namespace, "-o", "jsonpath={.status.podIP}"
    )


def one_policy(policies: list[dict], component: str, direction: str) -> dict | None:
    """The policy of a component. Two would leave open which one is the chart's."""
    found = [
        policy
        for policy in policies
        if component_of(policy) == component
        and direction in policy["spec"]["policyTypes"]
    ]
    if len(found) > 1:
        names = ", ".join(policy["metadata"]["name"] for policy in found)
        raise CannotRun(
            f"more than one {direction.lower()} policy has the labels of the "
            f"{component} pods: {names}. Remove these labels from your own policy"
        )
    return found[0] if found else None


def read_policies(
    cluster: Cluster, namespace: str, release: str, mode: str
) -> list[dict]:
    """Check that the release fits the mode. Return the policies with the labels of the
    release."""
    policies = cluster.items("networkpolicies", "-n", namespace)
    own = [
        policy
        for policy in policies
        if policy["metadata"].get("labels", {}).get("app.kubernetes.io/instance")
        == release
        and component_of(policy) in (*ALWAYS_CLOSED, *CLOSED_WITH_CONTROLLER)
    ]
    if not own:
        raise CannotRun(
            "the release has no network policies: set networkPolicy.enabled"
        )
    if mode == "ingress":
        egress = [
            policy["metadata"]["name"]
            for policy in policies
            if "Egress" in policy["spec"].get("policyTypes", [])
            # The PostgreSQL subchart's policy selects only its own pods.
            and policy["metadata"].get("labels", {}).get("app.kubernetes.io/name")
            != "postgresql"
        ]
        if egress:
            raise CannotRun(
                "--mode ingress needs a namespace without egress policies, because they "
                f"can hide an ingress policy that does nothing. Found: {', '.join(egress)}"
            )
    else:
        for component in ("services", "runner"):
            if one_policy(own, component, "Egress") is None:
                raise CannotRun(
                    "--mode egress needs networkPolicy.egress.enabled: true. The "
                    f"{component} pods have no egress policy"
                )
    return own


def check_policies_exist(
    checks: Checks, policies: list[dict], closed: bool, not_deployed: list[str]
) -> None:
    """Compare the ingress policies with what the operator says about the release. A
    missing policy is a failure, and never a reason to check less."""
    for component in (*ALWAYS_CLOSED, *CLOSED_WITH_CONTROLLER):
        exists = one_policy(policies, component, "Ingress") is not None
        if component in CLOSED_WITH_CONTROLLER and not closed:
            if exists:
                raise CannotRun(
                    f"--ingress-controller-from is empty, but the {component} pods have "
                    "an ingress policy, so networkPolicy.ingressControllerFrom is set"
                )
        elif not exists and component not in not_deployed:
            hint = (
                ". If the release does not deploy it, add it to --not-deployed"
                if component in OPTIONAL
                else ""
            )
            checks.fails(f"{component}: the release has no ingress policy{hint}")


def address_rules(policy: dict) -> Iterator[tuple]:
    """The range and the list of exceptions of each address rule of an egress policy."""
    for rule in policy["spec"]["egress"]:
        for block in (peer["ipBlock"] for peer in rule["to"] if "ipBlock" in peer):
            # Kubernetes accepts a range such as 34.1.2.3/24.
            cidr, *closed = (
                ipaddress.ip_network(value, strict=False)
                for value in (block["cidr"], *block.get("except", []))
            )
            yield cidr, closed


def admits(policy: dict, network: ipaddress.IPv4Network) -> bool:
    """Whether an address rule of an egress policy opens any part of the network."""
    for cidr, closed in address_rules(policy):
        # Of two ranges that overlap, one contains the other.
        shared = max(cidr, network, key=lambda part: part.prefixlen)
        closed = ipaddress.collapse_addresses(closed)
        if cidr.overlaps(network) and not any(map(shared.subnet_of, closed)):
            return True
    return False


def check_ingress(
    checks: Checks, closed: bool, postgresql: bool, not_deployed: list[str]
) -> None:
    """The checks for networkPolicy.enabled. Both modes run them."""
    # name -> (component, port name, pod that no policy keeps from the target)
    targets = {
        "redis-volatile": ("redis-volatile", "redis", "api"),
        "redis-durable": ("redis-durable", "redis", "api"),
        "seaweedfs": ("seaweedfs", "s3", "api"),
        "supertokens": ("supertokens", "http", "api"),
        "runner": ("runner", "http", "api"),
        "api private port": ("api", "private", "cron"),
        "api public port": ("api", "http", "services"),
        "services": ("services", "http", "api"),
        # No long-running pod of the release calls the web pods, so the control is the pod
        # itself. A connection to its own address does not leave the pod. The request
        # through the public address below can reach another replica.
        "web-mobile": ("web-mobile", "http", "web-mobile"),
    }
    if postgresql:
        targets["postgresql"] = ("primary", "tcp-postgresql", "api")
    with_ready_pod = {
        name: (
            checks.pods[component]["status"]["podIP"],
            port_of(checks.pods[component], port),
            control,
        )
        for name, (component, port, control) in targets.items()
        if component in checks.pods
    }
    for name in targets:
        if name in not_deployed:
            checks.skipped += 1
            checks.line("SKIPPED", f"{name}: not deployed, as --not-deployed says")
        elif name not in with_ready_pod:
            checks.unproven += 1
            checks.line("UNPROVEN", f"{name}: the release has no ready pod of it")

    refused_to_both = ["redis-volatile", "redis-durable", "postgresql"]
    refused = {
        "runner": [*refused_to_both, "supertokens", "api private port"]
        + ([*CLOSED_WITH_CONTROLLER] if closed else []),
        "services": [*refused_to_both, "seaweedfs", "supertokens", "api private port"],
        # A pod of the release that does not call the runner. Something else than the chart's
        # policy can stop the pod in the other namespace.
        "cron": ["runner"] + (["api public port"] if closed else []),
        OUTSIDE_POD: [
            *refused_to_both,
            "seaweedfs",
            "supertokens",
            "runner",
            "api private port",
        ]
        + (["api public port", *CLOSED_WITH_CONTROLLER] if closed else []),
    }
    for source, names in refused.items():
        for name in names:
            if name in with_ready_pod:
                host, port, control = with_ready_pod[name]
                checks.refuses(source, name, host, port, control)

    answered = {
        "runner": ["api public port", "seaweedfs"],
        "services": ["api public port", "runner"],
        # This proves the route of the pod in the other namespace.
        OUTSIDE_POD: [] if closed else ["api public port"],
    }
    for source, names in answered.items():
        for name in names:
            if name in with_ready_pod:
                host, port, _ = with_ready_pod[name]
                checks.answers(source, name, host, port)


def check_public_address(checks: Checks, public_url: str, insecure: bool) -> None:
    for path in ("/api/health", "/services/health", "/m/__env.js"):
        url = public_url.rstrip("/") + path
        status = checks.exec(
            OUTSIDE_POD,
            "python",
            "-c",
            HTTP_PROBE,
            url,
            "insecure" if insecure else "verify",
        )
        if status == "200":
            checks.line("OK", f"{OUTSIDE_POD} -> {url}: answers")
        else:
            checks.fails(f"{OUTSIDE_POD} -> {url}: must answer, got {status}")


def check_egress(
    checks: Checks,
    release: str,
    policies: list[dict],
    outside_ip: str,
    internet: tuple[str, int],
    extra_blocked: list[ipaddress.IPv4Network],
) -> None:
    """The checks for networkPolicy.egress.enabled, from the two pods that run user code."""
    cluster = checks.cluster
    kubernetes = json.loads(
        cluster.run("get", "service", "kubernetes", "-n", "default", "-o", "json")
    )["spec"]
    slices = cluster.items(
        "endpointslices",
        "-n",
        "default",
        "-l",
        "kubernetes.io/service-name=kubernetes",
    )
    if not slices or not slices[0].get("endpoints"):
        raise CannotRun("the kubernetes Service has no endpoint")
    endpoint = slices[0]["endpoints"][0]["addresses"][0]
    endpoint_port = slices[0]["ports"][0]["port"]
    api_services = cluster.items(
        "services",
        "-n",
        checks.namespace,
        "-l",
        f"app.kubernetes.io/instance={release},app.kubernetes.io/component=api",
    )
    if len(api_services) != 1:
        raise CannotRun(f"found {len(api_services)} api Services, expected one")
    api_service = api_services[0]["metadata"]["name"]
    api_port = port_of(checks.pods["api"], "http")

    for source in ("runner", "services"):
        policy = one_policy(policies, source, "Egress")
        for stated in extra_blocked:
            if admits(policy, stated):
                checks.fails(f"{source}: the egress policy does not block {stated}")
        for name, host, port, protocol in (
            ("metadata address", "169.254.169.254", 80, "tcp"),
            ("pod in another namespace", outside_ip, OUTSIDE_PORT, "tcp"),
            ("private address, port 53 TCP", outside_ip, 53, "tcp"),
            ("private address, port 53 UDP", outside_ip, 53, "udp"),
            (
                "address of the kubernetes Service",
                kubernetes["clusterIP"],
                kubernetes["ports"][0]["port"],
                "tcp",
            ),
        ):
            checks.refuses(source, name, host, port, "api", protocol)
        # The control plane must refuse when its address is not global, is IPv6, is in a
        # stated range, is in an exception of any address rule, or when no rule admits it.
        address = ipaddress.ip_network(endpoint)
        if (
            not address.is_global
            or address.version == 6
            or any(address.overlaps(stated) for stated in extra_blocked)
            or any(
                address.overlaps(part)
                for _, closed in address_rules(policy)
                for part in closed
            )
            or not admits(policy, address)
        ):
            checks.refuses(
                source, "kubernetes endpoint", endpoint, endpoint_port, "api"
            )
        else:
            checks.records(
                source, "kubernetes endpoint (not blocked)", endpoint, endpoint_port
            )
        # By name, so that a name server that dnsRules does not match fails here.
        checks.answers(
            source, "api by its name", f"{api_service}.{checks.namespace}", api_port
        )
        checks.answers(source, "internet address", *internet)
        # Kubernetes describes this traffic as always allowed, but some network plugins
        # refuse it.
        checks.records(
            source, "own node, kubelet", checks.pods[source]["status"]["hostIP"], 10250
        )


def host_and_port(value: str) -> tuple[str, int]:
    host, _, port = value.rpartition(":")
    if not host or not port.isdigit():
        raise argparse.ArgumentTypeError(f"{value!r} is not an address and a port")
    return host, int(port)


def ipv4_range(value: str) -> ipaddress.IPv4Network:
    return ipaddress.IPv4Network(value, strict=False)


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--namespace", required=True)
    parser.add_argument("--release", required=True)
    parser.add_argument("--mode", required=True, choices=("ingress", "egress"))
    parser.add_argument(
        "--ingress-controller-from",
        required=True,
        choices=("set", "empty"),
        help="whether the release sets networkPolicy.ingressControllerFrom",
    )
    parser.add_argument(
        "--not-deployed",
        action="extend",
        nargs="+",
        default=[],
        choices=OPTIONAL,
        help="the components that the release does not deploy",
    )
    parser.add_argument(
        "--extra-blocked-cidrs",
        action="extend",
        nargs="+",
        default=[],
        type=ipv4_range,
        help="the ranges in networkPolicy.egress.extraBlockedCidrs, for --mode egress",
    )
    parser.add_argument("--public-url", required=True, help="for example https://host")
    parser.add_argument(
        "--insecure",
        action="store_true",
        help="do not verify the certificate of the public address",
    )
    parser.add_argument(
        "--postgresql",
        action="store_true",
        help="also check the bundled PostgreSQL (needs the subchart's own keys)",
    )
    parser.add_argument(
        "--internet-address",
        type=host_and_port,
        default="1.1.1.1:443",
        help="IPv4 address and port",
    )
    parser.add_argument("--image", default="python:3.12-alpine")
    parser.add_argument("--context", help="kubectl context")
    args = parser.parse_args(arguments)

    closed = args.ingress_controller_from == "set"
    cluster = Cluster(args.context)
    outside = f"{args.release}-policy-check"
    checks = Checks(cluster, args.namespace, outside)
    created = False
    finished = False
    try:
        policies = read_policies(cluster, args.namespace, args.release, args.mode)
        objects = cluster.items(
            "pods,deployments,statefulsets",
            "-n",
            args.namespace,
            "-l",
            f"app.kubernetes.io/instance={args.release}",
        )
        for item in [*objects, *policies]:
            if component_of(item) in args.not_deployed:
                raise CannotRun(
                    f"--not-deployed names {component_of(item)}, but the release has the "
                    f"{item['kind']} {item['metadata']['name']}"
                )
        check_policies_exist(checks, policies, closed, args.not_deployed)
        checks.pods = ready_pods(objects)
        missing = {"api", "cron", "services", "runner"} - checks.pods.keys()
        if missing:
            raise CannotRun(f"no ready pod for: {', '.join(sorted(missing))}")
        for component, pod in sorted(checks.pods.items()):
            print(f"{component}: node {pod['spec']['nodeName']}")
        if not closed:
            print(
                "networkPolicy.ingressControllerFrom is empty: the api public port, the "
                "services port and the web-mobile port stay open, so no refusal is checked "
                "there."
            )
        if not args.postgresql:
            print(
                "The bundled PostgreSQL is not checked, because --postgresql is not set."
            )
        if args.extra_blocked_cidrs and args.mode == "ingress":
            print("--extra-blocked-cidrs is not used, because --mode is not egress.")

        cluster.run("create", "namespace", outside)
        created = True
        outside_ip = start_outside_pod(cluster, outside, args.image)

        check_ingress(checks, closed, args.postgresql, args.not_deployed)
        check_public_address(checks, args.public_url, args.insecure)
        if args.mode == "egress":
            check_egress(
                checks,
                args.release,
                policies,
                outside_ip,
                args.internet_address,
                args.extra_blocked_cidrs,
            )
        finished = True
    except CannotRun as error:
        print(f"CANNOT RUN: {error}", file=sys.stderr)
    except Exception:
        # Python itself would exit with 1, the code of a failed check.
        traceback.print_exc()
        print("CANNOT RUN: unexpected error, see above", file=sys.stderr)
    finally:
        if created:
            try:
                cluster.run("delete", "namespace", outside, "--wait=false")
            except CannotRun as error:
                print(f"Delete the namespace {outside}: {error}", file=sys.stderr)

    print(
        f"{checks.failed} failed, {checks.unproven} unproven, {checks.skipped} skipped"
    )
    if not finished:
        return 2
    if checks.failed:
        return 1
    return 3 if checks.unproven else 0


if __name__ == "__main__":
    try:
        code = main()
    except OSError:
        # The reader of the output went away, so nobody has the counts. Python can still end
        # with 120, when it cannot write the rest of the output at its exit.
        code = 2
    raise SystemExit(code)
