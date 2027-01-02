import asyncio

from fastapi import FastAPI
from fastapi.routing import APIRoute, iter_route_contexts
from starlette.concurrency import run_in_threadpool


def build_route_tables(api: FastAPI, *, omit_unused_tags: bool = False) -> list[str]:
    """Build FastAPI's route tables and collect public operation IDs after mounting.

    FastAPI builds them on first use, with no lock. The first request of each process would
    stop all others for more than a second. A schema build in a thread would also build them
    at the same time as the event loop does, and fail.
    """
    operations = set()
    tags = set()
    for route in iter_route_contexts(api.routes):
        if isinstance(route.original_route, APIRoute) and route.include_in_schema:
            operations.add(route.operation_id or route.unique_id)
            tags.update(route.tags)
    if omit_unused_tags and api.openapi_tags:
        api.openapi_tags = [tag for tag in api.openapi_tags if tag["name"] in tags]
    return sorted(operations)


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
