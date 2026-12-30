import asyncio
from contextlib import asynccontextmanager
from typing import AsyncIterator
from uuid import UUID

from oss.src.core.channels.dtos import ChannelCapabilities
from oss.src.utils import locking

_NAMESPACE = "channels:conversation"
# Longer than a post takes, so only a worker that died leaves the lock behind.
_TTL_SECONDS = 60
_POLL_SECONDS = 0.1


@asynccontextmanager
async def conversation_lock(
    *, capabilities: ChannelCapabilities, thread_id: UUID, wait_seconds: float = 0.0
) -> AsyncIterator[bool]:
    """Keep progress ("Thinking…", a tool step) and the end of a run (an answer, a
    failure, a question) apart across workers, where the channel declares that
    progress reopens a finished conversation. Yields whether the caller holds the
    lock: progress is dropped without it, and the end of a run is posted anyway.
    Every other channel takes no lock and always gets True."""

    if not capabilities.rendering.controls.progress_reopens:
        yield True
        return

    loop = asyncio.get_running_loop()
    deadline = loop.time() + wait_seconds
    owner = None
    while True:
        try:
            owner = await locking.acquire_lock(
                namespace=_NAMESPACE, key=str(thread_id), ttl=_TTL_SECONDS, strict=True
            )
        except Exception:  # noqa: BLE001
            break  # Redis does not answer (logged there): no use to wait
        if owner or loop.time() >= deadline:
            break
        await asyncio.sleep(_POLL_SECONDS)
    try:
        yield owner is not None
    finally:
        if owner:
            await locking.release_lock(
                namespace=_NAMESPACE, key=str(thread_id), owner=owner
            )
