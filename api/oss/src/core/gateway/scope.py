from typing import Any, Dict, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict

from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# The key of a connection's data that names the provider project the connected account
# lives in. Absent on a connection made in the deployment's shared provider project.
PROVIDER_PROJECT_ID_KEY = "provider_project_id"

RECONNECT_MESSAGE = (
    "This app must be connected again. Open the integration and choose Reconnect."
)


class ProviderScope(BaseModel):
    """Who a provider call is for, as the adapter must check it before the call leaves.

    `organization_id` is the organization of the request. `on_connection` marks a call on a
    stored connection; `provider_project_id` is then where that connection's account lives,
    and None means the deployment's shared provider project.
    """

    model_config = ConfigDict(frozen=True)

    organization_id: UUID
    on_connection: bool = False
    provider_project_id: Optional[str] = None
    has_account: bool = True

    @classmethod
    def in_project(
        cls, *, organization_id: UUID, provider_project_id: str
    ) -> "ProviderScope":
        """The scope of a call on the organization's own provider project itself, such
        as its event webhook. Checked like a call on a connection in that project."""
        return cls(
            organization_id=organization_id,
            on_connection=True,
            provider_project_id=provider_project_id,
        )

    @classmethod
    def for_connection(cls, *, organization_id: UUID, data: Any) -> "ProviderScope":
        """The scope of a call on a stored connection, from the connection's data."""
        provider_project_id = (
            data.get(PROVIDER_PROJECT_ID_KEY) if isinstance(data, dict) else None
        )
        if provider_project_id is not None and not (
            isinstance(provider_project_id, str) and provider_project_id
        ):
            # Read as "no project" this would fall back to the shared project.
            _refused(organization_id, "the connection names a malformed project")
        has_account = not (isinstance(data, dict) and bool(data.get("no_auth")))
        return cls(
            organization_id=organization_id,
            on_connection=True,
            provider_project_id=provider_project_id,
            has_account=has_account,
        )


class ProviderScopeRefused(Exception):
    """A provider call named a user, project or account outside the calling organization,
    or its organization could not be told."""

    # What the caller may read. The reason is for the log only.
    message = "The request was refused for this organization."

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class ProviderReconnectRequired(ProviderScopeRefused):
    """The account of the connection is in the shared provider project, which this
    deployment does not use any more."""

    message = RECONNECT_MESSAGE


async def organization_of(
    *, project_id: Optional[UUID], owner_organization_id: Optional[UUID] = None
) -> UUID:
    """The organization a provider call is for: a person's organization for their own
    connection, else the organization of the request's project."""
    if owner_organization_id is not None:
        return owner_organization_id
    # Imported here: the access service pulls in most of the core at import time.
    from oss.src.core.access.service import get_access_service

    organization_id = (
        await get_access_service().project_organization_id(project_id=project_id)
        if project_id is not None
        else None
    )
    if organization_id is None:
        _refused(None, "the project has no organization", project_id=project_id)
    return organization_id


def _refused(
    organization_id: Optional[UUID], reason: str, *, project_id: Optional[UUID] = None
):
    log.warning(
        "[provider.scope] call refused",
        organization_id=str(organization_id) if organization_id else None,
        project_id=str(project_id) if project_id else None,
        reason=reason,
    )
    raise ProviderScopeRefused(reason)


def log_scope_refusal(*, operation: str, request: Any, reason: str) -> None:
    """The refusal as the route saw it: who asked, in which organization and project,
    for which operation. The refused value itself is not logged."""
    log.warning(
        "[provider.scope] request refused",
        **_caller(operation=operation, request=request),
        reason=reason,
    )


def log_setup_failure(*, operation: str, request: Any, reason: str) -> None:
    """The organization's provider project could not be used: for whom, and why."""
    log.error(
        "[provider.scope] provider project not available",
        **_caller(operation=operation, request=request),
        reason=reason,
    )


def _caller(*, operation: str, request: Any) -> Dict[str, Optional[str]]:
    state = getattr(request, "state", None)
    return {
        "operation": operation,
        "organization_id": str(getattr(state, "organization_id", None) or "") or None,
        "project_id": str(getattr(state, "project_id", None) or "") or None,
        "user_id": str(getattr(state, "user_id", None) or "") or None,
    }
