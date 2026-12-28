import asyncio
from collections.abc import Awaitable, Callable, Iterable
from typing import Optional

from starlette.middleware.base import BaseHTTPMiddleware, DispatchFunction
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from oss.src.core.gateways.cleanup import run_shielded


async def _drain_task(task: asyncio.Task[None]) -> None:
    try:
        await task
    except (asyncio.CancelledError, Exception):
        pass


class _PassthroughResponse(Response):
    def __init__(
        self,
        *,
        status_code: int,
        raw_headers: Iterable[tuple[bytes, bytes]],
        send_body: Callable[[int, list[tuple[bytes, bytes]], Send], Awaitable[None]],
    ) -> None:
        self.status_code = status_code
        self.raw_headers = list(raw_headers)
        self.body = b""
        self.background = None
        self._send_body = send_body

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        await self._send_body(self.status_code, self.raw_headers, send)


class StreamingPassthroughMiddleware:
    """Pure ASGI bypass around Starlette BaseHTTPMiddleware for selected paths.

    Starlette's BaseHTTPMiddleware captures post-header streaming exceptions in
    its background task and emits a clean ``more_body=False`` frame before
    re-raising. For matching paths this middleware runs the wrapped dispatch
    functions directly and forwards downstream ASGI body messages verbatim so
    mid-stream failures reach the caller without a terminating empty frame.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        paths: tuple[str, ...] = (),
    ) -> None:
        self.app = app
        self._paths = paths
        dispatch_funcs: list[DispatchFunction] = []
        downstream: ASGIApp = app
        while isinstance(downstream, BaseHTTPMiddleware):
            dispatch_funcs.append(downstream.dispatch_func)
            downstream = downstream.app
        self._dispatch_funcs = tuple(dispatch_funcs)
        self._downstream = downstream

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or not self._dispatch_funcs
            or not scope.get("path", "").startswith(self._paths)
        ):
            await self.app(scope, receive, send)
            return

        debug_message: Optional[Message] = None
        start_future: asyncio.Future[Message] = (
            asyncio.get_running_loop().create_future()
        )
        outer_send_ready = asyncio.Event()
        active_send: Optional[Send] = None
        downstream_task: Optional[asyncio.Task[None]] = None

        async def _downstream_send(message: Message) -> None:
            nonlocal debug_message
            message_type = message["type"]
            if message_type == "http.response.debug":
                debug_message = message
                return
            if message_type == "http.response.start":
                if not start_future.done():
                    start_future.set_result(message)
                await outer_send_ready.wait()
                return
            assert active_send is not None
            await active_send(message)

        async def _send_body(
            status_code: int,
            raw_headers: list[tuple[bytes, bytes]],
            outer_send: Send,
        ) -> None:
            nonlocal active_send
            if debug_message is not None:
                await outer_send(debug_message)
            await outer_send(
                {
                    "type": "http.response.start",
                    "status": status_code,
                    "headers": raw_headers,
                }
            )
            active_send = outer_send
            outer_send_ready.set()
            assert downstream_task is not None
            await downstream_task

        async def _call_downstream(_request: Request) -> Response:
            nonlocal downstream_task
            downstream_task = asyncio.create_task(
                self._downstream(scope, receive, _downstream_send)
            )
            await asyncio.wait(
                {start_future, downstream_task},
                return_when=asyncio.FIRST_COMPLETED,
            )

            if start_future.done():
                start_message = start_future.result()
                return _PassthroughResponse(
                    status_code=start_message["status"],
                    raw_headers=start_message.get("headers", ()),
                    send_body=_send_body,
                )

            downstream_task.result()
            raise RuntimeError("No response returned.")

        call_next: Callable[[Request], Awaitable[Response]] = _call_downstream
        for dispatch_func in reversed(self._dispatch_funcs):
            next_handler = call_next

            async def _step(
                req: Request,
                _dispatch: DispatchFunction = dispatch_func,
                _next: Callable[[Request], Awaitable[Response]] = next_handler,
            ) -> Response:
                return await _dispatch(req, _next)

            call_next = _step

        request = Request(scope, receive)
        try:
            response = await call_next(request)
            await response(scope, receive, send)
        finally:
            if downstream_task is not None and not downstream_task.done():
                downstream_task.cancel()
                await run_shielded(_drain_task(downstream_task))
