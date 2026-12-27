"""Every bundled SuperTokens core gets its key as API_KEYS, from the value the API reads.

The core image reads its key from API_KEYS. Only the API calls the core in Compose.
It reads SUPERTOKENS_API_KEY. In the Compose files, the core and every caller get the key from the
same interpolation, so a shell value cannot give them different keys, and Compose stops
when the key is unset or empty. The Railway template
and configure script use one shared value. The Helm chart has its own rendered test.
"""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

_REPO = Path(__file__).resolve().parents[5]
_COMPOSE = _REPO / "hosting" / "docker-compose"
_EDITIONS = ("oss", "ee")
_RAILWAY = _REPO / "hosting" / "railway" / "oss"
_REQUIRED = {
    "oss/docker-compose.dev.yml",
    "oss/docker-compose.gh.yml",
    "oss/docker-compose.gh.local.yml",
    "oss/docker-compose.gh.ssl.yml",
    "ee/docker-compose.dev.yml",
    "ee/docker-compose.gh.yml",
    "ee/docker-compose.gh.local.yml",
}
# Gitignored overrides that compose merges over a base file.
_LOCAL_OVERRIDE = re.compile(r"docker-compose\.[^.]+\.[^.]+\.local\.yml")


_BACKGROUND_SERVICES = ("worker-streams", "worker-queues", "cron")
_KEY_SOURCE = "${SUPERTOKENS_API_KEY:?SUPERTOKENS_API_KEY is required}"


def _environment(service: dict) -> dict:
    environment = service.get("environment") or {}
    if isinstance(environment, dict):
        return environment
    return dict(entry.split("=", 1) for entry in environment)


def test_core_reads_api_keys_from_the_variable_the_api_reads():
    found = {}
    for edition in _EDITIONS:
        for path in sorted((_COMPOSE / edition).glob("docker-compose.*.yml")):
            if _LOCAL_OVERRIDE.fullmatch(path.name):
                continue
            services = yaml.safe_load(path.read_text()).get("services") or {}
            if isinstance(services.get("supertokens"), dict):
                found[f"{edition}/{path.name}"] = services

    missing = _REQUIRED - set(found)
    assert not missing, sorted(missing)

    for relative, services in sorted(found.items()):
        core = services["supertokens"]

        assert _environment(core).get("API_KEYS") == _KEY_SOURCE, relative
        # Compose fills these from the shell or the --env-file file, the same source
        # for the core and for every caller. An env_file value would lose to a shell
        # value on the core side only.
        assert (
            _environment(services["api"]).get("SUPERTOKENS_API_KEY") == _KEY_SOURCE
        ), relative
        for name in _BACKGROUND_SERVICES:
            assert "SUPERTOKENS_API_KEY" not in _environment(services[name]), (
                relative,
                name,
            )


def test_railway_template_gives_the_core_and_its_callers_one_key():
    template = json.loads((_RAILWAY / "template" / "template.json").read_text())
    services = template["services"]
    shared = {"secret": "SUPERTOKENS_API_KEY"}

    assert "SUPERTOKENS_API_KEY" in template["secrets"]
    assert services["supertokens"]["variables"].get("API_KEYS") == shared

    callers = [
        name
        for name, service in services.items()
        if "SUPERTOKENS_CONNECTION_URI" in (service.get("variables") or {})
    ]
    assert "api" in callers, callers
    for name in callers:
        assert services[name]["variables"].get("SUPERTOKENS_API_KEY") == shared, name


def _set_vars_blocks(script: str) -> dict[str, str]:
    """service name -> the text of its `set_vars <service> \\ ...` call."""

    blocks = {}
    for match in re.finditer(r"set_vars (\S+) \\\n((?:.*\\\n)*.*)", script):
        blocks[match.group(1)] = match.group(2)
    return blocks


def test_railway_configure_gives_the_core_and_the_api_one_key():
    script = (_RAILWAY / "scripts" / "configure.sh").read_text()
    blocks = _set_vars_blocks(script)

    # main() resolves the key before the first service gets it.
    main = script[script.index("\nmain() {") :]
    assert main.index("    resolve_supertokens_api_key\n") < main.index("set_vars api")

    assert 'API_KEYS="$SUPERTOKENS_API_KEY"' in blocks["supertokens"]
    for name in ("api", "worker-streams", "worker-queues", "cron"):
        assert 'SUPERTOKENS_API_KEY="$SUPERTOKENS_API_KEY"' in blocks[name], name


# Sources configure.sh with stub commands: `railway_call` logs each call and answers the
# API service's variable list from $API_VARIABLES, one answer per call, separated by "|".
_RAILWAY_HARNESS = r"""
source "$CONFIGURE"
railway() { :; }
openssl() { echo generated-key; }
railway_call() {
    printf '%s\n' "$*" >> "$CALLS"
    case "$*" in
        "variable list --json --service api"*)
            local n
            n=$(grep -c '^variable list --json --service api' "$CALLS")
            printf '%s' "$(cut -d'|' -f"$n" <<<"$API_VARIABLES")"
            ;;
    esac
}
"""


def _run_configure(tmp_path, command: str, *, api_variables: str, env=None):
    calls = tmp_path / "calls.log"
    calls.write_text("")
    result = subprocess.run(
        ["bash", "-c", _RAILWAY_HARNESS + command],
        capture_output=True,
        text=True,
        env={
            "PATH": os.environ["PATH"],
            "CONFIGURE": str(_RAILWAY / "scripts" / "configure.sh"),
            "CALLS": str(calls),
            "API_VARIABLES": api_variables,
            **(env or {}),
        },
    )
    return result, calls.read_text().splitlines()


_PRINT_KEY = (
    'API_VARIABLES_JSON="$API_VARIABLES"; resolve_supertokens_api_key; '
    'printf "KEY=%s" "$SUPERTOKENS_API_KEY"'
)


def test_railway_key_from_the_operator_wins(tmp_path):
    result, calls = _run_configure(
        tmp_path,
        _PRINT_KEY,
        api_variables='{"SUPERTOKENS_API_KEY": "live-key"}',
        env={"SUPERTOKENS_API_KEY": "operator-key"},
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("KEY=operator-key")
    assert calls == []


def test_railway_key_already_on_the_api_is_reused(tmp_path):
    result, _ = _run_configure(
        tmp_path, _PRINT_KEY, api_variables='{"SUPERTOKENS_API_KEY": "live-key"}'
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("KEY=live-key")


def test_railway_key_is_generated_when_none_exists(tmp_path):
    result, _ = _run_configure(tmp_path, _PRINT_KEY, api_variables="{}")

    assert result.returncode == 0, result.stderr
    assert result.stdout.endswith("KEY=generated-key")


def test_railway_configure_stops_before_any_write_when_the_key_read_fails(tmp_path):
    result, calls = _run_configure(
        tmp_path,
        'main; echo "MAIN-FINISHED"',
        api_variables="not-json",
        env={
            "RAILWAY_TOKEN": "test",
            "AGENTA_AUTH_KEY": "a" * 64,
            "AGENTA_CRYPT_KEY": "b" * 64,
            "AGENTA_SERVICES_INTERNAL_KEY": "c" * 64,
            "AGENTA_RUNNER_TOKEN": "d" * 64,
        },
    )

    assert result.returncode != 0
    assert "MAIN-FINISHED" not in result.stdout
    assert "Unable to read the variables of the Railway API service" in result.stderr
    assert [c for c in calls if c.startswith("variable list")] == [
        "variable list --json --service api --environment staging",
    ]
    assert not [
        c for c in calls if c.startswith(("variable set", "variable delete", "domain"))
    ]


def test_railway_configure_reads_the_api_variables_once(tmp_path):
    result, calls = _run_configure(
        tmp_path,
        # The healthcheck step needs the Railway GraphQL API; not part of this test.
        "clear_healthcheck() { :; }; main",
        api_variables='{"SUPERTOKENS_API_KEY": "live-key"}',
        env={
            "RAILWAY_TOKEN": "test",
            "AGENTA_AUTH_KEY": "a" * 64,
            "AGENTA_CRYPT_KEY": "b" * 64,
            "AGENTA_SERVICES_INTERNAL_KEY": "c" * 64,
            "AGENTA_RUNNER_TOKEN": "d" * 64,
        },
    )

    assert result.returncode == 0, result.stderr
    reads = [c for c in calls if c.startswith("variable list --json --service api")]
    assert len(reads) == 1
    core = [c for c in calls if c.startswith("variable set --service supertokens")]
    assert core and "API_KEYS=live-key" in core[0]


def _compose_config(
    tmp_path, relative: str, shell: dict, file_key: str | None
) -> subprocess.CompletedProcess:
    """`docker compose config` with the example env file plus `file_key` as --env-file
    and env_file, and `shell` as the shell environment. With `file_key` None the env
    file has no SUPERTOKENS_API_KEY line at all."""

    edition, name = relative.split("/")
    stage = "dev" if ".dev." in name else "gh"
    example = (_COMPOSE / edition / f"env.{edition}.{stage}.example").read_text()
    lines = [
        line
        for line in example.splitlines()
        if not line.startswith("SUPERTOKENS_API_KEY=")
    ]
    if file_key is not None:
        lines.append(f"SUPERTOKENS_API_KEY={file_key}")
    env_file = tmp_path / "env"
    env_file.write_text("\n".join(lines) + "\n")
    return subprocess.run(
        [
            "docker",
            "compose",
            "-f",
            str(_COMPOSE / relative),
            "--env-file",
            str(env_file),
            "config",
            "--format",
            "json",
        ],
        capture_output=True,
        text=True,
        env={
            "PATH": os.environ["PATH"],
            "HOME": os.environ.get("HOME", "/tmp"),
            "ENV_FILE": str(env_file),
            "AGENTA_SERVICES_INTERNAL_KEY": "test",
            **shell,
        },
    )


def _compose_keys(tmp_path, relative: str, shell: dict) -> dict:
    """The key each service gets, with a key in the env file."""

    result = _compose_config(
        tmp_path, relative, shell, "from-file-key-0000000000000000"
    )
    assert result.returncode == 0, result.stderr
    services = json.loads(result.stdout)["services"]
    # Include values inherited from env_file and extends.
    for name, service in services.items():
        environment = service.get("environment") or {}
        if name != "api":
            assert not environment.get("SUPERTOKENS_API_KEY"), (relative, name)
        if name != "supertokens":
            assert not environment.get("API_KEYS"), (relative, name)
    return {
        "api": services["api"]["environment"].get("SUPERTOKENS_API_KEY"),
        "supertokens": services["supertokens"]["environment"].get("API_KEYS"),
    }


def _has_docker_compose() -> bool:
    if not shutil.which("docker"):
        return False
    return (
        subprocess.run(["docker", "compose", "version"], capture_output=True).returncode
        == 0
    )


@pytest.mark.skipif(not _has_docker_compose(), reason="needs docker compose")
@pytest.mark.parametrize("relative", sorted(_REQUIRED))
@pytest.mark.parametrize(
    "shell, expected",
    [
        ({}, "from-file-key-0000000000000000"),
        (
            {"SUPERTOKENS_API_KEY": "from-shell-key-000000000000000"},
            "from-shell-key-000000000000000",
        ),
    ],
    ids=["file", "other-shell"],
)
def test_compose_gives_the_core_and_its_callers_one_value(
    tmp_path, relative, shell, expected
):
    keys = _compose_keys(tmp_path, relative, shell)

    assert set(keys.values()) == {expected}, keys


@pytest.mark.skipif(not _has_docker_compose(), reason="needs docker compose")
@pytest.mark.parametrize("relative", sorted(_REQUIRED))
@pytest.mark.parametrize(
    "shell, file_key",
    [
        ({}, None),
        ({}, ""),
        ({"SUPERTOKENS_API_KEY": ""}, "from-file-key-0000000000000000"),
    ],
    ids=["missing", "empty-file", "empty-shell"],
)
def test_compose_stops_without_a_key(tmp_path, relative, shell, file_key):
    result = _compose_config(tmp_path, relative, shell, file_key)

    assert result.returncode != 0
    assert "SUPERTOKENS_API_KEY is required" in result.stderr
