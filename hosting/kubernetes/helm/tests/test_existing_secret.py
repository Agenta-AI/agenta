# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart guard for `secrets.existingSecret`.

When the operator brings their own Secret the chart does not create one, so every
`secretKeyRef` in the rendered manifests must point at that Secret. A reference to the
chart-managed name (`agenta.fullname`) resolves to nothing and the pod crash-loops with
`CreateContainerConfigError`. The runner token used to be hardcoded to `agenta.fullname`
in the runner Deployment and in the `agenta.agentRunner.servicesEnv` helper; this test is
the guard that keeps it, or any new reference, from regressing.

Run: uv run hosting/kubernetes/helm/tests/test_existing_secret.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]

RELEASE = "existing-secret-test"
EXISTING_SECRET = "my-agenta-secret"

# The chart-managed Secret name is `agenta.fullname`, which is "<release>-<chart>" unless the
# release name already contains the chart name. Keep this in sync with agenta.fullname.
CHART_MANAGED_SECRET = f"{RELEASE}-agenta"

BASE_ARGS = [
    "--set",
    "agenta.webUrl=https://agenta.example.com",
    "--set",
    "agenta.apiUrl=https://agenta.example.com/api",
    "--set",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "--set",
    "agentRunner.enabled=true",
    "--set",
    f"secrets.existingSecret={EXISTING_SECRET}",
    # The admin key has a Secret of its own; tests/test_private_port.py covers it.
    "--set",
    "secrets.existingAdminKeySecret=my-agenta-admin-key",
    # The bundled PostgreSQL subchart must be pointed at the same Secret; the chart's own
    # agenta.validatePgauthSecret fails the render otherwise.
    "--set",
    f"global.postgresql.auth.existingSecret={EXISTING_SECRET}",
]


def render(extra_args: list[str] | None = None) -> list[dict]:
    result = subprocess.run(
        [
            "helm",
            "template",
            RELEASE,
            str(CHART_DIR),
            *BASE_ARGS,
            *(extra_args or []),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def pod_specs(docs: list[dict]) -> list[tuple[str, dict]]:
    """(workload name, pod spec) for every workload the chart renders."""
    specs: list[tuple[str, dict]] = []
    for doc in docs:
        if doc.get("kind") not in ("Deployment", "StatefulSet", "Job", "Pod"):
            continue
        name = doc.get("metadata", {}).get("name", "<unnamed>")
        if doc["kind"] == "Pod":
            specs.append((name, doc["spec"]))
        else:
            specs.append((name, doc["spec"]["template"]["spec"]))
    return specs


def secret_references(docs: list[dict]) -> list[tuple[str, str, str]]:
    """(workload, where, secret name) for every Secret reference in every pod spec."""
    refs: list[tuple[str, str, str]] = []
    for workload, spec in pod_specs(docs):
        containers = list(spec.get("initContainers", [])) + list(
            spec.get("containers", [])
        )
        for container in containers:
            where = f"container {container.get('name')}"
            for entry in container.get("env", []):
                ref = entry.get("valueFrom", {}).get("secretKeyRef")
                if ref and ref.get("name"):
                    refs.append((workload, f"{where} env {entry['name']}", ref["name"]))
            for entry in container.get("envFrom", []):
                ref = entry.get("secretRef")
                if ref and ref.get("name"):
                    refs.append((workload, f"{where} envFrom", ref["name"]))
        for volume in spec.get("volumes", []):
            secret = volume.get("secret")
            if secret and secret.get("secretName"):
                refs.append(
                    (workload, f"volume {volume.get('name')}", secret["secretName"])
                )
    return refs


def collect_failures() -> list[str]:
    """Every way the rendered chart fails to honor `secrets.existingSecret`."""
    failures: list[str] = []
    docs = render()

    # 1. The chart must not create its own Secret when the operator supplies one.
    for doc in docs:
        if (
            doc.get("kind") == "Secret"
            and doc["metadata"]["name"] == CHART_MANAGED_SECRET
        ):
            failures.append(
                f"chart rendered its own Secret {CHART_MANAGED_SECRET} despite secrets.existingSecret"
            )

    # 2. No workload may reference the chart-managed Secret name.
    refs = secret_references(docs)
    for workload, where, name in refs:
        if name == CHART_MANAGED_SECRET:
            failures.append(
                f"{workload}: {where} references the chart-managed Secret {name!r}, "
                f"expected {EXISTING_SECRET!r}"
            )

    # 3. The runner token specifically must come from the operator's Secret, on the runner
    #    Deployment and on every workload the servicesEnv helper feeds (api, services).
    token_refs = {
        workload: name
        for workload, where, name in refs
        if where.endswith("env AGENTA_RUNNER_TOKEN")
    }
    if not token_refs:
        failures.append("no workload references AGENTA_RUNNER_TOKEN")
    for workload, name in sorted(token_refs.items()):
        if name != EXISTING_SECRET:
            failures.append(
                f"{workload}: AGENTA_RUNNER_TOKEN reads Secret {name!r}, expected {EXISTING_SECRET!r}"
            )
    for suffix in ("-runner", "-api", "-services"):
        if not any(workload.endswith(suffix) for workload in token_refs):
            failures.append(
                f"no {suffix.lstrip('-')} workload reads AGENTA_RUNNER_TOKEN"
            )

    # 4. agentRunner.auth.tokenSecretRef still wins over both Secret names.
    own_ref_docs = render(
        [
            "--set",
            "agentRunner.auth.tokenSecretRef.name=runner-only-secret",
            "--set",
            "agentRunner.auth.tokenSecretRef.key=token",
        ]
    )
    for workload, where, name in secret_references(own_ref_docs):
        if where.endswith("env AGENTA_RUNNER_TOKEN") and name != "runner-only-secret":
            failures.append(
                f"{workload}: agentRunner.auth.tokenSecretRef ignored, reads {name!r}"
            )

    return failures


def failure_report(failures: list[str]) -> str:
    return "secrets.existingSecret is not honored:\n" + "\n".join(
        f"  - {failure}" for failure in failures
    )


def test_existing_secret_is_honored() -> None:
    """pytest entry point. The module also runs standalone; both call collect_failures().

    The offending workload and Secret names belong in the assertion, not in a log line. They
    are Kubernetes Secret RESOURCE names rather than secret material, and a failure is
    unactionable without them: whoever reads it needs to know which reference points at the
    wrong Secret.
    """
    failures = collect_failures()
    assert not failures, failure_report(failures)


OWN_DATABASE_SECRET = "global.postgresql.auth.existingSecret=database-only"
PASSWORD_FILES = "postgresql.auth.usePasswordFiles=true"
CHART_SECRETS = [
    "secrets.existingSecret=",
    "secrets.existingAdminKeySecret=",
    "global.postgresql.auth.existingSecret=",
    PASSWORD_FILES,
    f"agenta.adminKey={'a' * 40}",
    f"agenta.maintenanceKey={'b' * 40}",
    f"agenta.secretTokenKey={'c' * 40}",
    f"agenta.cryptKey={'d' * 40}",
    f"agenta.servicesInternalKey={'e' * 40}",
    f"agenta.runnerToken={'f' * 40}",
    f"supertokens.apiKey={'g' * 40}",
    f"postgres.password={'h' * 40}",
]


def database_secret_volumes(docs: list[dict]) -> list[str]:
    """The Secrets that the bundled PostgreSQL pod mounts."""
    [database] = [
        doc
        for doc in docs
        if doc["kind"] == "StatefulSet"
        and doc["metadata"]["name"].endswith("-postgresql")
    ]
    volumes = database["spec"]["template"]["spec"].get("volumes", [])
    return [volume["secret"]["secretName"] for volume in volumes if "secret" in volume]


def test_the_database_mounts_no_secret_by_default() -> None:
    assert database_secret_volumes(render()) == []


def test_password_files_need_a_secret_of_the_database() -> None:
    refused = (
        [PASSWORD_FILES],
        ["postgresql.auth.usePasswordFiles=yes"],
        [PASSWORD_FILES, "global.postgresql.auth.existingSecret=my-agenta-admin-key"],
        # Without the global name, the subchart reads its own setting. These are the
        # Secrets that the chart makes.
        [*CHART_SECRETS, f"postgresql.auth.existingSecret={CHART_MANAGED_SECRET}"],
        [
            *CHART_SECRETS,
            f"postgresql.auth.existingSecret={CHART_MANAGED_SECRET}-admin-key",
        ],
    )
    for values in refused:
        try:
            render([arg for value in values for arg in ("--set", value)])
        except subprocess.CalledProcessError as error:
            assert "Set postgresql.auth.usePasswordFiles=false" in error.stderr
        else:
            raise AssertionError(f"the database pod mounts other keys: {values[-1]}")
    own_name = [*CHART_SECRETS, "postgresql.auth.existingSecret=own"]
    own = render([arg for value in own_name for arg in ("--set", value)])
    assert database_secret_volumes(own) == ["own"]
    own = render(["--set", PASSWORD_FILES, "--set", OWN_DATABASE_SECRET])
    assert database_secret_volumes(own) == ["database-only"]
    database = "postgresql://user:placeholder@db.example.com:5432/agenta"
    external = [
        "postgresql.enabled=false",
        f"postgresql.external.uriCore={database}",
        f"postgresql.external.uriTracing={database}",
        f"postgresql.external.uriSupertokens={database}",
    ]
    render([arg for value in (PASSWORD_FILES, *external) for arg in ("--set", value)])


if __name__ == "__main__":
    test_the_database_mounts_no_secret_by_default()
    test_password_files_need_a_secret_of_the_database()
    _failures = collect_failures()
    if _failures:
        raise SystemExit(failure_report(_failures))
    print("OK: every Secret reference honors secrets.existingSecret.")
