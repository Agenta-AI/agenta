import asyncio

from starlette.concurrency import run_in_threadpool


class OpenAPISchemaMiddleware:
    """Build the OpenAPI schema in a thread, on the first request for it.

    FastAPI builds the schema inside its async handler. For this API that takes several
    seconds, and the process would answer nothing else in that time, health checks included.
    FastAPI caches the schema on the app, so its handler finds it ready here.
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
