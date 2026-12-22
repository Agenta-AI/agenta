# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Check that only the proxy mounts the Docker socket in the Compose files.

Traefik reads the socket to find its routes. No other container uses it.
"""

import tempfile
from pathlib import Path

import yaml

COMPOSE_DIR = Path(__file__).resolve().parents[3] / "docker-compose"
SOCKET = "docker.sock"
# A mount of one of these folders holds the socket too.
SOCKET_PARENTS = {"/", "/var", "/var/run", "/run"}
ALLOWED_SERVICES = {"traefik"}


def holds_socket(volume: str | dict) -> bool:
    source = volume if isinstance(volume, str) else str(volume.get("source"))
    host_path = source.split(":", 1)[0].rstrip("/") or "/"
    return SOCKET in source or host_path in SOCKET_PARENTS


def mounts_socket(path: Path, name: str) -> bool:
    """Whether the service mounts the Docker socket, or could: a mount of a folder
    that holds it, the volumes of another container, or a mount of the service it
    extends."""
    service = yaml.safe_load(path.read_text())["services"][name] or {}
    if "volumes_from" in service:
        return True
    if any(holds_socket(volume) for volume in service.get("volumes") or []):
        return True
    parent = service.get("extends")
    if not parent:
        return False
    if isinstance(parent, str):
        parent = {"service": parent}
    parent_path = path.parent / parent["file"] if "file" in parent else path
    return mounts_socket(parent_path, parent["service"])


def socket_mounts(path: Path) -> list[str]:
    compose = yaml.safe_load(path.read_text()) or {}
    return [name for name in compose.get("services") or {} if mounts_socket(path, name)]


def check_probes(folder: Path) -> None:
    """The check finds a socket in every form, and accepts a service without one."""
    (folder / "base.yml").write_text(
        yaml.safe_dump(
            {
                "services": {
                    "socket": {"volumes": ["/var/run/docker.sock:/x"]},
                    "plain": {"volumes": ["data:/var/run/x"]},
                }
            }
        )
    )
    path = folder / "probe.yml"
    for service, expected in (
        ({"volumes": ["/var/run/docker.sock:/x"]}, True),
        ({"volumes": [{"type": "bind", "source": "/run/docker.sock"}]}, True),
        ({"volumes": ["/var/run:/host-run"]}, True),
        ({"volumes": ["/:/host:ro"]}, True),
        ({"volumes_from": ["traefik"]}, True),
        ({"extends": "traefik"}, True),
        ({"extends": {"service": "traefik"}}, True),
        ({"extends": {"file": "base.yml", "service": "socket"}}, True),
        ({"extends": {"file": "base.yml", "service": "plain"}}, False),
        ({"volumes": ["data:/var/run/x"]}, False),
    ):
        traefik = {"volumes": ["/var/run/docker.sock:/var/run/docker.sock"]}
        path.write_text(
            yaml.safe_dump({"services": {"traefik": traefik, "api": service}})
        )
        assert ("api" in socket_mounts(path)) is expected, service


def main() -> int:
    files = sorted(COMPOSE_DIR.rglob("*.yml")) + sorted(COMPOSE_DIR.rglob("*.yaml"))
    assert files, f"found no Compose file under {COMPOSE_DIR}"

    seen = set()
    for path in files:
        mounts = socket_mounts(path)
        seen.update(mounts)
        extra = sorted(set(mounts) - ALLOWED_SERVICES)
        assert not extra, f"{path}: {extra} must not mount the Docker socket"
    # The check reads the mounts it is meant to read.
    assert seen == ALLOWED_SERVICES, seen

    with tempfile.TemporaryDirectory() as folder:
        check_probes(Path(folder))

    print(
        f"OK: only {sorted(ALLOWED_SERVICES)} mount the Docker socket ({len(files)} files)."
    )
    return 0


def test_only_the_proxy_mounts_the_docker_socket() -> None:
    """pytest entry point. The module also runs standalone; both call main()."""
    assert main() == 0


if __name__ == "__main__":
    raise SystemExit(main())
