"""The time window of the refresh routes that the scheduled jobs call each minute.

The API takes the window from its own clock and accepts one refresh per minute.
"""

from datetime import datetime, timedelta, timezone
from typing import Optional

from oss.src.utils.locking import acquire_lock
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

REFRESH_INTERVAL_MINUTES = 1

# Longer than the minute it guards, so no second call can claim the same minute.
_CLAIM_TTL_SECONDS = 120


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def claim_refresh_window(job: str) -> Optional[datetime]:
    """Claim the current minute for `job`. Returns the start of its window, the minute
    that just ended, or `None` when an earlier call claimed the same minute.

    The claim is never released: a minute whose run failed is not run again. Without an
    answer from Redis this logs the error and raises, so the route does not run.
    """
    minute = _now().replace(second=0, microsecond=0)
    claimed = await acquire_lock(
        namespace="refresh-window",
        key={"job": job, "minute": minute.isoformat()},
        ttl=_CLAIM_TTL_SECONDS,
        strict=True,
    )
    if not claimed:
        log.info(
            "[refresh-window] Skipped (minute already claimed)",
            job=job,
            minute=minute.isoformat(),
        )
        return None

    return minute - timedelta(minutes=REFRESH_INTERVAL_MINUTES)
