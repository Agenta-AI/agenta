"""Finish work that must not stop halfway when the request that started it is cancelled."""

import asyncio
from functools import wraps
from typing import Optional


def finishes_before_cancel():
    """Decorator for a route whose steps belong together, such as a delete, the cache
    invalidation after it and its audit line. When the request is cancelled, the handler
    runs to its end first and only then is the cancellation raised."""

    def decorator(handler):
        @wraps(handler)
        async def wrapper(*args, **kwargs):
            task = asyncio.create_task(handler(*args, **kwargs))
            cancelled: Optional[asyncio.CancelledError] = None
            while not task.done():
                try:
                    # `wait` does not cancel the task when the caller is cancelled.
                    await asyncio.wait({task})
                except asyncio.CancelledError as exc:
                    cancelled = exc
            if cancelled is None:
                return task.result()
            if not task.cancelled():
                # Read the outcome, or asyncio reports an exception never retrieved.
                task.exception()
            raise cancelled

        return wrapper

    return decorator
