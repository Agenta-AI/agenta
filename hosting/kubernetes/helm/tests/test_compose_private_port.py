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
RAILWAY_HOLDERS = {
    "AGENTA_ADMIN_KEY": {"api"},
    "AGENTA_MAINTENANCE_KEY": {"api", "cron"},
}
RAILWAY_CRON_URL = "AGENTA_API_PRIVATE_URL=http://api.railway.internal:8001"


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
        assert not set(KEYS) & env.keys(), path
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


def test_railway_starts_the_api_on_both_ports() -> None:
    template = json.loads(RAILWAY_TEMPLATE.read_text())
    railway = HOSTING_DIR / "railway/oss"
    for command in (
        template["services"]["api"]["startCommand"],
        (railway / "api/Dockerfile").read_text(),
        (railway / "scripts/deploy-from-images.sh")
        .read_text()
        .split("render_api_wrapper() {")[1]
        .split("\n}\n")[0],
    ):
        words = command.replace('"', " ").replace(",", " ").split()
        binds = [words[i + 1] for i, word in enumerate(words) if word == "--bind"]
        assert binds == ["0.0.0.0:8000", f"0.0.0.0:{PRIVATE_PORT}"]
    deploy_script = (railway / "scripts/deploy-from-images.sh").read_text()
    # configure.sh sets the address before deploy-from-images.sh deploys the cron image.
    for cron_image, expected in (
        ((railway / "cron/Dockerfile").read_text(), [f"ENV {RAILWAY_CRON_URL}"]),
        (deploy_script.split("render_cron_wrapper() {")[1].split("\n}\n")[0], []),
    ):
        settings = [x for x in cron_image.splitlines() if x.startswith("ENV ")]
        assert settings == expected
    assert deploy_script.index('scripts/configure.sh"') < deploy_script.index(
        "--service cron"
    )


def test_railway_template_gives_each_key_to_its_users() -> None:
    template = json.loads(RAILWAY_TEMPLATE.read_text())
    services = template["services"]
    assert services["api"]["variables"][PORT_SETTING] == PRIVATE_PORT
    for key, users in RAILWAY_HOLDERS.items():
        assert template["secrets"][key]["generate"] == "openssl-rand-hex-32"
        holders = {n for n, service in services.items() if key in json.dumps(service)}
        assert holders == users
        for name in users:
            assert services[name]["variables"][key] == {"secret": key}
    cron = services["cron"]["variables"]
    name, url = RAILWAY_CRON_URL.split("=", 1)
    assert cron == {
        name: url,
        "AGENTA_MAINTENANCE_KEY": {"secret": "AGENTA_MAINTENANCE_KEY"},
    }


def test_railway_configure_gives_each_key_to_its_users() -> None:
    script = (HOSTING_DIR / "railway/oss/scripts/configure.sh").read_text()
    blocks = {
        block.split()[0]: block.split("\n\n")[0].split()
        for block in script.split("\n    set_vars ")[1:]
    }
    assert len(blocks) > 5
    for key, users in RAILWAY_HOLDERS.items():
        assert {n for n, words in blocks.items() if f'{key}="${key}"' in words} == users
    assert f"{PORT_SETTING}={PRIVATE_PORT}" in blocks["api"]
    assert [word for word in blocks["cron"] if "=" in word] == [
        RAILWAY_CRON_URL,
        'AGENTA_MAINTENANCE_KEY="$AGENTA_MAINTENANCE_KEY"',
    ]
    assert "\n    set_optional_vars cron " not in script
    assert "\n    remove_unread_cron_vars\n" in script
    # The old images need the former key, so no step that can start a deploy follows.
    last = script.index("\n    empty_former_auth_key\n")
    for step in ("set_vars", "unset_vars", "remove_required_vars", "clear_healthcheck"):
        assert script.rindex(f"\n    {step} ") < last
    assert script.count("resolve_private_port_keys\n") == 1


def test_railway_preview_sets_the_private_port_before_it_deploys() -> None:
    """scripts/test_preview_private_port.py runs the steps against a fake Railway."""
    script = (HOSTING_DIR / "railway/oss/scripts/preview-clone-create.sh").read_text()
    for step in (
        "load_pending_restarts",
        "apply_ci_private_port_keys",
        "apply_template_api_start_command",
        "remove_unread_cron_vars",
        "empty_former_auth_key",
    ):
        assert script.count(f"{step} || die") == 1
        assert script.index(f"{step} || die") < script.index("deploy_all ||")
    # A run that stops before the deploy must keep its pending restarts.
    assert script.index("deploy_all ||") < script.index(
        "store_pending_restarts none ||"
    )


if __name__ == "__main__":
    tests = [
        value
        for name, value in sorted(globals().items())
        if name.startswith("test_") and callable(value)
    ]
    for test in tests:
        test()
    print(f"OK: {len(tests)} Compose and Railway private port checks passed.")
