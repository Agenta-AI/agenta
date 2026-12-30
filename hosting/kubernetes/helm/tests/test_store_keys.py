# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Which store keys the API and the workers get.

A signing key selects SeaweedFS as the store, in this chart or outside it. The API and the
workers then need the JWT key too, from the chart's Secret or from the operator's own one.

Run: uv run hosting/kubernetes/helm/tests/test_store_keys.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import yaml

HELM_DIR = Path(__file__).resolve().parents[1]
STORE_ENV = ("AGENTA_STORE_SIGNING_KEY", "AGENTA_STORE_JWT_PRIVATE_KEY")
STORE_APPS = ("api", "worker-streams", "worker-queues")

BASE = {
    "agenta.webUrl": "https://agenta.example.com",
    "agenta.apiUrl": "https://agenta.example.com/api",
    "agenta.servicesUrl": "https://agenta.example.com/services",
    "store.enabled": "true",
    "store.endpointUrl": "https://store.example.com",
    "store.seaweedfs.enabled": "false",
}
OWN_SECRET = {
    "secrets.existingSecret": "my-secret",
    "secrets.existingAdminKeySecret": "my-admin-secret",
    "global.postgresql.auth.existingSecret": "my-secret",
}
CHART_SECRET = {
    "agenta.authKey": "a" * 32,
    "agenta.adminKey": "b" * 32,
    "agenta.maintenanceKey": "c" * 32,
    "agenta.secretTokenKey": "i" * 32,
    "agenta.cryptKey": "d" * 32,
    "agenta.servicesInternalKey": "e" * 32,
    "agenta.runnerToken": "f" * 32,
    "supertokens.apiKey": "g" * 32,
    "postgres.password": "h" * 32,
    "store.accessKey": "access",
    "store.secretKey": "secret",
}


def store_env(values: dict[str, str]) -> dict[str, dict[str, dict]]:
    """workload -> variable name -> entry, for the `AGENTA_STORE_*` variables."""
    args = [f"--set={key}={value}" for key, value in {**BASE, **values}.items()]
    result = subprocess.run(
        ["helm", "template", "store-test", str(HELM_DIR), *args],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    found = {}
    for doc in yaml.safe_load_all(result.stdout):
        if not doc or doc.get("kind") != "Deployment":
            continue
        for app in STORE_APPS:
            if doc["metadata"]["name"].endswith(f"-{app}"):
                container = doc["spec"]["template"]["spec"]["containers"][0]
                found[app] = {
                    entry["name"]: entry
                    for entry in container["env"]
                    if entry["name"].startswith("AGENTA_STORE_")
                }
    assert set(found) == set(STORE_APPS), sorted(found)
    return found


def assert_keys_from(env: dict[str, dict[str, dict]], secret: str) -> None:
    for app, entries in env.items():
        for name in STORE_ENV:
            assert name in entries, f"{app} gets no {name}"
            reference = entries[name]["valueFrom"]["secretKeyRef"]
            assert reference == {"name": secret, "key": name}, (app, reference)


def test_a_bundled_store_gets_the_jwt_key_from_the_own_secret() -> None:
    values = {"store.signingKey": "in-secret", "store.seaweedfs.enabled": "true"}
    assert_keys_from(store_env({**OWN_SECRET, **values}), "my-secret")


def test_a_seaweedfs_outside_the_chart_gets_the_jwt_key() -> None:
    values = {
        "store.signingKey": "signing",
        "store.jwtPrivateKey": "pem",
        "store.jwtIssuer": "https://agenta.example.com/api",
    }
    env = store_env({**CHART_SECRET, **values})
    assert_keys_from(env, "store-test-agenta")
    for entries in env.values():
        assert (
            entries["AGENTA_STORE_JWT_ISSUER"]["value"]
            == "https://agenta.example.com/api"
        )


def test_a_remote_s3_store_gets_neither_key() -> None:
    for values in (CHART_SECRET, OWN_SECRET):
        for app, entries in store_env(values).items():
            assert not set(STORE_ENV) & set(entries), (app, sorted(entries))


if __name__ == "__main__":
    for name, test in list(globals().items()):
        if name.startswith("test_"):
            test()
    print("OK: the store keys reach the API and the workers.")
