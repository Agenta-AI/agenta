import re
from enum import Enum
from typing import Optional


class CostLimitGroup(str, Enum):
    """Routes and actions that make the platform pay a vendor. Each group has one limit
    per user and one per organization, `env.agenta.api.cost_limits.limits[<value>]`."""

    # Model calls on the platform's own provider accounts (the built-in LLM gateway).
    MODEL_CALLS = "model_calls"
    # Agent turns that start a sandbox on the platform's provider account. Counted at the
    # runner's turn admission, not by route.
    SANDBOX_TURNS = "sandbox_turns"
    # AI services such as refine prompt, which run on the platform's provider keys.
    AI_SERVICES = "ai_services"
    # Evaluation runs created, started or processed.
    EVALUATIONS = "evaluations"
    # E-mails the API sends for a signed-in user: invitations and password resets.
    EMAILS = "emails"
    # Files written to the platform's object store.
    UPLOADS = "uploads"
    # Calls and connections on the platform's tool vendor account (Composio).
    TOOLS = "tools"


class CostLimitScope(str, Enum):
    USER = "user"
    ORGANIZATION = "organization"


class CostLimitExceeded(Exception):
    def __init__(
        self,
        *,
        group: CostLimitGroup,
        scope: CostLimitScope,
        retry_after_seconds: int,
    ):
        self.group = group
        self.scope = scope
        self.retry_after_seconds = retry_after_seconds
        self.message = (
            "This organization has reached its usage limit for this action. "
            "Try again later."
            if scope == CostLimitScope.ORGANIZATION
            else "You have reached your usage limit for this action. Try again later."
        )
        super().__init__(self.message)


class CostLimitUnavailable(Exception):
    def __init__(self, *, group: CostLimitGroup):
        self.group = group
        self.message = "This action is not available right now. Try again later."
        super().__init__(self.message)


# The routes the middleware counts, before the handler runs, for the user and the
# organization of the request: (method, path, group). Paths are the API paths without the
# `/api` root and without the `/preview` prefix; `{}` matches one path segment and a trailing
# `/**` any rest.
COST_LIMIT_ROUTES: tuple[tuple[str, str, CostLimitGroup], ...] = (
    ("post", "/gateways/llms/builtin/**", CostLimitGroup.MODEL_CALLS),
    #
    ("post", "/ai/services/tools/call", CostLimitGroup.AI_SERVICES),
    #
    ("post", "/evaluations/runs", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/evaluations", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/evaluations/{}/start", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/evaluations/{}/process", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/evaluations/{}/open", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/queues", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/queues/{}/traces", CostLimitGroup.EVALUATIONS),
    ("post", "/simple/queues/{}/testcases", CostLimitGroup.EVALUATIONS),
    ("post", "/evaluations/runs/open", CostLimitGroup.EVALUATIONS),
    ("post", "/evaluations/runs/{}/open", CostLimitGroup.EVALUATIONS),
    #
    # Invitations count in their handlers, against the organization they invite to.
    ("post", "/profile/reset-password", CostLimitGroup.EMAILS),
    #
    ("post", "/mounts/{}/files/upload", CostLimitGroup.UPLOADS),
    ("post", "/mounts/{}/files/folder", CostLimitGroup.UPLOADS),
    ("put", "/mounts/{}/files", CostLimitGroup.UPLOADS),
    ("post", "/sessions/attachments", CostLimitGroup.UPLOADS),
    ("post", "/sessions/mounts/files/upload", CostLimitGroup.UPLOADS),
    ("post", "/sessions/mounts/{}/files/upload", CostLimitGroup.UPLOADS),
    #
    ("post", "/tools/call", CostLimitGroup.TOOLS),
    ("post", "/tools/discover", CostLimitGroup.TOOLS),
    ("post", "/tools/connections", CostLimitGroup.TOOLS),
    ("post", "/tools/connections/{}/refresh", CostLimitGroup.TOOLS),
    ("post", "/triggers/connections", CostLimitGroup.TOOLS),
    ("post", "/triggers/connections/{}/refresh", CostLimitGroup.TOOLS),
    ("post", "/triggers/subscriptions", CostLimitGroup.TOOLS),
    ("post", "/triggers/subscriptions/test", CostLimitGroup.TOOLS),
    ("post", "/triggers/subscriptions/{}/refresh", CostLimitGroup.TOOLS),
    ("post", "/triggers/subscriptions/{}/start", CostLimitGroup.TOOLS),
    ("put", "/triggers/subscriptions/{}", CostLimitGroup.TOOLS),
    ("post", "/gateways/mcps/builtin/**", CostLimitGroup.TOOLS),
)


def _compile(path: str) -> re.Pattern[str]:
    rest = path.endswith("/**")
    parts = (path[:-3] if rest else path).split("/")
    body = "/".join("[^/]+" if part == "{}" else re.escape(part) for part in parts)
    return re.compile("^" + body + ("/.+" if rest else "") + "$")


_COMPILED_ROUTES = tuple(
    (method, _compile(path), group) for method, path, group in COST_LIMIT_ROUTES
)


def cost_limit_group_for(method: str, path: str) -> Optional[CostLimitGroup]:
    """The group of a request, or None when the route costs the platform nothing."""
    method = method.lower()
    if path.startswith("/preview/"):
        path = path[len("/preview") :]
    path = path.rstrip("/") or "/"
    for route_method, pattern, group in _COMPILED_ROUTES:
        if method == route_method and pattern.match(path):
            return group
    return None
