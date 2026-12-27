# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Exercise run.sh preflight with real Compose parsing, without starting containers."""

import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[4]
COMPOSE = ROOT / "hosting/docker-compose"
KEYS = {
    "AGENTA_ADMIN_KEY": "dummy-admin-key-0123456789-0123456789",
    "AGENTA_MAINTENANCE_KEY": "dummy-maintenance-key-0123456789-01234",  # gitleaks:allow
    "AGENTA_SECRET_TOKEN_KEY": "dummy-secret-token-key-0123456789-0123",  # gitleaks:allow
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
            '#!/bin/sh\ncase " $* " in *" config "*) exec "$REAL_DOCKER" "$@" ;; *) touch "$MARKER"; exit 99 ;; esac\n'
        )
        wrapper.chmod(0o755)
        env = {
            "PATH": tmp + os.pathsep + os.environ["PATH"],
            "REAL_DOCKER": docker,
            "MARKER": tmp + "/started",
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
            malformed=False,
        ):
            path.write_text(
                "bad line !s3n!"
                if malformed
                else "".join(f"{key}='{value}'\n" for key, value in values.items())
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
                command = shlex.split(launcher)
                command[command.index("--env-file") + 1] = str(path)
            result = subprocess.run(
                command, cwd=ROOT, env=env | exports, capture_output=True, text=True
            )
            output = result.stdout + result.stderr
            assert not Path(env["MARKER"]).exists()
            assert "!s3n!" not in output and "wrong-value" not in output
            for value in [*values.values(), *exports.values()]:
                if len(value) >= 20:
                    assert value not in output
            if expected:
                assert result.returncode and expected in output, expected
            else:
                assert result.returncode == 0

        for file in COMPOSE.glob("*/docker-compose.*yml"):
            if "API_KEYS:" in file.read_text():
                run(KEYS, {}, file=file)
        key = "AGENTA_CRYPT_KEY"
        run(KEYS, {key: KEYS[key]})
        for destination in (
            "api.AGENTA_CRYPT_KEY",
            "worker-streams.AGENTA_CRYPT_KEY",
            "worker-streams.AGENTA_ADMIN_KEY",
            "cron.AGENTA_MAINTENANCE_KEY",
            "cron.AGENTA_SECRET_TOKEN_KEY",
            "worker-queues.AGENTA_SECRET_TOKEN_KEY",
            "worker-queues.AGENTA_CRYPT_KEY",
            "alembic.AGENTA_CRYPT_KEY",
            "alembic.POSTGRES_URI_CORE",
            "alembic.POSTGRES_DB_PREFIX",
            "worker-queues.STRIPE_API_KEY",
            "worker-streams.REDIS_URI",
            "api.SLACK_CLIENT_SECRET",
            "services.STRIPE_API_KEY",
            "services.OPENAI_API_KEY",
            "web-mobile.AGENTA_CRYPT_KEY",
            "web-mobile.GOOGLE_OAUTH_CLIENT_SECRET",
            "supertokens.POSTGRESQL_USER",
            "supertokens.POSTGRESQL_CONNECTION_URI",
            "postgres.POSTGRES_PASSWORD",
            "cron.AGENTA_AUTH_KEY",
            "cron.STRIPE_API_KEY",
            "supertokens.API_KEYS",
            "services.AGENTA_SERVICES_INTERNAL_KEY",
            "web-mobile.CLOUDFLARE_TURNSTILE_SECRET_KEY",
        ):
            run(KEYS, {}, destination, override=destination)
        run(KEYS | {"POSTGRES_PASSWORD": "dummy-password"}, {})
        # A literal dollar is part of the value, in the env file and in the shell.
        dollar = {"SMTP_PASSWORD": "pa$1x"}
        run(KEYS | dollar, dollar)
        run(KEYS | {"POSTGRES_URI_CORE": "postgresql://user:pa$(ss@db/core"}, {})
        run(KEYS | {"AGENTA_RUNNER_TOKEN": "   "}, {}, "runner.AGENTA_RUNNER_TOKEN")
        run(
            KEYS | {"POSTGRES_URI_CORE": "postgresql://$(UNRESOLVED)@db/core"},
            {},
            "POSTGRES_URI_CORE",
        )
        commands = {
            line
            for page in (ROOT / "docs/docs/self-host").rglob("*.mdx")
            for line in page.read_text().splitlines()
            if line.startswith(
                "bash hosting/docker-compose/run.sh --oss --gh --env-file .env.oss.gh --no-tunnel"
            )
        }
        assert all(
            any(flag in cmd for cmd in commands)
            for flag in ("--ssl", "--nginx", "--up", "--migrate")
        )
        for cmd in commands:
            run(KEYS, {key: "f" * 64}, key, launcher=cmd)
        run(KEYS, {key: ""}, key, launcher=cmd)
        run(KEYS, {}, "Cannot resolve", malformed=True, launcher=cmd)
        for name in (
            "POSTGRES_DB_PREFIX",
            "POSTGRES_HOST",
            "POSTGRES_USER",
            "STRIPE_API_KEY",
            "AGENTA_LLM_GATEWAY_VERTEX_SA_JSON_B64",
            "AGENTA_STARTER_CREDITS_BRIDGE_ALERT_WEBHOOK",
            "SLACK_SIGNING_SECRET",
            "TELEGRAM_HOSTED_BOT_TOKEN",
            "OPENAI_API_KEY",
        ):
            run(KEYS, {name: "!s3n!"}, name)
            run(KEYS | {name: "other"}, {name: "!s3n!"}, name)
        own_value_keys = (
            "AGENTA_ADMIN_KEY",
            "AGENTA_MAINTENANCE_KEY",
            "AGENTA_SECRET_TOKEN_KEY",
        )
        for name in (
            key,
            "AGENTA_SERVICES_INTERNAL_KEY",
            *own_value_keys,
        ):
            for value in ("   ", " replace-me "):
                run(KEYS | {name: value}, {}, name)
        for name in ("POSTGRES_URI_SUPERTOKENS", "POSTGRESQL_CONNECTION_URI"):
            run(
                KEYS | {name: "postgresql://$(UNRESOLVED)@db/core"},
                {},
                "POSTGRESQL_CONNECTION_URI",
            )
        for name in (
            key,
            "SUPERTOKENS_API_KEY",
            *own_value_keys,
        ):
            missing = {k: v for k, v in KEYS.items() if k != name}
            run(missing, {}, name)
            run(missing, {name: KEYS[name]}, name)
            run(KEYS | {name: ""}, {}, name)
        # The removed key stops the start, from the env file and from the shell.
        for old in ("x" * 64, "replace-me"):
            leftover = {"AGENTA_AUTH_KEY": old}
            run(KEYS | leftover, {}, "AGENTA_AUTH_KEY is set", launcher=cmd)
            run(KEYS, leftover, "AGENTA_AUTH_KEY is set")
        run(KEYS | {"AGENTA_AUTH_KEY": ""}, {})
        run(KEYS, {"SMTP_PASSWORD": "shell-only-placeholder"}, "SMTP_PASSWORD")
        site = "CLOUDFLARE_TURNSTILE_SITE_KEY"
        secret = "CLOUDFLARE_TURNSTILE_SECRET_KEY"
        run(KEYS | {site: "public"}, {}, secret)
        run(KEYS | {secret: "private"}, {}, site)
        run(KEYS | {site: "public", secret: "private"}, {})
        daytona = KEYS | {"AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS": "local,daytona"}
        run(daytona, {}, "AGENTA_RUNNER_DAYTONA_API_KEY")
        for provider in ("local, InProcess ", " DayTona "):
            run(
                KEYS
                | {
                    "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS": provider,
                    "AGENTA_RUNNER_DAYTONA_API_KEY": "  ",
                },
                {},
                "AGENTA_RUNNER_DAYTONA_API_KEY",
            )
        run(daytona | {"AGENTA_RUNNER_DAYTONA_API_KEY": "dummy-daytona"}, {})


if __name__ == "__main__":
    test_preflight()
    print("OK: Compose secret preflight")
