import asyncio

from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from starlette.concurrency import run_in_threadpool


def build_route_tables(api: FastAPI) -> None:
    """Build FastAPI's route tables now, once every router is on the app.

    FastAPI builds them on first use, with no lock. The first request of each process would
    stop all others for more than a second. A schema build in a thread would also build them
    at the same time as the event loop does, and fail.
    """
    for _ in iter_route_contexts(api.routes):
        pass


class OpenAPISchemaMiddleware:
    """Build the OpenAPI schema in a thread, on the first request for it.

    FastAPI builds the schema inside its async handler. For this API that takes several
    seconds, and the process would answer nothing else in that time, health checks included.
    FastAPI caches the schema on the app, so its handler finds it ready here. The app must
    have its route tables: see `build_route_tables`.
    """

    def __init__(self, app, api):
        self.app = app
        self._api = api
        self._lock = asyncio.Lock()

    async def __call__(self, scope, receive, send):
        if (
            scope["type"] == "http"
            and scope["path"] == self._api.openapi_url
            and not self._api.openapi_schema
        ):
            async with self._lock:
                if not self._api.openapi_schema:
                    await run_in_threadpool(self._api.openapi)
        await self.app(scope, receive, send)
