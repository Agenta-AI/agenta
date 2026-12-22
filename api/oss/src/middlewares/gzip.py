from fastapi.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send


class ConditionalGZipMiddleware:
    def __init__(
        self,
        app: ASGIApp,
        *,
        excluded_prefixes: tuple[str, ...] = (),
        minimum_size: int = 1000,
        compresslevel: int = 5,
    ) -> None:
        self.app = app
        self._excluded_prefixes = excluded_prefixes
        self._gzip = GZipMiddleware(
            app,
            minimum_size=minimum_size,
            compresslevel=compresslevel,
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = scope.get("path", "")
            if any(path.startswith(prefix) for prefix in self._excluded_prefixes):
                await self.app(scope, receive, send)
                return
        await self._gzip(scope, receive, send)
