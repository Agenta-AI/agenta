"""Test doubles for the Composio project of each organization.

`FakeComposioProjectsVault` keeps platform secrets in memory, implementing the two
`VaultService` methods `ComposioProjects` calls. `projects_for` builds the real
`ComposioProjects` around it, with a project-to-organization map instead of the database,
so a test checks the same refusals production runs.
"""

from typing import Any, Awaitable, Callable, Dict, Mapping, Optional, Tuple
from uuid import UUID

from oss.src.core.gateway.providers.composio.projects import (
    ComposioOrganizationClient,
    ComposioProjects,
)
from oss.src.core.gateway.scope import ProviderScope
from oss.src.core.secrets.enums import SecretKind

# The organization a test runs as, unless it says otherwise.
TEST_ORGANIZATION_ID = UUID("00000000-0000-7000-8000-00000000a001")


class FakeComposioProjectsVault:
    def __init__(self) -> None:
        self.rows: Dict[Tuple[UUID, SecretKind], Dict[str, str]] = {}
        self.creations = 0

    def put(
        self,
        *,
        organization_id: UUID,
        provider_project_id: str,
        api_key: str,
        kind: SecretKind = SecretKind.COMPOSIO_PROJECT,
    ) -> None:
        self.rows[(organization_id, kind)] = {
            "provider_project_id": provider_project_id,
            "api_key": api_key,
        }

    async def get_platform_secret(
        self,
        *,
        organization_id: UUID,
        kind: SecretKind,
    ) -> Optional[Dict[str, str]]:
        return self.rows.get((organization_id, kind))

    async def create_platform_secret_once(
        self,
        *,
        organization_id: UUID,
        kind: SecretKind,
        create: Callable[[], Awaitable[Dict[str, str]]],
    ) -> Dict[str, str]:
        existing = self.rows.get((organization_id, kind))
        if existing is not None:
            return existing
        value = await create()
        self.creations += 1
        self.rows[(organization_id, kind)] = value
        return value


def projects_for(
    *,
    shared_api_key: str = "shared-composio-key",
    project_organizations: Optional[Mapping[UUID, UUID]] = None,
    organization_id: UUID = TEST_ORGANIZATION_ID,
    vault: Optional[Any] = None,
    organization_client: Optional[ComposioOrganizationClient] = None,
    api_url: str = "https://backend.composio.test/api/v3.1",
) -> ComposioProjects:
    """`ComposioProjects` for a test. Without `project_organizations`, every project id
    belongs to `organization_id`, which is what a single-organization test means."""

    async def project_organization(project_id: UUID) -> Optional[UUID]:
        if project_organizations is None:
            return organization_id
        return project_organizations.get(project_id)

    return ComposioProjects(
        shared_api_key=shared_api_key,
        api_url=api_url,
        vault=vault,
        project_organization=project_organization,
        organization_client=organization_client,
    )


def scope_for(
    organization_id: UUID = TEST_ORGANIZATION_ID, *, data=None
) -> ProviderScope:
    """The scope of a call on a stored connection in `organization_id`."""
    return ProviderScope.for_connection(organization_id=organization_id, data=data)


def organization_scope(organization_id: UUID = TEST_ORGANIZATION_ID) -> ProviderScope:
    """The scope of a call not tied to one stored connection, such as a tool search."""
    return ProviderScope(organization_id=organization_id)
