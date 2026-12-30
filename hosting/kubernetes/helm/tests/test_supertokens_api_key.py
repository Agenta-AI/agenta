# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Rendered-chart guard for the SuperTokens core API key.

The SuperTokens core image reads its key from API_KEYS. The API and the core read the same
Secret key, each under the name it expects. The chart refuses a key the core would reject
at startup (shorter than 20 characters, or other characters than letters, digits, "=" and
"-"). With the bundled core and a chart-managed Secret, the chart refuses to render
without a key or with the placeholder "replace-me". A change of the
chart-managed key changes a checksum annotation (of the whole rendered Secret, not of the
key alone) on the core and on the pods that call it, so helm upgrade restarts them.

NOTES.txt is not part of `helm template` output, so the notes check renders a copy of the
chart whose NOTES.txt is a named template, as test_notes_default_secrets.py does.

Run: uv run hosting/kubernetes/helm/tests/test_supertokens_api_key.py
Requires the `helm` binary on PATH.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

CHART_DIR = Path(__file__).resolve().parents[1]
RELEASE = "st-key-test"
SECRET = f"{RELEASE}-agenta"
VALID_KEY = "test-only-supertokens-core-key-0000"  # gitleaks:allow

BASE_ARGS = [
    "--set",
    "agenta.webUrl=https://agenta.example.com",
    "--set",
    "agenta.apiUrl=https://agenta.example.com/api",
    "--set",
    "agenta.servicesUrl=https://agenta.example.com/services",
    "--set",
    "agenta.authKey=test-auth-key",
    "--set",
    "agenta.adminKey=test-admin-key-0123456789abcdef0123",  # gitleaks:allow
    "--set",
    "agenta.maintenanceKey=test-maintenance-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.secretTokenKey=test-secret-token-key-0123456789abcdef",  # gitleaks:allow
    "--set",
    "agenta.cryptKey=test-crypt-key",
    "--set",
    "agenta.servicesInternalKey=test-services-internal-key",
    "--set",
    "agenta.runnerToken=test-runner-token",
    "--set",
    "postgres.password=test-postgres-password",
]
KEY_ARGS = ["--set", f"supertokens.apiKey={VALID_KEY}"]


def helm_template(extra_args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["helm", "template", RELEASE, str(CHART_DIR), *BASE_ARGS, *extra_args],
        capture_output=True,
        text=True,
    )


def render(extra_args: list[str]) -> list[dict]:
    result = helm_template(extra_args)
    assert result.returncode == 0, result.stderr
    return [doc for doc in yaml.safe_load_all(result.stdout) if doc]


def container_env(docs: list[dict], workload: str) -> dict[str, dict]:
    for doc in docs:
        if doc.get("kind") != "Deployment":
            continue
        if doc["metadata"]["name"] != f"{RELEASE}-agenta-{workload}":
            continue
        container = doc["spec"]["template"]["spec"]["containers"][0]
        return {entry["name"]: entry for entry in container.get("env", [])}
    raise AssertionError(f"no Deployment for {workload}")


def secret_ref(entry: dict) -> tuple[str, str]:
    ref = entry["valueFrom"]["secretKeyRef"]
    return ref["name"], ref["key"]


NOTES_REQUIRED = "SUPERTOKENS_API_KEY          # with the bundled SuperTokens core"
NOTES_MANIFEST = "notes-test.yaml"


def render_notes(extra_args: list[str]) -> str:
    with tempfile.TemporaryDirectory() as workdir:
        chart = Path(workdir) / "chart"
        shutil.copytree(CHART_DIR, chart, ignore=shutil.ignore_patterns("tests"))
        templates = chart / "templates"
        notes = (templates / "NOTES.txt").read_text()
        (templates / "NOTES.txt").unlink()
        (templates / "_notes-test.tpl").write_text(
            '{{- define "notes-test.notes" -}}' + notes + "{{- end -}}"
        )
        (templates / NOTES_MANIFEST).write_text(
            '{{ dict "notes" (include "notes-test.notes" .) | toJson }}'
        )
        result = subprocess.run(
            [
                "helm",
                "template",
                RELEASE,
                str(chart),
                "--show-only",
                f"templates/{NOTES_MANIFEST}",
                *BASE_ARGS,
                *extra_args,
            ],
            capture_output=True,
            text=True,
        )
    assert result.returncode == 0, result.stderr
    lines = [
        line
        for line in result.stdout.splitlines()
        if line and not line.startswith(("---", "#"))
    ]
    return json.loads("\n".join(lines))["notes"]


EXISTING_SECRET_ARGS = [
    "--set",
    "secrets.existingSecret=my-secret",
    "--set",
    "secrets.existingAdminKeySecret=my-agenta-admin-key",
    "--set",
    "global.postgresql.auth.existingSecret=my-secret",
]
EXTERNAL_CORE_ARGS = [
    "--set",
    "supertokens.enabled=false",
    "--set",
    "supertokens.external.uri=http://supertokens.example.com:3567",
]


def test_missing_key_fails_the_render() -> None:
    for args in ([], ["--set", "supertokens.apiKey=replace-me"]):
        result = helm_template(args)
        assert result.returncode != 0, args
        assert "supertokens.apiKey" in result.stderr, result.stderr
        assert "required secret(s) missing" in result.stderr, result.stderr


def test_external_core_or_existing_secret_needs_no_chart_key() -> None:
    render(EXTERNAL_CORE_ARGS)
    render(EXISTING_SECRET_ARGS)


SECRET_LOOKUP = 'lookup "v1" "Secret" .Release.Namespace $secrets.existingSecret'


def render_with_secret(
    stub: str, extra_args: list[str] | None = None
) -> subprocess.CompletedProcess[str]:
    """Render a copy of the chart whose Secret lookup returns `stub`. `helm template`
    cannot reach a cluster, so lookup is always empty there."""

    with tempfile.TemporaryDirectory() as workdir:
        chart = Path(workdir) / "chart"
        shutil.copytree(CHART_DIR, chart, ignore=shutil.ignore_patterns("tests"))
        validations = chart / "templates" / "_validations.tpl"
        text = validations.read_text()
        assert text.count(SECRET_LOOKUP) == 1
        validations.write_text(text.replace(SECRET_LOOKUP, stub))
        return subprocess.run(
            [
                "helm",
                "template",
                RELEASE,
                str(chart),
                *BASE_ARGS,
                *EXISTING_SECRET_ARGS,
                *(extra_args or []),
            ],
            capture_output=True,
            text=True,
        )


NO_KEY = 'dict "data" (dict "AGENTA_AUTH_KEY" "eA==")'


def test_existing_secret_without_the_key_fails_the_render() -> None:
    for stub in (
        NO_KEY,
        'dict "data" (dict "SUPERTOKENS_API_KEY" "c2hvcnQta2V5")',
        'dict "data" (dict "SUPERTOKENS_API_KEY" "")',
        'dict "metadata" (dict "name" "my-secret")',
    ):
        result = render_with_secret(stub)
        assert result.returncode != 0, stub
        assert "has no valid SUPERTOKENS_API_KEY" in result.stderr, result.stderr


def test_existing_secret_with_the_key_or_not_found_renders() -> None:
    # A found Secret with the key, and no Secret found (helm template, dry run,
    # or a Secret not created yet).
    valid = 'dict "data" (dict "SUPERTOKENS_API_KEY" "dGVzdC1vbmx5LXN1cGVydG9rZW5zLWNvcmUta2V5LTAwMDA=")'  # gitleaks:allow
    for stub in (valid, "dict"):
        result = render_with_secret(stub)
        assert result.returncode == 0, (stub, result.stderr)
    # An external core does not need the key in the Secret.
    result = render_with_secret(NO_KEY, EXTERNAL_CORE_ARGS)
    assert result.returncode == 0, result.stderr


LOOKUP_CALLED = "the chart called lookup for the Secret"
LOOKUP_OFF_ARGS = ["--set", "secrets.lookupEnabled=false"]


def test_the_secret_lookup_is_on_unless_the_switch_is_false() -> None:
    # The stub stands for a cluster that forbids the read: Helm stops the render
    # there, and a template cannot catch it.
    forbidden = f'fail "{LOOKUP_CALLED}"'
    for args in ([], ["--set", "secrets.lookupEnabled=true"]):
        result = render_with_secret(forbidden, args)
        assert result.returncode != 0, args
        assert LOOKUP_CALLED in result.stderr, result.stderr

    result = render_with_secret(forbidden, LOOKUP_OFF_ARGS)
    assert result.returncode == 0, result.stderr
    # With the switch off, the chart does not check the key in the Secret.
    result = render_with_secret(NO_KEY, LOOKUP_OFF_ARGS)
    assert result.returncode == 0, result.stderr


def test_the_switch_must_be_a_boolean() -> None:
    for flag, value in (
        ("--set-string", "no"),
        ("--set-string", "false"),
        ("--set-json", "null"),
    ):
        result = helm_template(
            EXISTING_SECRET_ARGS + [flag, f"secrets.lookupEnabled={value}"]
        )
        assert result.returncode != 0, value
        assert "lookupEnabled" in result.stderr, result.stderr


def test_notes_list_the_key_as_required_with_an_existing_secret() -> None:
    assert NOTES_REQUIRED in render_notes(EXISTING_SECRET_ARGS)
    assert NOTES_REQUIRED not in render_notes(EXISTING_SECRET_ARGS + EXTERNAL_CORE_ARGS)


def test_core_reads_api_keys_from_the_shared_secret_key() -> None:
    docs = render(KEY_ARGS)

    core = container_env(docs, "supertokens")
    assert "API_KEYS" in core
    assert secret_ref(core["API_KEYS"]) == (SECRET, "SUPERTOKENS_API_KEY")
    # The core does not start from a Secret without the key.
    assert "optional" not in core["API_KEYS"]["valueFrom"]["secretKeyRef"]
    assert "SUPERTOKENS_API_KEY" not in core

    api = container_env(docs, "api")
    assert secret_ref(api["SUPERTOKENS_API_KEY"]) == (SECRET, "SUPERTOKENS_API_KEY")

    secrets = [
        d for d in docs if d["kind"] == "Secret" and d["metadata"]["name"] == SECRET
    ]
    assert secrets[0]["stringData"]["SUPERTOKENS_API_KEY"] == VALID_KEY


KEY_WORKLOADS = ("supertokens", "api", "worker-queues", "worker-streams", "cron")
OTHER_KEY = "test-only-supertokens-core-key-1111"  # gitleaks:allow


def key_checksums(docs: list[dict]) -> dict[str, str | None]:
    found = {}
    for doc in docs:
        if doc.get("kind") != "Deployment":
            continue
        workload = doc["metadata"]["name"].removeprefix(f"{RELEASE}-agenta-")
        if workload in KEY_WORKLOADS:
            annotations = doc["spec"]["template"]["metadata"].get("annotations") or {}
            found[workload] = annotations.get("checksum/supertokens-api-key")
    assert set(found) == set(KEY_WORKLOADS), found
    return found


def test_a_key_change_restarts_the_core_and_its_callers() -> None:
    before = key_checksums(render(KEY_ARGS))
    after = key_checksums(render(["--set", f"supertokens.apiKey={OTHER_KEY}"]))

    for workload in KEY_WORKLOADS:
        assert before[workload], workload
        assert before[workload] != after[workload], workload
    # One value on every pod, so the core and its callers restart together.
    assert len(set(before.values())) == 1


def test_the_checksum_is_not_a_hash_of_the_key_alone() -> None:
    checksums = key_checksums(render(KEY_ARGS))
    key_hash = hashlib.sha256(VALID_KEY.encode()).hexdigest()

    assert key_hash not in set(checksums.values())


def test_existing_secret_has_no_key_checksum() -> None:
    docs = render(EXISTING_SECRET_ARGS)
    assert set(key_checksums(docs).values()) == {None}


def test_existing_secret_core_requires_the_key() -> None:
    core = container_env(render(EXISTING_SECRET_ARGS), "supertokens")
    assert secret_ref(core["API_KEYS"]) == ("my-secret", "SUPERTOKENS_API_KEY")
    assert "optional" not in core["API_KEYS"]["valueFrom"]["secretKeyRef"]


def core_container(docs: list[dict]) -> dict:
    for doc in docs:
        if doc.get("kind") == "Deployment" and doc["metadata"]["name"] == (
            f"{RELEASE}-agenta-supertokens"
        ):
            return doc["spec"]["template"]["spec"]["containers"][0]
    raise AssertionError("no Deployment for supertokens")


def run_core_start(
    container: dict, api_keys: str | None
) -> subprocess.CompletedProcess:
    """Run the rendered command and args of the core container under `sh`, with a stub
    image entrypoint that prints its arguments."""

    with tempfile.TemporaryDirectory() as stub_dir:
        stub = Path(stub_dir) / "docker-entrypoint.sh"
        stub.write_text('#!/bin/sh\necho "core started: $*"\n')
        stub.chmod(0o755)
        env = {"PATH": f"{stub_dir}:/usr/bin:/bin"}
        if api_keys is not None:
            env["API_KEYS"] = api_keys
        return subprocess.run(
            [*container["command"], *container["args"]],
            capture_output=True,
            text=True,
            env=env,
        )


def test_core_does_not_start_with_an_empty_key() -> None:
    # Under `helm template` the chart cannot read an existing Secret, so the core
    # container checks the key it gets before the image's entrypoint runs.
    for args in (EXISTING_SECRET_ARGS, KEY_ARGS):
        container = core_container(render(args))
        for key in (None, "", "   ", "\t\n"):
            result = run_core_start(container, key)
            assert result.returncode != 0, (args, repr(key))
            assert "core started" not in result.stdout, (args, repr(key))
            assert "SUPERTOKENS_API_KEY is empty or not set" in result.stderr

        result = run_core_start(container, VALID_KEY)
        assert result.returncode == 0, result.stderr
        assert result.stdout.strip() == "core started: supertokens start"


def test_core_start_check_stays_with_the_secret_lookup_off() -> None:
    # With secrets.lookupEnabled=false nothing reads the Secret at deploy time, so the
    # check in the core container is the one that stops an empty key. The container is
    # the same one that test_core_does_not_start_with_an_empty_key runs.
    container = core_container(render(EXISTING_SECRET_ARGS + LOOKUP_OFF_ARGS))
    assert container == core_container(render(EXISTING_SECRET_ARGS))


def test_invalid_key_fails_the_render() -> None:
    for key in ["short-key", "has_underscore_and_is_long_enough"]:
        result = helm_template(["--set", f"supertokens.apiKey={key}"])
        assert result.returncode != 0, key
        assert "supertokens.apiKey is not a valid" in result.stderr, result.stderr


def test_existing_secret_skips_the_key_check() -> None:
    render(["--set", "supertokens.apiKey=from-secret", *EXISTING_SECRET_ARGS])


if __name__ == "__main__":
    test_core_reads_api_keys_from_the_shared_secret_key()
    test_invalid_key_fails_the_render()
    test_core_does_not_start_with_an_empty_key()
    test_existing_secret_skips_the_key_check()
    test_missing_key_fails_the_render()
    test_external_core_or_existing_secret_needs_no_chart_key()
    test_notes_list_the_key_as_required_with_an_existing_secret()
    test_a_key_change_restarts_the_core_and_its_callers()
    test_the_checksum_is_not_a_hash_of_the_key_alone()
    test_existing_secret_has_no_key_checksum()
    test_existing_secret_core_requires_the_key()
    test_existing_secret_without_the_key_fails_the_render()
    test_existing_secret_with_the_key_or_not_found_renders()
    test_the_secret_lookup_is_on_unless_the_switch_is_false()
    test_the_switch_must_be_a_boolean()
    test_core_start_check_stays_with_the_secret_lookup_off()
    print("OK: the SuperTokens core gets API_KEYS from the shared Secret key.")
