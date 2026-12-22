from fastapi import Request
from fastapi.responses import JSONResponse

from oss.src.core.cost_limits.service import cost_limits_enabled, enforce_cost_limit
from oss.src.core.cost_limits.types import (
    CostLimitExceeded,
    CostLimitUnavailable,
    cost_limit_group_for,
)

# The model SDKs retry a 429 and a 503 by default; a refusal that lasts until the window
# ends must not turn into minutes of retries. Both SDKs read this header first.
_NO_RETRY = {"x-should-retry": "false"}


async def cost_limits_middleware(request: Request, call_next):
    """Refuse a request on a route that costs the platform money when its user or its
    organization is above the group's limit, or when the limit store cannot answer.
    Runs after `auth_middleware`, so the ids on `request.state` are the caller's."""
    if not cost_limits_enabled() or getattr(request.state, "admin", False):
        return await call_next(request)

    path = request.scope.get("path") or ""
    root_path = request.scope.get("root_path")
    if root_path and path.startswith(root_path):
        path = path[len(root_path) :] or "/"
    group = cost_limit_group_for(request.method, path)
    if group is None:
        return await call_next(request)

    try:
        await enforce_cost_limit(
            group=group,
            organization_id=getattr(request.state, "organization_id", None),
            user_id=getattr(request.state, "user_id", None),
        )
    except (CostLimitExceeded, CostLimitUnavailable) as e:
        return cost_limit_response(e)

    return await call_next(request)


def cost_limit_response(
    error: CostLimitExceeded | CostLimitUnavailable,
) -> JSONResponse:
    if isinstance(error, CostLimitExceeded):
        return JSONResponse(
            status_code=429,
            content={"detail": error.message},
            headers={**_NO_RETRY, "Retry-After": str(error.retry_after_seconds)},
        )
    return JSONResponse(
        status_code=503,
        content={"detail": error.message},
        headers=_NO_RETRY,
    )
