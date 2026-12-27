from typing import Dict

from starlette.types import ASGIApp, Message, Receive, Scope, Send

_FORWARD_STREAM_STATE_KEY = "agenta.forward_stream_state"


def mark_forward_stream_failed(scope: Scope) -> None:
    """Record that the forwarded upstream stream failed before finishing."""
    state = scope.get(_FORWARD_STREAM_STATE_KEY)
    if isinstance(state, dict):
        state["failed"] = True


class ForwardStreamErrorMiddleware:
    """Drop synthetic empty final body frames after a forwarded stream fails."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # One shared mutable dict in scope survives shallow copies across Mounts.
        state: Dict[str, bool] = scope.setdefault(
            _FORWARD_STREAM_STATE_KEY,
            {"failed": False},
        )

        async def _send(message: Message) -> None:
            if (
                state.get("failed")
                and message.get("type") == "http.response.body"
                and not message.get("more_body", False)
                and not message.get("body", b"")
            ):
                return
            await send(message)

        await self.app(scope, receive, _send)
