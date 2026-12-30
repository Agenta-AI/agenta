"""The first request for the OpenAPI schema must not stop the other requests."""

import asyncio
import json
import subprocess
import sys
import threading
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from oss.src.middlewares.openapi_schema import OpenAPISchemaMiddleware

API_DIR = Path(__file__).resolve().parents[5]

# The real app in a new process, where no request came before the one for the schema.
_COLD_SCRIPT = """
import asyncio, json, threading
import httpx
from fastapi.routing import _IncludedRouter
from entrypoints.routers import app

build, threads = app.openapi, []
build_table_entry, late_table_entries = _IncludedRouter._build_effective_context, []

def count_table_entry(self, route):
    late_table_entries.append(route)
    return build_table_entry(self, route)

_IncludedRouter._build_effective_context = count_table_entry

def openapi():
    threads.append(threading.current_thread() is threading.main_thread())
    return build()

app.openapi = openapi

async def main():
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost") as client:
        schema = asyncio.create_task(client.get("/api/openapi.json"))
        health = []
        while not schema.done():
            health.append((await client.get("/api/health")).status_code)
            await asyncio.sleep(0.02)
        answer = schema.result()
    print(json.dumps({
        "schema": answer.status_code,
        "paths": len(answer.json().get("paths", {})),
        "health": health,
        "late_table_entries": len(late_table_entries),
        "first_build_on_main_thread": threads[0],
    }))

asyncio.run(main())
"""


def _app(build):
    app = FastAPI()

    @app.get("/health")
    async def health():
        return {"status": "ok"}

    def openapi():
        if not app.openapi_schema:
            app.openapi_schema = build()
        return app.openapi_schema

    app.openapi = openapi
    app.add_middleware(OpenAPISchemaMiddleware, api=app)
    return app


def _client(app):
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    return httpx.AsyncClient(transport=transport, base_url="http://api")


@pytest.mark.asyncio
async def test_other_requests_are_answered_while_one_build_runs():
    started, release = threading.Event(), threading.Event()
    builds = []

    def build():
        builds.append(threading.current_thread())
        started.set()
        # A build on the event loop ends here without an answer to `/health`.
        assert release.wait(timeout=5)
        return {"paths": {}}

    async with _client(_app(build)) as client:
        schemas = [asyncio.create_task(client.get("/openapi.json")) for _ in range(3)]
        try:
            assert await asyncio.to_thread(started.wait, 5)
            health = await client.get("/health")
            assert health.status_code == 200
            assert not any(task.done() for task in schemas)
        finally:
            release.set()
        responses = await asyncio.gather(*schemas)

    assert [response.json() for response in responses] == [{"paths": {}}] * 3
    assert len(builds) == 1
    assert builds[0] is not threading.main_thread()


@pytest.mark.asyncio
async def test_a_failed_build_is_tried_again():
    answers = [RuntimeError("no schema"), {"paths": {}}]

    def build():
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async with _client(_app(build)) as client:
        assert (await client.get("/openapi.json")).status_code == 500
        assert (await client.get("/openapi.json")).json() == {"paths": {}}


@pytest.mark.asyncio
async def test_other_paths_build_no_schema():
    def build():
        raise AssertionError("the schema was built")

    async with _client(_app(build)) as client:
        assert (await client.get("/health")).status_code == 200


def test_a_new_process_answers_the_schema_and_other_requests_together():
    """FastAPI's route tables must be complete before the thread starts. Without them, the
    thread and the event loop build them at the same time and the schema answers 500."""
    result = subprocess.run(
        [sys.executable, "-c", _COLD_SCRIPT],
        cwd=API_DIR,
        capture_output=True,
        text=True,
        timeout=300,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    seen = json.loads(result.stdout.strip().splitlines()[-1])

    # The failure needs an unlucky moment, so its cause is checked too.
    assert seen["late_table_entries"] == 0
    assert seen["schema"] == 200
    assert seen["paths"] > 0
    assert seen["first_build_on_main_thread"] is False
    # The process answered during the build, not only before and after it.
    assert len(seen["health"]) > 5
    assert set(seen["health"]) == {200}
