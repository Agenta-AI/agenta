"""Each scheduled job calls its maintenance route on the private port with the
maintenance key. The scripts run for real, against a stub server."""

import os
import re
import shutil
import subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

import pytest

_API_DIR = Path(__file__).resolve().parents[4]
_KEY = "unit-test-maintenance-key-0123456789"  # gitleaks:allow

_PATHS = {
    "events.sh": "/admin/events/flush",
    "gateways.sh": "/admin/gateways/mcps/oauth/attempts/sweep",
    "meters.sh": "/admin/billing/usage/report",
    "queries.sh": "/admin/evaluations/runs/refresh",
    "records.sh": "/admin/records/flush",
    "spans.sh": "/admin/spans/flush",
    "telemetry.sh": "/admin/telemetry/heartbeat",
    "triggers.sh": "/admin/triggers/schedules/refresh",
}
_SCRIPTS = {path.name: path for path in _API_DIR.glob("*/src/crons/*.sh")}


@pytest.fixture
def server():
    requests = []

    class _Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            requests.append((self.path, self.headers.get_all("Authorization")))
            body = b'{"status":"success"}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    http = HTTPServer(("127.0.0.1", 0), _Handler)
    Thread(target=http.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{http.server_port}", requests
    http.shutdown()
    http.server_close()


@pytest.fixture
def recorded_commands(tmp_path):
    """A PATH whose commands write down their arguments and then run for real. A shell
    builtin starts no process, so it is not written down."""
    log = tmp_path / "arguments.log"
    commands = tmp_path / "bin"
    commands.mkdir()
    for name in ("curl", "cut", "date", "echo", "grep", "printf", "sed"):
        command = commands / name
        command.write_text(
            f'#!/bin/sh\necho {name} "$*" >> {log}\nexec {shutil.which(name)} "$@"\n'
        )
        command.chmod(0o755)
    return commands, log


def _run(name, **env):
    return subprocess.run(
        ["/bin/sh", str(_SCRIPTS[name])],
        capture_output=True,
        text=True,
        timeout=30,
        env={"PATH": os.environ["PATH"], "NO_PROXY": "127.0.0.1"} | env,
    )


def test_every_script_is_covered():
    assert set(_SCRIPTS) == set(_PATHS)


@pytest.mark.parametrize("name", sorted(_PATHS))
def test_the_job_calls_its_route_with_the_maintenance_key(server, name):
    url, requests = server

    result = _run(name, AGENTA_API_PRIVATE_URL=url, AGENTA_MAINTENANCE_KEY=_KEY)

    assert result.returncode == 0, result.stderr
    assert "✅" in result.stdout, result.stdout
    # No query string: the API takes the window of a refresh from its own clock.
    assert requests == [(_PATHS[name], [f"Access {_KEY}"])]


@pytest.mark.parametrize("key", [_KEY, r"""a"b'c\d%s$HOME `e` #: f"""])
@pytest.mark.parametrize("name", sorted(_PATHS))
def test_the_key_is_in_no_process_arguments(server, recorded_commands, name, key):
    url, requests = server
    commands, log = recorded_commands

    result = _run(
        name,
        PATH=str(commands),
        AGENTA_API_PRIVATE_URL=url,
        AGENTA_MAINTENANCE_KEY=key,
    )

    assert "✅" in result.stdout, result.stderr
    assert requests == [(_PATHS[name], [f"Access {key}"])]
    recorded = log.read_text()
    assert f"{_PATHS[name]}\n" in recorded
    assert key not in recorded


@pytest.mark.parametrize("key", ["", "  ", "replace-me", " replace-me "])
@pytest.mark.parametrize("name", sorted(_PATHS))
def test_the_job_stops_without_a_maintenance_key(server, name, key):
    url, requests = server

    result = _run(
        name,
        AGENTA_API_PRIVATE_URL=url,
        AGENTA_MAINTENANCE_KEY=key,
        AGENTA_AUTH_KEY=_KEY,
    )

    assert result.returncode == 1
    assert "AGENTA_MAINTENANCE_KEY is required" in result.stderr
    assert requests == []


@pytest.mark.parametrize("name", sorted(_PATHS))
def test_the_default_address_is_the_private_port(name):
    text = _SCRIPTS[name].read_text()

    assert "${AGENTA_API_PRIVATE_URL:-http://api:8001}" in text
    assert "AGENTA_API_INTERNAL_URL" not in text


@pytest.mark.parametrize("name", ["queries", "triggers"])
def test_the_refresh_jobs_run_each_minute(name):
    """The API uses a window of one minute, so a slower schedule would leave gaps."""
    crontab = (_API_DIR / f"oss/src/crons/{name}.txt").read_text()

    assert re.search(rf"^\* \* \* \* \* root sh /{name}\.sh ", crontab, re.M)
