import asyncio
import time
from typing import Optional
from uuid import UUID

from oss.src.core.cost_limits.types import (
    CostLimitExceeded,
    CostLimitGroup,
    CostLimitScope,
    CostLimitUnavailable,
)
from oss.src.dbs.redis.shared.engine import get_streams_engine
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

_KEY_PREFIX = "cost_limit:"

# Bounds the time one check, with both its counters, adds to a request when Redis is slow;
# a slow answer refuses.
_REDIS_TIMEOUT_SECONDS = 0.5


def cost_limits_enabled() -> bool:
    enabled = env.agenta.api.cost_limits.enabled
    return env.stripe.enabled if enabled is None else enabled


def _counter_store():
    # The durable Redis: it never evicts keys, so memory pressure cannot reset a counter.
    # A full store refuses the write, and the limit then refuses the request.
    return get_streams_engine().get_redis()


async def _count(key: str, window_seconds: int, *, timeout: float) -> int:
    """Add one to the counter and return its new value, in one transaction so the counter
    is never left without its expiry."""
    pipe = _counter_store().pipeline(transaction=True)
    pipe.incr(key)
    pipe.expire(key, window_seconds)
    count, _ = await asyncio.wait_for(pipe.execute(), timeout=timeout)
    return int(count)


async def enforce_cost_limit(
    *,
    group: CostLimitGroup,
    organization_id: Optional[UUID | str],
    user_id: Optional[UUID | str],
) -> None:
    """Count one action of `group` for the user and for the organization, and raise
    `CostLimitExceeded` when either is above its limit in the current window.

    Fails closed: when the counters cannot be read, it raises `CostLimitUnavailable`.
    Every refusal writes one log line."""
    if not cost_limits_enabled():
        return

    limit = env.agenta.api.cost_limits.limits[group.value]
    window_seconds = limit.window_seconds
    now = int(time.time())
    window = now // window_seconds
    retry_after_seconds = (window + 1) * window_seconds - now

    counted: list[tuple[CostLimitScope, str, int]] = [
        (scope, str(owner_id), maximum)
        for scope, owner_id, maximum in (
            (CostLimitScope.USER, user_id, limit.user),
            (CostLimitScope.ORGANIZATION, organization_id, limit.organization),
        )
        if owner_id
    ]
    if not counted:
        # Callers only reach here with an authenticated request or run; an action with
        # no owner to count against is refused rather than left unlimited.
        log.error(
            "[cost-limits] refused group=%s reason=no_owner",
            group.value,
        )
        raise CostLimitUnavailable(group=group)

    # The user counter first: a request refused for its user does not spend its
    # organization's allowance, so one user can use at most its own limit of it.
    deadline = time.monotonic() + _REDIS_TIMEOUT_SECONDS
    for scope, owner_id, maximum in counted:
        key = f"{_KEY_PREFIX}{group.value}:{scope.value}:{owner_id}:{window}"
        try:
            count = await _count(
                key, window_seconds, timeout=deadline - time.monotonic()
            )
        except Exception as e:  # pylint: disable=broad-exception-caught
            # The error type only: a store error message can carry its connection details.
            log.error(
                "[cost-limits] refused group=%s reason=store_unavailable error=%s organization_id=%s user_id=%s",
                group.value,
                type(e).__name__,
                organization_id,
                user_id,
            )
            raise CostLimitUnavailable(group=group) from None

        if count > maximum:
            log.warning(
                "[cost-limits] refused group=%s reason=over_limit scope=%s organization_id=%s user_id=%s count=%s max=%s window_seconds=%s",
                group.value,
                scope.value,
                organization_id,
                user_id,
                count,
                maximum,
                window_seconds,
            )
            raise CostLimitExceeded(
                group=group,
                scope=scope,
                retry_after_seconds=retry_after_seconds,
            )
