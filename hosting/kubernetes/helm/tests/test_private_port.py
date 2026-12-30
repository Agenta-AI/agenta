# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart coverage for the api's private port.

The api listens on a second port, the private port, for its admin and maintenance
routes. This test pins who can reach that port and who holds its two keys:

- the api container binds the port, and a Service of its own names it;
- the Ingress names neither that Service nor that port;
- only the api reads AGENTA_ADMIN_KEY (from a Secret of its own) and
  AGENTA_MAINTENANCE_KEY;
- with `networkPolicy.enabled`, only cron pods reach the port;
- the chart refuses a private port equal to the public port, a missing key, and the
  test-stack setting that serves the private routes on the public port.

Run: uv run hosting/kubernetes/helm/tests/test_private_port.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
# Without the word "private": a test looks for it in the rendered Ingress.
RELEASE = "second-listener-test"
FULLNAME = f"{RELEASE}-agenta"
ADMIN_KEY_SECRET = f"{FULLNAME}-admin-key"
PRIVATE_SERVICE = f"{FULLNAME}-api-private"
KEYS = ("AGENTA_ADMIN_KEY", "AGENTA_MAINTENANCE_KEY")
TEST_STACK_MARKER = "AGENTA_TEST_STACK_ENABLED"
TEST_STACK_SETTING = "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED"

URL_ARGS = [
    "agenta.webUrl=https://agenta.example.com",
    "agenta.apiUrl=https://agenta.example.com/api",
    "agenta.servicesUrl=https://agenta.example.com/services",
]
KEY_ARGS = {
    "agenta.authKey": "test-auth-key",
    "supertokens.apiKey": "test-only-supertokens-core-key-0000",  # gitleaks:allow
    "agenta.cryptKey": "test-crypt-key",
    "agenta.adminKey": "test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "agenta.maintenanceKey": "test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "agenta.secretTokenKey": "test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "agenta.servicesInternalKey": "test-services-internal-key",
    "agenta.runnerToken": "test-runner-token",
    "postgres.password": "test-postgres-password",
}
EXISTING_SECRET_ARGS = [
    "secrets.existingSecret=my-agenta-secret",
    "global.postgresql.auth.existingSecret=my-agenta-secret",
]


def helm(*sets: str, keys: dict[str, str] | None = None, flags: tuple[str, ...] = ()):
    keys = KEY_ARGS if keys is None else keys
    args = [*URL_ARGS, *(f"{name}={value}" for name, value in keys.items()), *sets]
    command = ["helm", "template", RELEASE, str(CHART_DIR), *flags]
    for arg in args:
        command += ["--set", arg]
    return subprocess.run(command, capture_output=True, text=True, check=False)


def render(*sets: str) -> list[dict]:
    result = helm(*sets)
    assert result.returncode == 0, result.stderr
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def refusal(*sets: str, keys: dict[str, str] | None = None) -> str:
    result = helm(*sets, keys=keys)
    assert result.returncode != 0, f"the chart rendered with {sets} {keys}"
    return result.stderr


def one(docs: list[dict], kind: str, name: str) -> dict:
    found = [
        doc for doc in docs if doc["kind"] == kind and doc["metadata"]["name"] == name
    ]
    assert len(found) == 1, f"{kind} {name}: {len(found)} found"
    return found[0]


def containers(docs: list[dict]):
    """(workload name, container) for every container of every pod template."""
    for doc in docs:
        template = doc.get("spec", {}).get("template")
        if doc["kind"] == "CronJob":
            template = doc["spec"]["jobTemplate"]["spec"]["template"]
        if not isinstance(template, dict) or "spec" not in template:
            continue
        spec = template["spec"]
        for container in spec.get("initContainers", []) + spec.get("containers", []):
            yield doc["metadata"]["name"], container


def api_container(docs: list[dict]) -> dict:
    deployment = one(docs, "Deployment", f"{FULLNAME}-api")
    return deployment["spec"]["template"]["spec"]["containers"][0]


def test_pods_disable_service_links() -> None:
    for doc in render("agentRunner.enabled=true", "spareCapacity.enabled=true"):
        kind = doc["kind"]
        # A change to the bundled PostgreSQL pod restarts the database while the migration
        # job of the same upgrade runs. PostgreSQL does not read the service variables.
        if doc["metadata"]["name"] == f"{RELEASE}-postgresql":
            continue
        if kind == "Pod":
            spec = doc["spec"]
        elif kind == "CronJob":
            spec = doc["spec"]["jobTemplate"]["spec"]["template"]["spec"]
        elif kind in ("Deployment", "StatefulSet", "Job"):
            spec = doc["spec"]["template"]["spec"]
        else:
            continue
        assert spec.get("enableServiceLinks") is False, doc["metadata"]["name"]


def test_api_rolls_on_each_chart_managed_key_change() -> None:
    for field, annotation in (
        ("agenta.adminKey", "checksum/admin-key"),
        ("agenta.maintenanceKey", "checksum/maintenance-key"),
    ):
        for value in (KEY_ARGS[field], KEY_ARGS[field] + "-rotated"):
            api = one(render(f"{field}={value}"), "Deployment", f"{FULLNAME}-api")
            annotations = api["spec"]["template"]["metadata"]["annotations"]
            assert annotations[annotation] == hashlib.sha256(value.encode()).hexdigest()


def test_shared_secret_maps_refuse_private_keys() -> None:
    for group in ("llmProviders", "oauth"):
        for key in KEYS:
            error = refusal(f"secrets.{group}.{key}=value")
            assert f"{key} must not be set in secrets.{group}" in error


def test_api_binds_the_private_port_and_a_service_names_it() -> None:
    docs = render()
    api = api_container(docs)

    binds = [
        api["command"][index + 1]
        for index, word in enumerate(api["command"])
        if word == "--bind"
    ]
    assert binds == ["0.0.0.0:8000", "0.0.0.0:8001"]
    assert {port["name"]: port["containerPort"] for port in api["ports"]} == {
        "http": 8000,
        "private": 8001,
    }
    assert {"name": "AGENTA_API_PRIVATE_PORT", "value": "8001"} in api["env"]

    service = one(docs, "Service", PRIVATE_SERVICE)
    assert service["spec"]["type"] == "ClusterIP"
    assert service["spec"]["ports"] == [
        {"port": 8001, "targetPort": "private", "protocol": "TCP", "name": "private"}
    ]
    assert service["spec"]["selector"]["app.kubernetes.io/component"] == "api"

    public = one(docs, "Service", f"{FULLNAME}-api")
    assert [port["port"] for port in public["spec"]["ports"]] == [8000]


def test_one_value_sets_the_private_port_everywhere() -> None:
    docs = render("api.privatePort=9100", "networkPolicy.enabled=true")
    api = api_container(docs)

    assert "0.0.0.0:9100" in api["command"]
    assert {"name": "private", "containerPort": 9100, "protocol": "TCP"} in api["ports"]
    assert {"name": "AGENTA_API_PRIVATE_PORT", "value": "9100"} in api["env"]
    assert one(docs, "Service", PRIVATE_SERVICE)["spec"]["ports"][0]["port"] == 9100
    policy = one(docs, "NetworkPolicy", f"{FULLNAME}-api")
    assert policy["spec"]["ingress"][1]["ports"] == [{"port": 9100, "protocol": "TCP"}]
    assert "8001" not in yaml.safe_dump(docs)


def test_ingress_never_names_the_private_service_or_port() -> None:
    for sets in ((), ("ingress.enabled=true", "ingress.host=agenta.example.com")):
        docs = render(*sets)
        ingresses = [doc for doc in docs if doc["kind"] == "Ingress"]
        if sets:
            assert ingresses, "the ingress did not render"
        for ingress in ingresses:
            text = yaml.safe_dump(ingress)
            assert "api-private" not in text
            assert "8001" not in text
            assert "private" not in text


def test_only_the_api_and_the_cron_jobs_read_a_key() -> None:
    for sets in ((), ("agentRunner.enabled=true",)):
        docs = render(*sets)
        readers: dict[str, set[str]] = {key: set() for key in KEYS}
        seen = set()
        for workload, container in containers(docs):
            seen.add(workload)
            assert not container.get("envFrom"), f"{workload} loads a whole Secret"
            for entry in container.get("env", []):
                if entry["name"] in KEYS:
                    readers[entry["name"]].add(workload)
                ref = entry.get("valueFrom", {}).get("secretKeyRef", {})
                if ref.get("name") == ADMIN_KEY_SECRET or ref.get("key") in KEYS:
                    assert workload in readers[entry["name"]], f"{workload} reads {ref}"

        assert f"{FULLNAME}-cron" in seen and f"{FULLNAME}-services" in seen
        assert readers == {
            "AGENTA_ADMIN_KEY": {f"{FULLNAME}-api"},
            "AGENTA_MAINTENANCE_KEY": {f"{FULLNAME}-api", f"{FULLNAME}-cron"},
        }


def test_admin_key_has_a_secret_of_its_own() -> None:
    docs = render()
    api_env = {entry["name"]: entry for entry in api_container(docs)["env"]}

    assert api_env["AGENTA_ADMIN_KEY"]["valueFrom"]["secretKeyRef"] == {
        "name": ADMIN_KEY_SECRET,
        "key": "AGENTA_ADMIN_KEY",
    }
    assert api_env["AGENTA_MAINTENANCE_KEY"]["valueFrom"]["secretKeyRef"] == {
        "name": FULLNAME,
        "key": "AGENTA_MAINTENANCE_KEY",
    }
    assert one(docs, "Secret", ADMIN_KEY_SECRET)["stringData"] == {
        "AGENTA_ADMIN_KEY": KEY_ARGS["agenta.adminKey"]
    }
    shared = one(docs, "Secret", FULLNAME)["stringData"]
    assert shared["AGENTA_MAINTENANCE_KEY"] == KEY_ARGS["agenta.maintenanceKey"]
    assert "AGENTA_ADMIN_KEY" not in shared
    for doc in docs:
        if doc["kind"] == "Secret" and doc["metadata"]["name"] != ADMIN_KEY_SECRET:
            assert KEY_ARGS["agenta.adminKey"] not in yaml.safe_dump(doc)


def test_the_install_check_reads_every_planned_secret() -> None:
    """secrets.yaml holds two Secrets. With the Secret API available, as in a real
    install, required-inputs.yaml must find the keys of both, and still refuse a bad one."""
    connected = ("--api-versions", "v1/Secret")
    result = helm(flags=connected)
    assert result.returncode == 0, result.stderr
    bad = helm(keys=KEY_ARGS | {"agenta.authKey": " replace-me "}, flags=connected)
    assert bad.returncode != 0
    assert "invalid AGENTA_AUTH_KEY" in bad.stderr, bad.stderr


def test_existing_secret_needs_a_separate_admin_key_secret() -> None:
    keys: dict[str, str] = {}
    assert "secrets.existingAdminKeySecret is required" in refusal(
        *EXISTING_SECRET_ARGS, keys=keys
    )
    assert "must not be the Secret that secrets.existingSecret names" in refusal(
        *EXISTING_SECRET_ARGS,
        "secrets.existingAdminKeySecret=my-agenta-secret",
        keys=keys,
    )

    result = helm(
        *EXISTING_SECRET_ARGS,
        "secrets.existingAdminKeySecret=my-admin-key",
        keys=keys,
    )
    assert result.returncode == 0, result.stderr
    docs = [doc for doc in yaml.safe_load_all(result.stdout) if doc]
    api_env = {entry["name"]: entry for entry in api_container(docs)["env"]}
    assert api_env["AGENTA_ADMIN_KEY"]["valueFrom"]["secretKeyRef"] == {
        "name": "my-admin-key",
        "key": "AGENTA_ADMIN_KEY",
    }
    assert api_env["AGENTA_MAINTENANCE_KEY"]["valueFrom"]["secretKeyRef"] == {
        "name": "my-agenta-secret",
        "key": "AGENTA_MAINTENANCE_KEY",
    }
    assert not [doc for doc in docs if doc["kind"] == "Secret"]


def test_admin_key_secret_name_needs_the_existing_secret() -> None:
    assert "secrets.existingAdminKeySecret is read only with" in refusal(
        "secrets.existingAdminKeySecret=my-admin-key"
    )


def test_ingress_values_must_not_name_the_private_service() -> None:
    ingress = ("ingress.enabled=true", "ingress.host=agenta.example.com")

    def extra_path(prefix: str, service: str, port: int) -> tuple[str, ...]:
        return (
            f"{prefix}.path=/ops",
            f"{prefix}.pathType=Prefix",
            f"{prefix}.serviceName={service}",
            f"{prefix}.servicePort={port}",
        )

    for sets in (
        extra_path("ingress.extraPaths[0]", PRIVATE_SERVICE, 8001),
        (
            "ingress.extraHosts[0].host=ops.example.com",
            *extra_path("ingress.extraHosts[0].paths[0]", PRIVATE_SERVICE, 8001),
        ),
    ):
        assert "must not be reachable through an Ingress" in refusal(*ingress, *sets)
    # The object store has an Ingress of its own; its annotations are raw values too.
    assert "must not be reachable through an Ingress" in refusal(
        "store.enabled=true",
        "store.seaweedfs.ingress.enabled=true",
        "store.seaweedfs.ingress.host=store.example.com",
        f"store.seaweedfs.ingress.annotations.note={PRIVATE_SERVICE}",
    )
    # Another backend in the same place renders.
    render(*ingress, *extra_path("ingress.extraPaths[0]", f"{FULLNAME}-api", 8000))


def test_both_keys_are_required() -> None:
    for value_name in ("agenta.adminKey", "agenta.maintenanceKey"):
        for bad in (None, "replace-me"):
            keys = {name: value for name, value in KEY_ARGS.items()}
            if bad is None:
                del keys[value_name]
            else:
                keys[value_name] = bad
            assert value_name in refusal(keys=keys)


def test_network_policy_lets_only_cron_reach_the_private_port() -> None:
    # Off by default. (The PostgreSQL subchart renders a policy of its own.)
    assert not [
        doc
        for doc in render()
        if doc["kind"] == "NetworkPolicy"
        and doc["metadata"]["name"] == f"{FULLNAME}-api"
    ]

    docs = render(
        "networkPolicy.enabled=true",
        "networkPolicy.extraIngressFrom[0].namespaceSelector.matchLabels.team=ops",
    )
    policy = one(docs, "NetworkPolicy", f"{FULLNAME}-api")

    assert policy["spec"]["podSelector"]["matchLabels"] == {
        "app.kubernetes.io/name": "agenta",
        "app.kubernetes.io/instance": RELEASE,
        "app.kubernetes.io/component": "api",
    }
    assert policy["spec"]["policyTypes"] == ["Ingress"]
    public_rule, private_rule = policy["spec"]["ingress"]
    # No `from`: every source reaches the public port (the load balancer included).
    assert public_rule == {"ports": [{"port": 8000, "protocol": "TCP"}]}
    assert private_rule == {
        "ports": [{"port": 8001, "protocol": "TCP"}],
        "from": [
            {
                "podSelector": {
                    "matchLabels": {
                        "app.kubernetes.io/name": "agenta",
                        "app.kubernetes.io/instance": RELEASE,
                        "app.kubernetes.io/component": "cron",
                    }
                }
            }
        ],
    }
    cron = one(docs, "Deployment", f"{FULLNAME}-cron")
    cron_labels = cron["spec"]["template"]["metadata"]["labels"]
    for label, value in private_rule["from"][0]["podSelector"]["matchLabels"].items():
        assert cron_labels[label] == value
    api_labels = one(docs, "Deployment", f"{FULLNAME}-api")["spec"]["template"][
        "metadata"
    ]["labels"]
    for label, value in policy["spec"]["podSelector"]["matchLabels"].items():
        assert api_labels[label] == value


def test_private_port_must_differ_from_the_public_port() -> None:
    assert "api.privatePort (8000) must differ" in refusal("api.privatePort=8000")
    assert "api.privatePort (9000) must differ" in refusal(
        "api.port=9000", "api.privatePort=9000"
    )
    # The manifests hold api.port without quotes, so all of these are the port 8001.
    for port in ("8001 ", "8_001", "08001", "+8001", "0x1f41", "8001 # public"):
        assert "api.privatePort (8001) must differ" in refusal(f"api.port={port}"), port
    # A value that is not a plain port number does not get past the comparison.
    result = subprocess.run(
        ["helm", "template", RELEASE, str(CHART_DIR)]
        + [x for arg in URL_ARGS for x in ("--set", arg)]
        + [x for k, v in KEY_ARGS.items() for x in ("--set", f"{k}={v}")]
        + ["--set-string", "api.privatePort=08000"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode != 0, "the chart rendered with api.privatePort=08000"
    assert "must be a port number" in result.stderr, result.stderr
    assert "must be a port number" in refusal("api.privatePort=65536")


def test_inline_keys_must_be_long_and_distinct() -> None:
    def with_keys(**changed: str) -> dict[str, str]:
        return {**KEY_ARGS, **{f"agenta.{name}": v for name, v in changed.items()}}

    for name in ("adminKey", "maintenanceKey"):
        message = refusal(keys=with_keys(**{name: "k" * 31}))
        assert f"agenta.{name} must have at least 32 characters" in message
        for other in ("authKey", "cryptKey", "servicesInternalKey", "runnerToken"):
            reused = KEY_ARGS[f"agenta.{name}"]
            message = refusal(keys=with_keys(**{other: reused}))
            assert f"agenta.{name} must not have the value of agenta.{other}" in message
            assert reused not in message
        padded = " " + "k" * 40
        message = refusal(keys=with_keys(**{name: padded}))
        assert f"agenta.{name} must not start or end with white space" in message
    same = KEY_ARGS["agenta.adminKey"]
    assert "must be different values" in refusal(keys=with_keys(maintenanceKey=same))


def test_a_key_set_by_its_deprecated_value_path_counts_as_reused() -> None:
    keys = {name: v for name, v in KEY_ARGS.items() if name != "agenta.authKey"}
    keys["secrets.agentaAuthKey"] = KEY_ARGS["agenta.adminKey"]

    message = refusal(keys=keys)

    assert "agenta.adminKey must not have the value of agenta.authKey" in message


def test_chart_refuses_private_routes_on_the_public_port() -> None:
    for sets in (
        (f"api.env.{TEST_STACK_SETTING}=true",),
        (f"api.env.{TEST_STACK_SETTING}=false",),
        (f"api.extraEnv[0].name={TEST_STACK_SETTING}", "api.extraEnv[0].value=true"),
    ):
        assert f"{TEST_STACK_SETTING} must not be set" in refusal(*sets)


def test_api_env_sets_the_test_stack_setting_off_itself() -> None:
    """A ConfigMap loaded with `api.envFrom` cannot turn the setting on: the explicit
    env entry of the container wins over `envFrom`."""
    docs = render("api.envFrom[0].configMapRef.name=operator-config")
    api = api_container(docs)

    assert api["envFrom"] == [{"configMapRef": {"name": "operator-config"}}]
    entries = [entry for entry in api["env"] if entry["name"] == TEST_STACK_SETTING]
    assert entries == [{"name": TEST_STACK_SETTING, "value": "false"}]


def test_chart_owns_the_private_port_settings_of_the_api() -> None:
    for name in ("AGENTA_API_PRIVATE_PORT", TEST_STACK_MARKER, *KEYS):
        for sets in (
            (f"api.env.{name}=8000",),
            (f"api.extraEnv[0].name={name}", "api.extraEnv[0].value=8000"),
        ):
            assert f"{name} must not be set in api.env" in refusal(*sets)
    # Every name of the private port appears once in the api container.
    names = [entry["name"] for entry in api_container(render())["env"]]
    assert TEST_STACK_MARKER not in names
    for name in ("AGENTA_API_PRIVATE_PORT", TEST_STACK_SETTING, *KEYS):
        assert names.count(name) == 1, name


if __name__ == "__main__":
    tests = [
        value
        for name, value in sorted(globals().items())
        if name.startswith("test_") and callable(value)
    ]
    for test in tests:
        test()
    print(f"OK: {len(tests)} private port checks passed.")
