"""The services entrypoint escapes the gunicorn and uvicorn text log records."""

import os
import subprocess
import sys
from pathlib import Path

SERVICES_DIR = Path(__file__).resolve().parents[5]

# Installs a plain uvicorn-style handler before the entrypoint loads, then logs one record
# with a line break and an escape byte through `uvicorn.error`.
_SCRIPT = """
import io, logging
stream = io.StringIO()
handler = logging.StreamHandler(stream)
handler.setFormatter(logging.Formatter("%(message)s"))
parent = logging.getLogger("uvicorn")
parent.handlers = [handler]
parent.propagate = False
import entrypoints.main
logging.getLogger("uvicorn.error").error("a\\nb\\x1b")
print(repr(stream.getvalue()))
"""


def test_entrypoint_escapes_server_log_records():
    result = subprocess.run(
        [sys.executable, "-c", _SCRIPT],
        cwd=SERVICES_DIR,
        env={**os.environ, "AGENTA_LOG_FORMAT": "text"},
        capture_output=True,
        text=True,
        timeout=300,
    )

    assert result.returncode == 0, result.stderr[-2000:]
    assert result.stdout.strip().splitlines()[-1] == repr("a\n    b\\x1b\n")
