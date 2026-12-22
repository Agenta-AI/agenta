# /// script
# requires-python = ">=3.11"
# dependencies = ["PyYAML>=6"]
# ///
"""Check that only the proxy mounts the Docker socket in the Compose files.

Traefik reads the socket to find its routes. No other container uses it.
"""

from pathlib import Path

import yaml

COMPOSE_DIR = Path(__file__).resolve().parents[3] / "docker-compose"
SOCKET = "docker.sock"
# A mount of one of these folders holds the socket too.
SOCKET_PARENTS = {"/", "/var", "/var/run", "/run"}
ALLOWED_SERVICES = {"traefik"}


def socket_mounts(compose: dict) -> list[str]:
    """Names of the services that mount the Docker socket, or could: a mount of a
    folder that holds it, the volumes of another container, or a definition taken
    from another file."""
    services = []
    for name, service in (compose.get("services") or {}).items():
        service = service or {}
        if "volumes_from" in service or "extends" in service:
            services.append(name)
            continue
        for volume in service.get("volumes") or []:
            source = volume if isinstance(volume, str) else str(volume.get("source"))
            host_path = source.split(":", 1)[0].rstrip("/") or "/"
            if SOCKET in source or host_path in SOCKET_PARENTS:
                services.append(name)
                break
    return services


def main() -> int:
    files = sorted(COMPOSE_DIR.rglob("*.yml")) + sorted(COMPOSE_DIR.rglob("*.yaml"))
    assert files, f"found no Compose file under {COMPOSE_DIR}"

    seen = set()
    for path in files:
        compose = yaml.safe_load(path.read_text()) or {}
        mounts = socket_mounts(compose)
        seen.update(mounts)
        extra = sorted(set(mounts) - ALLOWED_SERVICES)
        assert not extra, f"{path}: {extra} must not mount the Docker socket"
    # The check reads the mounts it is meant to read.
    assert seen == ALLOWED_SERVICES, seen

    probe = {"services": {"api": {"volumes": ["/var/run/docker.sock:/x"]}}}
    assert socket_mounts(probe) == ["api"]
    probe = {
        "services": {
            "api": {"volumes": [{"type": "bind", "source": "/run/docker.sock"}]}
        }
    }
    assert socket_mounts(probe) == ["api"]

    for service in (
        {"volumes": ["/var/run:/host-run"]},
        {"volumes": ["/:/host:ro"]},
        {"volumes_from": ["traefik"]},
        {"extends": {"file": "other.yml", "service": "traefik"}},
    ):
        assert socket_mounts({"services": {"api": service}}) == ["api"], service
    assert socket_mounts({"services": {"api": {"volumes": ["data:/var/run/x"]}}}) == []

    print(
        f"OK: only {sorted(ALLOWED_SERVICES)} mount the Docker socket ({len(files)} files)."
    )
    return 0


def test_only_the_proxy_mounts_the_docker_socket() -> None:
    """pytest entry point. The module also runs standalone; both call main()."""
    assert main() == 0


if __name__ == "__main__":
    raise SystemExit(main())
