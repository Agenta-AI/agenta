"""The first request for the OpenAPI schema must not stop the other requests."""

import asyncio
import threading

import httpx
import pytest
from fastapi import FastAPI

from oss.src.middlewares.openapi_schema import OpenAPISchemaMiddleware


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
