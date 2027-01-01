# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""AGENTA_SECRET_TOKEN_KEY reaches the api and the two workers, and nothing else.

Only these workloads need the key. This test pins the holders in each install method:

- the chart, with the chart's own Secret and with an existing Secret;
- every Compose file and the env examples;
- the Railway template and scripts.

The key is optional: an install that does not set it renders and starts as before.

Run: uv run hosting/kubernetes/helm/tests/test_secret_token_key.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_compose_private_port import (  # noqa: E402
    ENV_EXAMPLES,
    HOSTING_DIR,
    RAILWAY_TEMPLATE,
)
from test_compose_secret_lists import compose_files, reads, resolve  # noqa: E402
from test_private_port import (  # noqa: E402
    EXISTING_SECRET_ARGS,
    FULLNAME,
    KEY_ARGS,
    containers,
    helm,
    one,
    refusal,
)
from test_supertokens_api_key import render_notes  # noqa: E402

KEY = "AGENTA_SECRET_TOKEN_KEY"
SECTIONS = (
    "api",
    "workerStreams",
    "workerQueues",
    "services",
    "cron",
    "alembic",
    "supertokens",
    "webMobile",
    "agentRunner",
    # The chart checks every section, so also one that this list does not know.
    "aNewWorkload",
)
VALUE = "agenta.secretTokenKey"
GOOD = "test-secret-token-key-0123456789abcdef"  # gitleaks:allow
HOLDERS = {"api", "worker-streams", "worker-queues"}
WITH_KEY = KEY_ARGS | {VALUE: GOOD}
EXISTING = (*EXISTING_SECRET_ARGS, "secrets.existingAdminKeySecret=my-admin-key")


def docs_of(*sets: str, keys: dict[str, str]) -> list[dict]:
    result = helm(*sets, "agentRunner.enabled=true", keys=keys)
    assert result.returncode == 0, result.stderr
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def references(docs: list[dict]) -> dict[str, dict]:
    """The Secret reference of each workload that reads the key."""
    found = {}
    for workload, container in containers(docs):
        for entry in container.get("env", []):
            ref = entry.get("valueFrom", {}).get("secretKeyRef", {})
            if entry["name"] == KEY or ref.get("key") == KEY:
                found[workload.removeprefix(f"{FULLNAME}-")] = ref
    return found


def test_the_chart_gives_the_key_to_the_api_and_the_workers() -> None:
    docs = docs_of(keys=WITH_KEY)

    ref = {"name": FULLNAME, "key": KEY}
    assert references(docs) == dict.fromkeys(HOLDERS, ref)
    assert one(docs, "Secret", FULLNAME)["stringData"][KEY] == GOOD


def test_the_chart_renders_without_the_key() -> None:
    docs = docs_of(keys=KEY_ARGS)

    assert references(docs) == {}
    assert KEY not in one(docs, "Secret", FULLNAME)["stringData"]


def test_an_existing_secret_may_lack_the_key() -> None:
    ref = {"name": "my-agenta-secret", "key": KEY, "optional": True}

    assert references(docs_of(*EXISTING, keys={})) == dict.fromkeys(HOLDERS, ref)


def test_the_chart_refuses_a_weak_or_reused_key() -> None:
    for bad, problem in (
        ("replace-me", "must have at least 32 characters"),
        ("k" * 31, "must have at least 32 characters"),
        (" " + "k" * 40, "must not start or end with white space"),
    ):
        assert f"{VALUE} {problem}" in refusal(keys=KEY_ARGS | {VALUE: bad})
    for other in (
        "authKey",
        "cryptKey",
        "servicesInternalKey",
        "runnerToken",
        "adminKey",
        "maintenanceKey",
    ):
        message = refusal(keys=WITH_KEY | {f"agenta.{other}": GOOD})
        assert "must not have the value of agenta." in message
        assert GOOD not in message


def test_a_workload_list_without_the_key_still_renders() -> None:
    """The key is optional: the workload does not get it, and the install notes say so."""
    sets = (
        "secretAccess.keys.workerQueues={AGENTA_AUTH_KEY,AGENTA_CRYPT_KEY,"
        "POSTGRES_PASSWORD,REDIS_VOLATILE_PASSWORD,REDIS_DURABLE_PASSWORD,"
        "AGENTA_RUNNER_TOKEN}"
    )
    warning = "secretAccess.keys.{} does not list " + KEY

    assert set(references(docs_of(sets, keys=WITH_KEY))) == HOLDERS - {"worker-queues"}
    core_key = f"supertokens.apiKey={KEY_ARGS['supertokens.apiKey']}"
    notes = render_notes(["--set", core_key, "--set", sets])
    assert warning.format("workerQueues") in notes
    assert warning.format("workerStreams") not in notes
    assert "does not list" not in render_notes(["--set", core_key])


def test_no_workload_takes_the_key_from_its_own_env() -> None:
    for section in SECTIONS:
        for setting in (f"env.{KEY}={GOOD}", f"extraEnv[0].name={KEY}"):
            message = refusal(f"{section}.{setting}")
            source = f"{section}.{'env' if setting.startswith('env.') else 'extraEnv'}"
            assert f"{KEY} must not be set in {source}." in message
            assert GOOD not in message
    assert f"{KEY} must not be set in api.env" in refusal(
        *EXISTING, f"api.env.{KEY}={GOOD}", keys={}
    )


def test_the_legacy_maps_cannot_carry_the_key() -> None:
    for name in ("oauth", "llmProviders"):
        assert f"{KEY} must not be set in secrets.{name}" in refusal(
            f"secrets.{name}.{KEY}={GOOD}"
        )


def test_compose_gives_the_key_to_the_api_and_the_workers() -> None:
    files = [path for path in compose_files() if "otel" not in path.name]
    assert len(files) == 7, files
    for path in files:
        holders = set()
        for name in yaml.safe_load(path.read_text())["services"]:
            service = resolve(path, name)
            assert not service["env_file"], (path, name)
            names = set(service["environment"])
            for var, value in service["environment"].items():
                names |= reads(var, value)
            if KEY in names or KEY in yaml.safe_dump(service["others"]):
                holders.add(name)
        assert holders == HOLDERS, path


def test_env_examples_leave_the_key_empty() -> None:
    assert ENV_EXAMPLES
    for path in ENV_EXAMPLES:
        assert path.read_text().splitlines().count(f"{KEY}=") == 1, path


def test_railway_gives_the_key_to_the_api_and_the_workers() -> None:
    template = json.loads(RAILWAY_TEMPLATE.read_text())
    assert template["secrets"][KEY]["generate"] == "openssl-rand-hex-32"
    holders = {
        name
        for name, service in template["services"].items()
        if KEY in json.dumps(service)
    }
    assert holders == HOLDERS
    for name in HOLDERS:
        assert template["services"][name]["variables"][KEY] == {"secret": KEY}

    scripts = HOSTING_DIR / "railway/oss/scripts"
    configure = (scripts / "configure.sh").read_text()
    blocks = configure.split("\n    set_vars ")[1:]
    assert {b.split()[0] for b in blocks if f'{KEY}="${KEY}"' in b} == HOLDERS
    assert configure.count("    resolve_secret_token_key\n") == 1

    preview = (scripts / "preview-clone-create.sh").read_text()
    start = preview.index("apply_ci_secret_token_key() {")
    body = preview[start : preview.index("\n}\n", start)]
    assert "holders=(api worker-streams worker-queues)" in body
    call = preview.index("apply_ci_secret_token_key || die")
    assert call < preview.index("deploy_all ||")


if __name__ == "__main__":
    tests = [
        value
        for name, value in sorted(globals().items())
        if name.startswith("test_") and callable(value)
    ]
    for test in tests:
        test()
    print(f"OK: {len(tests)} secret token key checks passed.")
