# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Compose and Railway coverage for the api's private port and its two keys.

The api serves its admin and maintenance routes on a second port, the private port.
In Compose every container on the network can connect to that port, so the two keys
are the only gate. This test pins who gets them: the api gets both, cron gets the
maintenance key, and no other container gets one:

- the api names both keys as required, and binds the private port in the image stacks;
- cron calls the private port with the maintenance key and does not get the old key;
- every other container that loads the env file blanks both keys, and a container
  that does not load the env file never names them;
- no stack publishes the private port or points a proxy label at it;
- only the dev stacks serve the private routes on the public port;
- the Railway template gives the keys to the api service only.

Run: uv run hosting/kubernetes/helm/tests/test_compose_private_port.py
"""

from __future__ import annotations

import json
from pathlib import Path

import yaml

HOSTING_DIR = Path(__file__).resolve().parents[3]
COMPOSE_DIR = HOSTING_DIR / "docker-compose"
COMPOSE_FILES = sorted(
    path
    for path in COMPOSE_DIR.glob("*/docker-compose*.yml")
    if path.name != "docker-compose.otel.yml"
)
ENV_EXAMPLES = sorted(COMPOSE_DIR.glob("*/env.*.example"))
RAILWAY_TEMPLATE = HOSTING_DIR / "railway/oss/template/template.json"

KEYS = ("AGENTA_ADMIN_KEY", "AGENTA_MAINTENANCE_KEY")
PORT_SETTING = "AGENTA_API_PRIVATE_PORT"
TEST_STACK_MARKER = "AGENTA_TEST_STACK_ENABLED"
TEST_STACK_SETTING = "AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED"
PRIVATE_BIND = "--bind 0.0.0.0:${AGENTA_API_PRIVATE_PORT:-8001}"
PRIVATE_PORT = "8001"


def services(path: Path) -> dict[str, dict]:
    return yaml.safe_load(path.read_text())["services"]


def environment(service: dict) -> dict[str, str]:
    env = service.get("environment") or {}
    if isinstance(env, list):
        # An entry without "=" passes the value of the shell through.
        env = dict(
            entry.split("=", 1) if "=" in entry else (entry, "<from the shell>")
            for entry in env
        )
    return {name: "" if value is None else str(value) for name, value in env.items()}


def is_dev(path: Path) -> bool:
    return ".dev." in path.name


def test_the_expected_files_are_found() -> None:
    assert len(COMPOSE_FILES) == 7, COMPOSE_FILES
    assert len(ENV_EXAMPLES) == 4, ENV_EXAMPLES


def test_api_requires_both_keys() -> None:
    for path in COMPOSE_FILES:
        env = environment(services(path)["api"])
        for key in KEYS:
            assert env.get(key) == f"${{{key}:?{key} is required}}", (path, key)


def test_cron_calls_the_private_port_with_the_maintenance_key() -> None:
    base = environment(
        services(COMPOSE_DIR / "api-environment.yml")[".cron-environment"]
    )
    assert base == {
        "AGENTA_API_PRIVATE_URL": "http://api:${AGENTA_API_PRIVATE_PORT:-8001}",
        "AGENTA_HEARTBEAT_FILE": "<from the shell>",
        "AGENTA_MAINTENANCE_KEY": "<from the shell>",
    }
    for path in COMPOSE_FILES:
        cron = services(path)["cron"]
        assert cron["extends"] == {
            "file": "../api-environment.yml",
            "service": ".cron-environment",
        }, path
        env = environment(cron)
        assert not {*KEYS, "AGENTA_AUTH_KEY"} & env.keys(), path
        # The dev server serves the private routes on its only port.
        url = "http://api:8000" if is_dev(path) else None
        assert env.get("AGENTA_API_PRIVATE_URL") == url, path


def test_no_other_container_gets_a_key() -> None:
    for path in COMPOSE_FILES:
        for name, service in services(path).items():
            if name in ("api", "cron"):
                continue
            env = environment(service)
            base, parent_path = service.get("extends"), path
            while base:
                parent_path = parent_path.parent / base.get("file", parent_path.name)
                parent = services(parent_path)[base["service"]]
                assert "env_file" not in parent, (path, name)
                for key in KEYS:
                    assert key not in environment(parent), (path, name, key)
                base = parent.get("extends")
            if "env_file" in service:
                # The env file holds the keys, so the container must blank them.
                for key in KEYS:
                    assert env.get(key) == "", (path, name, key)
            else:
                text = yaml.safe_dump(service)
                for key in KEYS:
                    assert key not in text, (path, name, key)


def test_image_stacks_bind_the_private_port_and_never_publish_it() -> None:
    for path in COMPOSE_FILES:
        api = services(path)["api"]
        command = api["command"]
        command = command if isinstance(command, str) else " ".join(command)
        env = environment(api)
        if is_dev(path):
            # The dev server (uvicorn --reload) listens on one port only.
            assert "--bind" not in command, path
            assert env[PORT_SETTING] == PRIVATE_PORT, path
        else:
            assert "--bind 0.0.0.0:8000" in command, path
            assert PRIVATE_BIND in command, path
            assert env.get(PORT_SETTING) == "${AGENTA_API_PRIVATE_PORT:-8001}", path

        assert "ports" not in api and "expose" not in api, path
        for label in api.get("labels", []):
            assert PRIVATE_PORT not in label and PORT_SETTING not in label, (
                path,
                label,
            )

        for name, service in services(path).items():
            for port in service.get("ports", []):
                assert not str(port).endswith(f":{PRIVATE_PORT}"), (path, name, port)
                assert PORT_SETTING not in str(port), (path, name, port)


def test_only_dev_stacks_serve_private_routes_on_the_public_port() -> None:
    for path in COMPOSE_FILES:
        text = path.read_text()
        if is_dev(path):
            env = environment(services(path)["api"])
            assert env[TEST_STACK_MARKER] == "true", path
            assert env[TEST_STACK_SETTING] == "true", path
            assert text.count(TEST_STACK_SETTING) == 1, path
        else:
            assert TEST_STACK_MARKER not in text, path
            assert TEST_STACK_SETTING not in text, path
    for path in ENV_EXAMPLES:
        assert TEST_STACK_MARKER not in path.read_text(), path
        assert TEST_STACK_SETTING not in path.read_text(), path


def test_env_examples_hold_both_keys_as_placeholders() -> None:
    for path in ENV_EXAMPLES:
        lines = path.read_text().splitlines()
        for key in KEYS:
            assert lines.count(f"{key}=replace-me") == 1, (path, key)


def test_railway_template_gives_the_keys_to_the_api_only() -> None:
    template = json.loads(RAILWAY_TEMPLATE.read_text())
    assert template["services"]["api"]["variables"][PORT_SETTING] == PRIVATE_PORT
    for key in KEYS:
        assert template["secrets"][key]["generate"] == "openssl-rand-hex-32"
    holders = {
        name
        for name, service in template["services"].items()
        if any(key in json.dumps(service) for key in KEYS)
    }
    assert holders == {"api"}
    for key in KEYS:
        assert template["services"]["api"]["variables"][key] == {"secret": key}


def test_railway_configure_sets_the_keys_on_the_api_only() -> None:
    script = (HOSTING_DIR / "railway/oss/scripts/configure.sh").read_text()
    blocks = script.split("\n    set_vars ")[1:]
    holders = set()
    for block in blocks:
        service = block.split()[0]
        body = block.split("\n\n")[0]
        if any(f'{key}="${key}"' in body for key in KEYS):
            holders.add(service)
            assert f"{PORT_SETTING}={PRIVATE_PORT}" in body.split()
            for key in KEYS:
                assert f'{key}="${key}"' in body, (service, key)

    assert len(blocks) > 5
    assert holders == {"api"}
    assert script.count("resolve_private_port_keys\n") == 1


def test_railway_preview_gets_its_own_keys_on_the_api_only() -> None:
    """A preview is a clone of the template, so without this step every preview
    would start with the template's keys."""
    script = (HOSTING_DIR / "railway/oss/scripts/preview-clone-create.sh").read_text()
    start = script.index("apply_ci_private_port_keys() {")
    body = script[start : script.index("\n}\n", start)]

    assert body.count('"$(openssl rand -hex 32)" || return 1') == 2
    assert 'svc_id="$(clone_service_id api)"' in body
    assert body.count("clone_service_id") == 1
    assert f'{PORT_SETTING}: "{PRIVATE_PORT}"' in body
    assert "AGENTA_ADMIN_KEY: $a, AGENTA_MAINTENANCE_KEY: $m" in body
    assert ">/dev/null || return 1" in body
    # The clone workflow calls it and stops when it fails, before anything deploys.
    call = "apply_ci_private_port_keys || die"
    assert script.count(call) == 1
    assert script.index(call) < script.index("deploy_all ||")


if __name__ == "__main__":
    tests = [
        value
        for name, value in sorted(globals().items())
        if name.startswith("test_") and callable(value)
    ]
    for test in tests:
        test()
    print(f"OK: {len(tests)} Compose and Railway private port checks passed.")
