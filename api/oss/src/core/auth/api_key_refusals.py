"""The limit on refused API keys, and the log line of each refusal.

Each refused key counts once in three fixed-window Redis counters, over all client
addresses: every refused key, the refused keys with its prefix, and the refused keys for
its project (the key's project when the cached state names it, else the `project_id`
query parameter). When one counter is above its limit (`env.agenta.api_key_refusal_limit`),
the refusal is answered with 429 instead of 401. Only refusals count, and the limit only
changes the answer to a refusal, so a valid key is never counted and never refused here.

The log line names the key by `api_key_prefix_log_ref` of its prefix, never by the key.
When Redis does not answer, the refusal is still a 401 and the outage is logged once.
"""

import asyncio
from typing import NoReturn, Optional
from uuid import UUID

from fastapi import Request
from supertokens_python.framework.fastapi.fastapi_request import FastApiRequest

from oss.src.core.access.api_keys import split_api_key_token
from oss.src.core.auth.helper import api_key_prefix_log_ref
from oss.src.dbs.redis.shared.engine import get_cache_engine
from oss.src.utils.client_ip import get_client_ip
from oss.src.utils.env import env
from oss.src.utils.exceptions import TooManyRequestsException, UnauthorizedException
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

API_KEY_REFUSAL_LIMIT_MESSAGE = (
    "Too many requests with an API key that is not valid. Try again later."
)

# One hash tag for every counter, so the script touches one slot on a Redis cluster.
_KEY_ROOT = "{auth:api_key:refusals}:"

# The most time the count adds to a refused request. redis-py retries a failed command
# with backoff, so without a bound a Redis outage would add seconds to each refusal.
_REDIS_TIMEOUT_SECONDS = 0.5

# True while Redis is failing, so an outage logs one warning and not one per request.
_redis_failing = False

# KEYS[1] is the total counter, the others the prefix and project counters. Each INCR,
# and its EXPIRE when the INCR made the counter, run in one step, so a worker that dies
# between the two cannot leave a counter that never expires. Once the total is above
# ARGV[2], the other counters are not touched: the answer is 429 anyway, and a client
# cannot make new Redis keys with new prefixes or project ids.
_COUNT_REFUSAL = """
local function count(key)
    local value = redis.call('INCR', key)
    if value == 1 then
        redis.call('EXPIRE', key, ARGV[1])
    end
    return value
end
local counts = {count(KEYS[1])}
if counts[1] > tonumber(ARGV[2]) then
    return counts
end
for i = 2, #KEYS do
    counts[i] = count(KEYS[i])
end
return counts
"""


def _uuid_text(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    try:
        return str(UUID(str(value)))
    except ValueError:
        return None


async def _count(keys: list[str], *, window_seconds: int, total: int) -> list[int]:
    counts = await asyncio.wait_for(
        get_cache_engine().eval(
            _COUNT_REFUSAL, len(keys), *keys, window_seconds, total
        ),
        timeout=_REDIS_TIMEOUT_SECONDS,
    )
    return [int(count) for count in counts]


async def _limited_by(
    *, prefix_ref: Optional[str], project_id: Optional[str]
) -> Optional[str]:
    """Count one refusal. Return the name of the first counter above its limit, or None.
    None too when Redis does not answer: then the refusal stays a 401."""

    global _redis_failing

    config = env.agenta.api_key_refusal_limit
    counters = [("total", _KEY_ROOT + "total", config.total)]
    if prefix_ref:
        counters.append(
            ("prefix", _KEY_ROOT + "prefix:" + prefix_ref, config.per_prefix)
        )
    if project_id:
        counters.append(
            ("project", _KEY_ROOT + "project:" + project_id, config.per_project)
        )

    try:
        counts = await _count(
            [key for _, key, _ in counters],
            window_seconds=config.window_seconds,
            total=config.total,
        )
    except Exception:  # pylint: disable=broad-exception-caught
        if not _redis_failing:
            _redis_failing = True
            log.warning(
                "[auth] api key refusal limit skipped until Redis answers again",
                exc_info=True,
            )
        return None

    if _redis_failing:
        _redis_failing = False
        log.info("[auth] api key refusal limit active again, Redis answers")

    for (name, _, limit), count in zip(counters, counts):
        if count > limit:
            if count == limit + 1:
                # Once per counter and window: the moment it goes above the limit.
                log.warning(
                    "[auth] api key refusal limit reached",
                    limit_name=name,
                    limit=limit,
                    window_seconds=config.window_seconds,
                    api_key_prefix_ref=prefix_ref if name == "prefix" else None,
                    target_project_id=project_id if name == "project" else None,
                )
            return name
    return None


async def count_api_key_refusal(
    *,
    token: str,
    project_id: Optional[str] = None,
    request: Optional[Request] = None,
    source: str = "auth",
    status_when_limited: int = 429,
) -> Optional[str]:
    """Count and log one refused key. Return the name of the counter above its limit,
    or None. The log line names the refusal: `malformed` (not `<prefix>.<secret>`) or
    `invalid` (no live key with this value: unknown, expired or deleted). `project_id`
    is the key's project when known; else the request's `project_id` query parameter
    counts.
    `status_when_limited` is the status the caller answers above a limit, for the log
    line: a caller that keeps its own answer passes 401."""

    parts = split_api_key_token(token)
    prefix_ref = api_key_prefix_log_ref(parts[0]) if parts and parts[0] else None
    target_project_id = _uuid_text(project_id) or (
        _uuid_text(request.query_params.get("project_id")) if request else None
    )

    limited_by = None
    if env.agenta.api_key_refusal_limit.enabled:
        limited_by = await _limited_by(
            prefix_ref=prefix_ref, project_id=target_project_id
        )

    client = request.client if request else None
    log.info(
        "[auth] api key refused",
        api_key_refusal="invalid" if parts else "malformed",
        status=status_when_limited if limited_by else 401,
        limit_name=limited_by,
        source=source,
        credential_kind="api_key",
        api_key_prefix_ref=prefix_ref,
        target_project_id=target_project_id,
        method=request.method if request else None,
        path=request.url.path if request else None,
        client_ip=get_client_ip(FastApiRequest(request)) if request else None,
        peer_ip=client.host if client else None,
    )
    return limited_by


async def refuse_api_key(
    request: Request,
    *,
    token: str,
    project_id: Optional[str] = None,
) -> NoReturn:
    """Count and log a refused key, then raise 401, or 429 when a counter is above its
    limit."""

    limited_by = await count_api_key_refusal(
        token=token, project_id=project_id, request=request
    )
    if limited_by:
        exc = TooManyRequestsException(message=API_KEY_REFUSAL_LIMIT_MESSAGE)
        exc.headers = {
            "Retry-After": str(env.agenta.api_key_refusal_limit.window_seconds)
        }
        raise exc
    raise UnauthorizedException()
