"""AGENTA_API_PROFILE=agent: the queues and streams that still run."""

import json
import subprocess
import sys

from oss.tests.pytest.utils.api_profile import API_DIR, profile_environment


AGENT_QUEUES = ["webhooks", "triggers", "interactions", "channels-inbox"]
AGENT_STREAMS = ["records", "events", "sessions"]

# Runs in a fresh interpreter, because the workers read the profile when they are imported.
PROBE = """
import json
import agenta
from oss.src.utils import server_tracing

started = []
agenta.init = lambda **kwargs: started.append("sdk")
server_tracing.setup_server_tracing = started.append

from entrypoints import worker_queues, worker_streams
from oss.src.utils.env import env

def select(setting, selector, names):
    setattr(env.agenta.workers, setting, names)
    try:
        return selector()
    except ValueError as error:
        return str(error)

queues = worker_queues._selected_queues
streams = worker_streams._selected_streams
print("PROBE" + json.dumps({
    "started": started,
    "default_queues": select("queues", queues, []),
    "default_streams": select("streams", streams, []),
    "interactions": select("queues", queues, ["interactions"]),
    "records": select("streams", streams, ["records"]),
    "evaluations": select("queues", queues, ["evaluations"]),
    "spans": select("streams", streams, ["spans"]),
}))
"""


def _probe(profile: str) -> dict:
    result = subprocess.run(
        [sys.executable, "-c", PROBE],
        cwd=API_DIR,
        env={
            **profile_environment(),
            "AGENTA_API_PROFILE": profile,
        },
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    line = next(x for x in result.stdout.splitlines() if x.startswith("PROBE"))
    return json.loads(line.removeprefix("PROBE"))


def test_agent_profile_keeps_server_monitoring_without_evaluations_or_spans():
    probe = _probe("agent")

    assert probe["started"] == ["agenta-worker-queues", "agenta-worker-streams"]
    assert probe["default_queues"] == AGENT_QUEUES
    assert probe["default_streams"] == AGENT_STREAMS
    assert probe["interactions"] == ["interactions"]
    assert probe["records"] == ["records"]
    for name in ("evaluations", "spans"):
        assert f"unknown entries: ['{name}']" in probe[name]
        assert "AGENTA_API_PROFILE=agent" in probe[name]


def test_full_profile_keeps_evaluations_spans_and_tracing():
    probe = _probe("full")

    assert probe["started"] == ["sdk", "agenta-worker-queues", "agenta-worker-streams"]
    assert set(probe["default_queues"]) == {*AGENT_QUEUES, "evaluations"}
    assert set(probe["default_streams"]) == {*AGENT_STREAMS, "spans"}
    assert probe["evaluations"] == ["evaluations"]
    assert probe["spans"] == ["spans"]
