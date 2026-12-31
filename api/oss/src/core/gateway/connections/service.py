import asyncio
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence
from uuid import UUID

from oss.src.utils.logging import get_module_logger
from oss.src.utils.env import env

from oss.src.core.gateway.providers.composio.errors import composio_log_reason
from oss.src.core.gateway.scope import (
    PROVIDER_PROJECT_ID_KEY,
    ProviderScope,
    organization_of,
)
from oss.src.core.secrets.dtos import SecretOwner
from oss.src.core.gateway.connections.dtos import (
    Connection,
    ConnectionCreate,
    ConnectionRequest,
    Usage,
    entity_for,
)
from oss.src.core.gateway.connections.interfaces import ConnectionsDAOInterface
from oss.src.core.gateway.connections.registry import ConnectionsGatewayRegistry
from oss.src.core.gateway.connections.exceptions import (
    ConnectionInactiveError,
    ConnectionNotFoundError,
)
from oss.src.core.gateway.connections.utils import make_oauth_state


log = get_module_logger(__name__)

# The OAuth callback stays on the /tools router so the public contract is
# unchanged even though the connection now lives in its own domain.
_CALLBACK_PATH = "/tools/connections/callback"

# At start, then 1, 5 and 15 minutes later.
_MARK_WAITS_SECONDS = (0, 60, 240, 600)


class ConnectionsService:
    """The service that owns gateway_connections: a project's connections, and a
    person's own connections (`owner`, a user `SecretOwner`).

    Returns domain ``Connection`` DTOs. Downstream domains (tools, triggers)
    consume this service; it never imports from them.
    """

    def __init__(
        self,
        *,
        connections_dao: ConnectionsDAOInterface,
        adapter_registry: ConnectionsGatewayRegistry,
        project_per_organization: bool = False,
    ):
        self.connections_dao = connections_dao
        self.project_per_organization = project_per_organization
        self.adapter_registry = adapter_registry
        self.on_reconnected: Optional[Callable[..., Awaitable[None]]] = None

    # -----------------------------------------------------------------------
    # Reads
    # -----------------------------------------------------------------------

    async def query_connections(
        self,
        *,
        project_id: UUID,
        #
        provider_key: Optional[str] = None,
        integration_key: Optional[str] = None,
        is_active: Optional[bool] = True,
    ) -> List[Connection]:
        """Query connections with optional filtering. Defaults to active-only."""
        return await self.connections_dao.query_connections(
            project_id=project_id,
            provider_key=provider_key,
            integration_key=integration_key,
            is_active=is_active,
        )

    async def list_connections(
        self,
        *,
        project_id: UUID,
        provider_key: str,
        integration_key: str,
    ) -> List[Connection]:
        """List connections for a specific integration (catalog enrichment)."""
        return await self.connections_dao.query_connections(
            project_id=project_id,
            provider_key=provider_key,
            integration_key=integration_key,
        )

    async def get_connection(
        self,
        *,
        project_id: Optional[UUID],
        connection_id: UUID,
        owner: Optional[SecretOwner] = None,
    ) -> Optional[Connection]:
        """Return a single connection by ID, of the project or of the person `owner`."""
        # Read-only by design: do not mutate local state during GET.
        return await self.connections_dao.get_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
        )

    async def find_connection_by_provider_connection_id(
        self,
        *,
        project_id: UUID,
        provider_connection_id: str,
    ) -> Optional[Connection]:
        """Find a project's connection by its provider-side ID (for OAuth callbacks)."""
        return await self.connections_dao.find_connection_by_provider_id(
            project_id=project_id,
            provider_connection_id=provider_connection_id,
        )

    async def activate_connection_by_provider_connection_id(
        self,
        *,
        project_id: UUID,
        provider_connection_id: str,
    ) -> Optional[Connection]:
        """Mark a connection valid+active after OAuth completes."""
        activation = await self.connections_dao.activate_connection_by_provider_id(
            project_id=project_id,
            provider_connection_id=provider_connection_id,
            require_provider_project=self.project_per_organization,
        )
        if activation is None:
            return None
        connection = activation.connection
        if activation.reconnected and self.on_reconnected is not None:
            try:
                await self.on_reconnected(
                    project_id=project_id,
                    connection=connection,
                )
            except Exception as e:  # noqa: BLE001 - best effort; never undo reconnect
                log.warning(
                    "Post-reconnect hook failed for connection %s: %s",
                    connection.id,
                    composio_log_reason(e),
                )
        return connection

    async def mark_shared_connections_for_reconnect(
        self, *, waits_seconds: Sequence[float] = _MARK_WAITS_SECONDS
    ) -> None:
        """Mark the connections of the shared provider project after each wait. Repeated,
        because a process of the version or setting before can still make or activate one
        during a rollout, and because one run can fail."""
        for wait in waits_seconds:
            await asyncio.sleep(wait)
            try:
                marked = (
                    await self.connections_dao.mark_shared_connections_for_reconnect()
                )
            except Exception as e:  # noqa: BLE001 - the next run tries again
                log.error(
                    "Marking shared provider connections for reconnect failed: %s",
                    type(e).__name__,
                )
                continue
            if marked:
                log.info("Marked %s shared provider connections for reconnect", marked)

    async def usage(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
    ) -> Usage:
        """Report cross-domain usage of a connection (C7).

        The seam for "used by tools / N subs". Tools and triggers read the same
        shared row, so this is a read-only count of consumers. Subscriptions are
        not yet a consumer in this WP, so the count is the seam (0).
        """
        conn = await self.connections_dao.get_connection(
            project_id=project_id,
            connection_id=connection_id,
        )
        if not conn:
            raise ConnectionNotFoundError(connection_id=str(connection_id))

        return Usage(
            tools=True,
            subscriptions=0,
        )

    # -----------------------------------------------------------------------
    # Writes
    # -----------------------------------------------------------------------

    async def initiate_connection(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        connection_create: ConnectionCreate,
        owner: Optional[SecretOwner] = None,
    ) -> Connection:
        """Initiate a provider connection and persist it locally in pending state.

        With a user `owner` the connection is that person's own, in their organization:
        the provider user is the person's entity, the OAuth state signs the owner so the
        callback activates that row only, and no project is stored."""
        provider_key = connection_create.provider_key.value
        integration_key = connection_create.integration_key

        adapter = self.adapter_registry.get(provider_key)

        # Reject known collisions before the provider creates an account link.
        if owner is None and provider_key == "composio" and connection_create.name:
            await self.connections_dao.check_mcp_name(
                project_id=project_id, name=connection_create.name
            )

        # Callback URL is server-owned. Do not trust/require client-provided values.
        # Embed a signed state token so the callback can scope the activation.
        state = make_oauth_state(
            project_id=project_id,
            user_id=user_id,
            secret_key=env.agenta.crypt_key,
            slug=connection_create.slug,
            integration_key=integration_key,
            user_organization_id=owner.organization_id if owner else None,
        )
        callback_url = f"{env.agenta.api_url}{_CALLBACK_PATH}?state={state}"

        # Initiate with provider
        connection_create_data = connection_create.data
        organization_id = await organization_of(
            project_id=project_id,
            owner_organization_id=owner.organization_id if owner else None,
        )
        provider_result = await adapter.initiate_connection(
            request=ConnectionRequest(
                user_id=entity_for(owner=owner, project_id=project_id),
                integration_key=integration_key,
                auth_scheme=connection_create_data.auth_scheme.value
                if connection_create_data and connection_create_data.auth_scheme
                else None,
                callback_url=callback_url,
            ),
            scope=ProviderScope(organization_id=organization_id),
        )

        # Effective auth scheme is a durable fact about the connection; persist it.
        auth_scheme = (
            connection_create_data.auth_scheme.value
            if connection_create_data and connection_create_data.auth_scheme
            else None
        )

        # Merge provider-returned connection_data with service-level project_id.
        # The adapter owns provider-specific field names; the service adds project scope.
        data: Dict[str, Any] = dict(provider_result.connection_data)
        if owner is None:
            data["project_id"] = str(project_id)
        data["auth_scheme"] = auth_scheme
        connection_create.data = data

        # Validity is server-owned, never client-supplied. An auth-backed connection is
        # not valid until its OAuth callback flips is_valid; a no-auth toolkit has no
        # flow, so the server marks it valid up front (only after the adapter confirmed
        # no-auth via connection_data). Drop client flags so a caller can't mark a
        # pending OAuth connection valid.
        connection_create.flags = {
            "is_active": True,
            "is_valid": bool(data.get("no_auth")),
        }

        # Persist locally
        return await self.connections_dao.create_connection(
            project_id=None if owner is not None else project_id,
            user_id=user_id,
            #
            connection_create=connection_create,
            owner=owner,
        )

    async def delete_connection(
        self,
        *,
        project_id: Optional[UUID],
        connection_id: UUID,
        owner: Optional[SecretOwner] = None,
    ) -> bool:
        """Revoke provider-side connection and delete locally. Raises ConnectionNotFoundError if missing."""
        conn = await self.connections_dao.get_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
        )

        if not conn:
            raise ConnectionNotFoundError(
                connection_id=str(connection_id),
            )

        # Revoke provider-side
        if conn.provider_connection_id:
            adapter = self.adapter_registry.get(conn.provider_key.value)
            try:
                organization_id = await organization_of(
                    project_id=project_id,
                    owner_organization_id=owner.organization_id if owner else None,
                )
                await adapter.revoke_connection(
                    provider_connection_id=conn.provider_connection_id,
                    scope=ProviderScope.for_connection(
                        organization_id=organization_id, data=conn.data
                    ),
                )
            except Exception:
                log.warning(
                    "Failed to revoke provider connection %s, proceeding with local delete",
                    conn.provider_connection_id,
                )

        # Delete locally
        return await self.connections_dao.delete_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
        )

    async def revoke_connection(
        self,
        *,
        project_id: Optional[UUID],
        connection_id: UUID,
        owner: Optional[SecretOwner] = None,
    ) -> Connection:
        """Mark a connection invalid locally without touching the provider.

        Local-only by design (C7/B3): flipping ``is_valid=False`` on the shared
        gateway_connections row is the cross-domain effect — tools and triggers
        read the same row, so everyone sees the revocation without a provider
        call or cascade.
        """
        conn = await self.connections_dao.get_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
        )

        if not conn:
            raise ConnectionNotFoundError(
                connection_id=str(connection_id),
            )

        updated = await self.connections_dao.update_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
            is_valid=False,
        )

        return updated or conn

    async def refresh_connection(
        self,
        *,
        project_id: UUID,
        connection_id: UUID,
        #
        force: bool = False,
        owner: Optional[SecretOwner] = None,
    ) -> Connection:
        """`project_id` is the request's project. It names the OAuth state's project for
        both owners; with a user `owner` the row read is the person's own."""
        conn = await self.connections_dao.get_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
        )

        if not conn:
            raise ConnectionNotFoundError(
                connection_id=str(connection_id),
            )

        # A no-auth connection has no provider-side authorization to re-link, so refresh
        # is a no-op. Return it unchanged rather than reporting it missing.
        if not conn.has_auth:
            return conn

        if not conn.provider_connection_id:
            raise ConnectionNotFoundError(
                connection_id=str(connection_id),
            )

        if not conn.is_active:
            raise ConnectionInactiveError(
                connection_id=str(connection_id),
                detail="Cannot refresh an inactive connection. Create a new connection to re-establish authorization.",
            )

        # Callback URL is server-owned with a signed state token.
        state = make_oauth_state(
            project_id=project_id,
            # A project refresh has no user; a person's refresh names the person, whom
            # the callback activates the row for.
            user_id=owner.id if owner else project_id,
            secret_key=env.agenta.crypt_key,
            slug=conn.slug,
            integration_key=conn.integration_key,
            user_organization_id=owner.organization_id if owner else None,
        )
        callback_url = f"{env.agenta.api_url}{_CALLBACK_PATH}?state={state}"

        adapter = self.adapter_registry.get(conn.provider_key.value)

        # Delegate provider-specific refresh logic to the adapter.
        # For OAuth providers (e.g. Composio), the adapter re-initiates the link.
        provider_connection_id = conn.provider_connection_id
        stored_auth_scheme = (
            conn.data.get("auth_scheme") if isinstance(conn.data, dict) else None
        )
        organization_id = await organization_of(
            project_id=project_id,
            owner_organization_id=owner.organization_id if owner else None,
        )
        result = await adapter.refresh_connection(
            provider_connection_id=conn.provider_connection_id,
            force=force,
            callback_url=callback_url,
            integration_key=conn.integration_key,
            user_id=entity_for(owner=owner, project_id=project_id),
            auth_scheme=stored_auth_scheme
            if isinstance(stored_auth_scheme, str)
            else None,
            scope=ProviderScope.for_connection(
                organization_id=organization_id, data=conn.data
            ),
        )
        provider_connection_id = result.id or provider_connection_id
        auth_config_id = result.auth_config_id
        is_valid = result.is_valid if result.is_valid is not None else conn.is_valid

        redirect_url = result.redirect_url
        # Always overwrite redirect_url so FE doesn't reuse stale links from prior flows.
        data_update = {"redirect_url": redirect_url}
        if auth_config_id:
            data_update["auth_config_id"] = auth_config_id
        if result.provider_project_id:
            data_update[PROVIDER_PROJECT_ID_KEY] = result.provider_project_id

        updated = await self.connections_dao.update_connection(
            project_id=project_id,
            connection_id=connection_id,
            owner=owner,
            is_valid=is_valid,
            provider_connection_id=provider_connection_id,
            data_update=data_update,
            # A new account in the organization's project: the automations are set up
            # again on it when the sign-in completes.
            needs_reconnect=bool(
                result.provider_project_id
                and provider_connection_id != conn.provider_connection_id
            ),
        )

        return updated or conn

    # -----------------------------------------------------------------------
    # A person's own connections
    # -----------------------------------------------------------------------

    async def query_personal_connections(
        self,
        *,
        organization_id: UUID,
        user_id: UUID,
        provider_key: Optional[str] = None,
        integration_key: Optional[str] = None,
    ) -> List[Connection]:
        # A person sees every connection of theirs, inactive ones too, to remove them.
        return await self.connections_dao.query_connections(
            project_id=None,
            owner=SecretOwner.for_user(
                organization_id=organization_id, user_id=user_id
            ),
            provider_key=provider_key,
            integration_key=integration_key,
            is_active=None,
        )

    async def activate_personal_connection(
        self, *, organization_id: UUID, user_id: UUID, provider_connection_id: str
    ) -> Optional[Connection]:
        activation = await self.connections_dao.activate_connection_by_provider_id(
            project_id=None,
            owner=SecretOwner.for_user(
                organization_id=organization_id, user_id=user_id
            ),
            provider_connection_id=provider_connection_id,
            require_provider_project=self.project_per_organization,
        )
        return activation.connection if activation else None

    async def make_default(
        self, *, organization_id: UUID, user_id: UUID, connection_id: UUID
    ) -> Optional[Connection]:
        """Make one of the person's connections their default for its integration. None
        when the connection is not the person's."""
        return await self.connections_dao.make_default(
            owner=SecretOwner.for_user(
                organization_id=organization_id, user_id=user_id
            ),
            connection_id=connection_id,
        )

    async def delete_personal_connections(
        self, *, organization_id: UUID, user_id: UUID
    ) -> int:
        """Delete every connection of the person in the organization (they left it).
        The provider revoke is best effort and never blocks the local delete."""
        owner = SecretOwner.for_user(organization_id=organization_id, user_id=user_id)
        connections = await self.connections_dao.query_connections(
            project_id=None, owner=owner, is_active=None
        )
        for connection in connections:
            if not connection.provider_connection_id:
                continue
            try:
                await self.adapter_registry.get(
                    connection.provider_key.value
                ).revoke_connection(
                    provider_connection_id=connection.provider_connection_id,
                    scope=ProviderScope.for_connection(
                        organization_id=organization_id, data=connection.data
                    ),
                )
            except Exception:  # noqa: BLE001 - best effort, the local delete still runs
                log.warning("Failed to revoke a personal provider connection")
        # Always deleted, even when the read above found nothing or failed.
        return await self.connections_dao.delete_personal_connections(owner=owner)
