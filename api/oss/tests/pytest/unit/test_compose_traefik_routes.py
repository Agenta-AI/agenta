"""Traefik in the Compose files routes only to services that ask for it.

Each Compose file that runs Traefik sets exposedByDefault to false on the Docker provider.
Only services with router labels opt in with traefik.enable. A service without router labels
that opted in would get Traefik's default router.
"""

import re
from pathlib import Path

import yaml

_REPO = Path(__file__).resolve().parents[5]
_COMPOSE = _REPO / "hosting" / "docker-compose"
_EDITIONS = ("oss", "ee")
_REQUIRED = {
    "oss/docker-compose.dev.yml",
    "oss/docker-compose.gh.yml",
    "oss/docker-compose.gh.local.yml",
    "oss/docker-compose.gh.ssl.yml",
    "ee/docker-compose.dev.yml",
    "ee/docker-compose.gh.yml",
    "ee/docker-compose.gh.local.yml",
}
_PUBLIC = ("web-mobile", "api", "services")
# Gitignored overrides that compose merges over a base file.
_LOCAL_OVERRIDE = re.compile(r"docker-compose\.[^.]+\.[^.]+\.local\.yml")
_ROUTER = re.compile(r"traefik\.(http|tcp|udp)\.routers\.")
# traefik.enable may come from a variable, as in ${AGENTA_STORE_TRAEFIK_ENABLE:-false}.
_ENABLE_VARIABLE = re.compile(r"\$\{[A-Z0-9_]+:-(true|false)\}")


def _labels(service: dict) -> dict:
    labels = service.get("labels") or {}
    if isinstance(labels, dict):
        return {key: str(value) for key, value in labels.items()}
    return dict(entry.split("=", 1) for entry in labels)


def _traefik_files() -> dict:
    found = {}
    for edition in _EDITIONS:
        for path in sorted((_COMPOSE / edition).glob("docker-compose.*.yml")):
            if _LOCAL_OVERRIDE.fullmatch(path.name):
                continue
            services = yaml.safe_load(path.read_text()).get("services") or {}
            if isinstance(services.get("traefik"), dict):
                found[f"{edition}/{path.name}"] = (path, services)
    return found


def _exposed_by_default(path: Path, traefik: dict) -> bool:
    command = [str(arg).lower() for arg in traefik.get("command") or []]
    if "--providers.docker" in command:
        return "--providers.docker.exposedbydefault=false" not in command
    for volume in traefik.get("volumes") or []:
        source, _, target = str(volume).partition(":")
        if target.split(":")[0] == "/traefik.yml":
            static = yaml.safe_load((path.parent / source).read_text())
            docker = (static.get("providers") or {}).get("docker")
            assert isinstance(docker, dict), path
            return docker.get("exposedByDefault") is not False
    raise AssertionError(f"{path}: no Docker provider configuration found")


def test_every_traefik_file_is_checked():
    missing = _REQUIRED - set(_traefik_files())
    assert not missing, sorted(missing)


def test_traefik_does_not_expose_services_by_default():
    for relative, (path, services) in sorted(_traefik_files().items()):
        assert not _exposed_by_default(path, services["traefik"]), relative


def test_only_services_with_router_labels_opt_in():
    for relative, (_, services) in sorted(_traefik_files().items()):
        for name, service in services.items():
            labels = _labels(service or {})
            has_router = any(_ROUTER.match(key) for key in labels)
            enable = labels.get("traefik.enable")
            if enable is not None:
                assert enable in ("true", "false") or _ENABLE_VARIABLE.fullmatch(
                    enable
                ), (relative, name, enable)
            if has_router:
                # Without traefik.enable the router labels have no effect.
                assert enable is not None, (relative, name)
            else:
                # A service without its own router would get the default router.
                assert enable in (None, "false"), (relative, name)


def test_public_services_keep_their_routes():
    for relative, (_, services) in sorted(_traefik_files().items()):
        for name in _PUBLIC:
            labels = _labels(services[name])
            assert labels.get("traefik.enable") == "true", (relative, name)
            assert any(_ROUTER.match(key) for key in labels), (relative, name)
