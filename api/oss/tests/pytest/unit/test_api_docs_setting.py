"""`AGENTA_API_DOCS_ENABLED` turns the interactive API docs pages on and off. The API
description itself (`/api/openapi.json`) is served either way."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from entrypoints.routers import app

# These tests send requests through the real app.
pytestmark = pytest.mark.usefixtures("supertokens_initialized")

API_DIR = Path(__file__).resolve().parents[4]

# The app reads the setting once, when it is built, so the "off" case loads the app in
# a fresh interpreter.
_SCRIPT = """
import json
from fastapi.testclient import TestClient
from entrypoints.routers import app

client = TestClient(app, raise_server_exceptions=False)
unknown = client.get("/api/health/no-such-page")
answers = {"unknown": [unknown.status_code, unknown.text, unknown.headers.get("content-type")]}
for path in ("/api/docs", "/docs", "/api/docs/oauth2-redirect"):
    response = client.get(path)
    answers[path] = [response.status_code, response.text, response.headers.get("content-type")]
# `/redoc` is not a public path, so with no credential it answers like any other path.
redoc = client.get("/api/redoc")
other = client.get("/api/no-such-page")
description = client.get("/api/openapi.json")
print(json.dumps({
    "answers": answers,
    "redoc": [redoc.status_code, redoc.text],
    "other": [other.status_code, other.text],
    "description_status": description.status_code,
    "description_paths": len(description.json()["paths"]),
    "route_paths": sorted({getattr(route, "path", "") for route in app.routes}),
}))
"""


def _route_paths() -> set[str]:
    return {getattr(route, "path", "") for route in app.routes}


def test_docs_pages_are_served_by_default():
    client = TestClient(app, raise_server_exceptions=False)

    assert client.get("/api/docs").status_code == 200
    assert {"/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"} <= (
        _route_paths()
    )


def test_docs_pages_answer_like_an_unknown_route_when_turned_off():
    result = subprocess.run(
        [sys.executable, "-c", _SCRIPT],
        cwd=API_DIR,
        env={**os.environ, "AGENTA_API_DOCS_ENABLED": "false"},
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    seen = json.loads(result.stdout.strip().splitlines()[-1])

    unknown = seen["answers"].pop("unknown")
    assert unknown[0] == 404
    for path, answer in seen["answers"].items():
        assert answer == unknown, path
    assert seen["redoc"] == seen["other"]
    assert seen["redoc"][0] == 401
    assert not {"/docs", "/docs/oauth2-redirect", "/redoc"} & set(seen["route_paths"])

    assert seen["description_status"] == 200
    assert seen["description_paths"] > 0
    assert "/openapi.json" in seen["route_paths"]
