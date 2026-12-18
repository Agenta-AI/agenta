# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Exercise run.sh preflight with real Compose parsing, without starting containers."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[4]
COMPOSE = ROOT / "hosting/docker-compose"
KEYS = {
    "AGENTA_AUTH_KEY": "a" * 64,
    "AGENTA_CRYPT_KEY": "b" * 64,
    "AGENTA_RUNNER_TOKEN": "c" * 64,
    "AGENTA_SERVICES_INTERNAL_KEY": "d" * 64,
    "SUPERTOKENS_API_KEY": "e" * 64,
}


def test_preflight():
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "selected.env"
        docker = shutil.which("docker")
        assert docker
        # A launcher regression must never stop or start a local stack.
        wrapper = Path(tmp) / "docker"
        wrapper.write_text(
            '#!/bin/sh\ncase " $* " in *" config "*) exec "$REAL_DOCKER" "$@" ;; *) exit 99 ;; esac\n'
        )
        wrapper.chmod(0o755)
        env = {
            "PATH": tmp + os.pathsep + os.environ["PATH"],
            "REAL_DOCKER": docker,
            "ENV_FILE": str(path),
            "AGENTA_DEV_LICENSES_FILE": "/dev/null",
            "HOME": os.environ["HOME"],
        }

        def run(
            values,
            exports,
            expected=None,
            file="oss/docker-compose.gh.yml",
            launcher=False,
            override=None,
        ):
            path.write_text(
                "".join(f"{key}='{value}'\n" for key, value in values.items())
            )
            command = [
                sys.executable,
                COMPOSE / "check-secret-inputs.py",
                path,
                "docker",
                "docker",
                "compose",
                "-f",
                COMPOSE / file,
                "--env-file",
                path,
            ]
            if override:
                extra = Path(tmp) / "override.yml"
                service, name = override.split(".")
                extra.write_text(
                    f"services:\n  {service}:\n    environment:\n      {name}: wrong-value\n"
                )
                command.extend(["-f", extra])
            if launcher:
                command = [
                    "bash",
                    COMPOSE / "run.sh",
                    "--oss",
                    "--gh",
                    "--env-file",
                    path,
                ]
            result = subprocess.run(
                command, cwd=ROOT, env=env | exports, capture_output=True, text=True
            )
            output = result.stdout + result.stderr
            for value in [*values.values(), *exports.values()]:
                if len(value) >= 20:
                    assert value not in output
            if expected:
                assert result.returncode and expected in output, output
            else:
                assert result.returncode == 0, output

        for file in COMPOSE.glob("*/docker-compose.*yml"):
            if "API_KEYS:" in file.read_text():
                run(KEYS, {}, file=file)
        key = "AGENTA_CRYPT_KEY"
        run(KEYS, {key: KEYS[key]})
        for destination in (
            "api.AGENTA_CRYPT_KEY",
            "worker-streams.AGENTA_CRYPT_KEY",
            "worker-queues.AGENTA_CRYPT_KEY",
            "alembic.AGENTA_CRYPT_KEY",
            "cron.AGENTA_AUTH_KEY",
            "supertokens.API_KEYS",
            "services.AGENTA_SERVICES_INTERNAL_KEY",
            "web-mobile.CLOUDFLARE_TURNSTILE_SECRET_KEY",
        ):
            run(KEYS, {}, destination, override=destination)
        run(KEYS | {"POSTGRES_PASSWORD": "dummy-password"}, {})
        run(
            KEYS | {"POSTGRES_URI_CORE": "postgresql://$(UNRESOLVED)@db/core"},
            {},
            "POSTGRES_URI_CORE",
        )
        for value in ("f" * 64, ""):
            run(KEYS, {key: value}, key, launcher=True)
        for name in (key, "AGENTA_AUTH_KEY", "SUPERTOKENS_API_KEY"):
            missing = {k: v for k, v in KEYS.items() if k != name}
            run(missing, {}, name)
            run(missing, {name: KEYS[name]}, name)
            run(KEYS | {name: ""}, {}, name)
        run(KEYS, {"SMTP_PASSWORD": "shell-only-placeholder"}, "SMTP_PASSWORD")
        site = "CLOUDFLARE_TURNSTILE_SITE_KEY"
        secret = "CLOUDFLARE_TURNSTILE_SECRET_KEY"
        run(KEYS | {site: "public"}, {}, secret)
        run(KEYS | {secret: "private"}, {}, site)
        run(KEYS | {site: "public", secret: "private"}, {})
        daytona = KEYS | {"AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS": "local,daytona"}
        run(daytona, {}, "AGENTA_RUNNER_DAYTONA_API_KEY")
        run(daytona | {"AGENTA_RUNNER_DAYTONA_API_KEY": "dummy-daytona"}, {})


if __name__ == "__main__":
    test_preflight()
    print("OK: Compose secret preflight")
