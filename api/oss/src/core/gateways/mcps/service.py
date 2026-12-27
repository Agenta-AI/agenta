"""Manage MCP endpoints and transparently proxy MCP requests."""

import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from time import monotonic
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Union
from urllib.parse import urlparse
from uuid import UUID, uuid4

from agenta.sdk.agents.accounts import AccountSource, user_item_key

from oss.src.core.secrets.headers import restore_data_header_values
from oss.src.core.access.context import get_request_access
from oss.src.core.access.permissions.types import Permission
from oss.src.core.account_choices.claims import run_account
from oss.src.core.account_choices.items import run_person_id
from oss.src.core.gateway.connections.dtos import Connection
from oss.src.core.gateway.connections.service import ConnectionsService
from oss.src.core.gateways.mcps.dtos import (
    MCPAuthScheme,
    configured_oauth_client,
)
from oss.src.core.gateways.dtos import (
    GatewayConnectAffordance,
    GatewayConnectionRequirement,
    GatewayConnectionState,
    GatewayEndpointNamespace,
)
from oss.src.core.gateways.mcps.dtos import (
    AGENTA_PROVIDER,
    COMPOSIO_PROVIDER,
    MANAGED_PROVIDER,
    MOCK_PROVIDER,
    MCPBrokeredAuth,
    MCPCallContext,
    MCPDirectAuth,
    MCPEndpoint,
    MCPEndpointCheck,
    MCPEndpointCreate,
    MCPEndpointData,
    MCPEndpointRoute,
    MCPEndpointEdit,
    MCPOAuthData,
    MCPEndpointQuery,
    MCPRelayAuth,
    MCPResolvedRoute,
    MCPToolFilter,
    api_key_value,
)
from oss.src.core.gateways.mcps.interfaces import (
    MCPEndpointsDAOInterface,
    MCPRelayResult,
)
from oss.src.core.gateways.mcps.oauth.interfaces import MCPOAuthRefresherInterface
from oss.src.core.gateways.mcps.oauth.sign_ins import is_sign_in_of, sign_in_slug
from oss.src.core.gateways.mcps.oauth.storage import (
    grant_refresh_due,
    grant_slug,
    token_slug,
)
from oss.src.core.gateways.mcps.oauth.types import (
    MCPOAuthRefreshFailedError,
    MCPOAuthRefreshUnavailableError,
)
from oss.src.core.gateways.mcps.registry import MCPUpstreamRegistry
from oss.src.core.gateways.mcps.providers.managed.adapter import ManagedMCPAdapter
from oss.src.core.gateways.run_claims import gateway_run_id, gateway_run_labels
from oss.src.core.managed_tools.dtos import ManagedActionContext
from oss.src.core.gateways.types import GatewayEndpointInactiveError
from oss.src.core.gateways.mcps.types import (
    MCPAuthRequiredError,
    MCPConnectionBusyError,
    MCPConnectionChangedError,
    MCPConnectionNameTakenError,
    MCPEndpointNotFoundError,
    MCPScopeInsufficientError,
    MCPSignInMissingError,
    MCPToolNotAllowedError,
    MCPUpstreamError,
)
from oss.src.core.gateways.policy.dtos import (
    BoundSecretRef,
    ProviderKeyRef,
    ResolvedSecret,
    SecretOwner,
    SecretOwnerKind,
    GatewayOutcome,
    GatewayPlane,
    GatewayTarget,
)
from oss.src.core.gateways.policy.interfaces import SecretsResolverInterface
from oss.src.core.gateways.secret_destinations import (
    SecretDestination,
    bound_destination,
    check_secret_destinations,
    kept_destinations,
)
from oss.src.core.gateways.policy.service import GatewayPolicyService
from oss.src.core.gateways.policy.types import (
    PolicyDeniedError,
    SecretInvalidError,
    SecretNotFoundError,
)
from oss.src.core.shared.dtos import Windowing
from oss.src.utils.context import AuthScope
from oss.src.utils.env import env
from oss.src.utils.helpers import get_slug_from_name_and_id

# Built-in endpoints select adapters by provider segment.
if TYPE_CHECKING:
    from fastapi import Request


_BUILTIN_ADAPTER_KEYS: Dict[str, str] = {
    AGENTA_PROVIDER: "agenta",
    MOCK_PROVIDER: "mock",
}


def _adapter_key(
    *, namespace: GatewayEndpointNamespace, provider: Optional[str]
) -> str:
    if namespace == GatewayEndpointNamespace.BUILTIN:
        if provider == COMPOSIO_PROVIDER:
            return "composio"
        key = _BUILTIN_ADAPTER_KEYS.get(provider or "")
        if key is None:
            raise MCPEndpointNotFoundError(namespace=namespace, name=provider or "")
        return key
    if namespace == GatewayEndpointNamespace.CUSTOM:
        return "http"
    if namespace == GatewayEndpointNamespace.STANDARD:
        if provider == MOCK_PROVIDER:
            return "mock"
        if provider == COMPOSIO_PROVIDER:
            return "composio_standard"
    raise MCPEndpointNotFoundError(namespace=namespace, name=provider or "")


@dataclass
class _ResolvedTarget:
    """Service-internal only (§8: "never crosses a layer... not a DTO in §4").
    `endpoint` is always populated (generated or a row) so allowlist/auth/route
    logic reads it uniformly; `connection` is set only for `builtin`, carrying the
    raw row `MCPBrokeredAuth` wraps."""

    namespace: GatewayEndpointNamespace
    name: str
    endpoint: MCPEndpoint
    provider: Optional[str] = None
    integration: Optional[str] = None
    connection: Optional[Connection] = None


_INSUFFICIENT_SCOPE_RE = re.compile(
    r"""\berror\s*=\s*"insufficient_scope"|\berror\s*=\s*insufficient_scope\b"""
)
_SCOPE_PARAM_RE = re.compile(r'\bscope\s*=\s*"([^"]*)"')
_ERROR_DESCRIPTION_PARAM_RE = re.compile(r'\berror_description\s*=\s*"([^"]*)"')


def _www_authenticate(headers: Dict[str, str]) -> Optional[str]:
    return next(
        (v for k, v in headers.items() if k.lower() == "www-authenticate"), None
    )


def _parse_scope_challenge(headers: Dict[str, str]) -> Optional[List[str]]:
    """Extract scopes from an RFC 6750 insufficient-scope challenge."""
    header = _www_authenticate(headers)
    if not header or not _INSUFFICIENT_SCOPE_RE.search(header):
        return None
    match = _SCOPE_PARAM_RE.search(header)
    return match.group(1).split() if match else []


def _challenge_description(headers: Dict[str, str]) -> Optional[str]:
    """The `error_description` of an RFC 6750 challenge: the server's own words."""
    match = _ERROR_DESCRIPTION_PARAM_RE.search(_www_authenticate(headers) or "")
    return match.group(1) if match else None


def _elapsed_ms(started: float) -> int:
    """Milliseconds since `started`, on the monotonic clock.

    Monotonic rather than wall clock: a duration read off the system clock can come out
    negative, or minutes long, when the clock is stepped mid-call.
    """
    return max(0, round((monotonic() - started) * 1000))


def _presented_access_token(auth: MCPRelayAuth) -> Optional[str]:
    """The OAuth access token a relay actually sent, if it sent one."""
    secret = getattr(auth, "secret", None)
    data = getattr(secret, "secret", None)
    grant = getattr(getattr(data, "data", None), "grant", None)
    return getattr(grant, "access_token", None)


def _target_path(
    *,
    namespace: GatewayEndpointNamespace,
    provider: Optional[str],
    integration: Optional[str],
    name: str,
) -> str:
    return "/".join(s for s in (namespace.value, provider, integration, name) if s)


# Last resort when a connection is created with neither a name nor a parseable URL host.
# Never reached from the API, whose create route requires a valid URL before the service
# sees it, but a slug is NOT NULL and nothing is served by failing over a label.
_FALLBACK_SLUG_BASE = "mcp-connection"


def _secret_destinations(
    endpoint: Union[MCPEndpoint, MCPEndpointCreate, MCPEndpointEdit],
) -> List[SecretDestination]:
    """The stored secrets a row sends, each with the address it goes to: the API key or
    grant, and the OAuth app's client secret (sent to the token endpoint the address
    leads to)."""
    url = endpoint.data.route.base_url
    oauth_config = endpoint.data.oauth_config
    return [
        (endpoint.secret_id, url),
        (oauth_config.client_secret_id if oauth_config else None, url),
    ]


def _with_bindings(endpoint, bindings):
    """The endpoint with the bindings the check returned, replacing any the caller sent."""
    return endpoint.model_copy(
        update={
            "data": endpoint.data.model_copy(
                update={"secret_bindings": bindings or None}
            )
        }
    )


def _api_key_ref(endpoint: MCPEndpoint) -> BoundSecretRef:
    """The API key of a saved connection, sent to its address while its approver may."""
    return BoundSecretRef(
        secret_id=endpoint.secret_id,
        destination=bound_destination(
            secret_id=endpoint.secret_id,
            url=endpoint.data.route.base_url,
            bindings=endpoint.data.secret_bindings,
        ),
    )


def derive_endpoint_slug(endpoint: MCPEndpointCreate) -> str:
    """The stable identity for a new connection, derived once at creation.

    Callers do not choose it. A connection's slug is its identity: agent configuration
    references it, the data-plane route is built from it, and its grant is addressed by
    the id beside it, so it has to survive every later edit to the display name. Asking a
    person to invent one at setup put identity in the same field as a label and invited
    them to change it later.

    The display name seeds it, falling back to the server's hostname, which is what the
    connection flow shows when a server offers no usable name. The seed is readability
    and nothing else: uniqueness comes from a `uuid4` suffix, matching how secrets,
    testsets and evaluators derive theirs.

    Not from the name, for two reasons. A name is free again the moment its connection is
    deleted, and a slug must never be reused for a different connection, because agent
    configurations and grant rows are addressed by the identity it stands for. And a slug
    computed from the name would track the name, which is the coupling this exists to
    remove.
    """
    seed = (endpoint.name or "").strip()
    if not seed:
        seed = urlparse(endpoint.data.route.base_url or "").hostname or ""
    return get_slug_from_name_and_id(seed or _FALLBACK_SLUG_BASE, uuid4())


# The runner's own normalization (`piMcpToolName` in
# services/runner/src/extensions/pi-mcp.ts), because the string this produces is what a
# harness puts in front of the model. Two display names that normalize to one prefix are
# one name as far as a tool call is concerned, so that is the comparison a uniqueness
# check has to make.
#
# One deliberate difference: this strips surrounding whitespace first and the runner does
# not, so "  Acme  " is compared here as "Acme" and rendered by the runner as "__Acme__".
# The effect is to refuse a pair the harness would in fact keep apart, never to admit a
# pair it would collide, so the mismatch can only over-refuse. Converging the two would
# change which names a project may hold and belongs with the decision about keying policy
# on the connection slug rather than the display name.
_TOOL_PREFIX_UNSAFE = re.compile(r"[^A-Za-z0-9_]")


def tool_prefix(display_name: Optional[str]) -> str:
    """The token a harness renders as `mcp__<this>__<tool>` for a connection."""
    return _TOOL_PREFIX_UNSAFE.sub("_", (display_name or "").strip())


class MCPGatewayService:
    def __init__(
        self,
        *,
        mcp_endpoints_dao: MCPEndpointsDAOInterface,
        policy: GatewayPolicyService,
        resolver: SecretsResolverInterface,
        upstream_registry: MCPUpstreamRegistry,
        connections_service: ConnectionsService,
        agenta_tools_router: Optional[Any] = None,
        oauth_refresher: Optional[MCPOAuthRefresherInterface] = None,
        managed_tools: Optional[ManagedMCPAdapter] = None,
    ) -> None:
        self.mcp_endpoints_dao = mcp_endpoints_dao
        self.policy = policy
        self.resolver = resolver
        self.upstream_registry = upstream_registry
        self.connections_service = connections_service
        self.agenta_tools_router = agenta_tools_router
        # Absent only in tests that never resolve an OAuth endpoint; a deployment wires
        # the connect service, which is what knows how to spend a refresh token.
        self.oauth_refresher = oauth_refresher
        # Wired only in EE with the wallet on: managed actions spend Agenta's accounts.
        self.managed_tools = managed_tools

    # Management

    async def create_endpoint(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        scope: AuthScope,
        can_view_secrets: bool,
        #
        endpoint: MCPEndpointCreate,
    ) -> Optional[MCPEndpoint]:
        # A new row has no stored value a mask could stand for, so a mask is refused.
        endpoint = restore_data_header_values(endpoint, stored=None)
        bindings = await check_secret_destinations(
            resolver=self.resolver,
            scope=scope,
            can_view_secrets=can_view_secrets,
            wanted=_secret_destinations(endpoint),
        )
        endpoint = _with_bindings(endpoint, bindings)
        if not endpoint.slug:
            endpoint = endpoint.model_copy(
                update={"slug": derive_endpoint_slug(endpoint)}
            )
        await self._check_name_is_free(project_id=project_id, name=endpoint.name)
        return await self.mcp_endpoints_dao.create_endpoint(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint=endpoint,
        )

    async def _check_name_is_free(
        self,
        *,
        project_id: UUID,
        name: Optional[str],
        excluding: Optional[UUID] = None,
    ) -> None:
        """Refuse a display name another connection in this project already answers to.

        Not cosmetic. A harness renders a connection's tools as `mcp__<name>__<tool>` and
        the model chooses a tool by that string, so two connections sharing a name give
        the model no way to say which account it means. The runner refuses the whole
        registration on the collision, which takes down both connections rather than the
        second one.

        Compared on the rendered prefix rather than the raw string, because the
        rendering maps everything outside `[A-Za-z0-9_]` to an underscore and an exact
        comparison would let "Acme Notion" and "Acme-Notion" through.

        An unnamed connection is not checked: it renders no prefix worth colliding, and
        nothing has ever required a name here.
        """
        prefix = tool_prefix(name)
        if not prefix:
            return
        # A project-wide read, and the only way to ask this question today: the compared
        # value is the rendered prefix, which is derived rather than stored, so no filter
        # can be pushed into the query. It is also a check-then-act with no constraint
        # behind it, so two concurrent creates with one name both succeed. Both close
        # together by storing the prefix as a column with a partial unique index on
        # `(project_id, tool_prefix)`, which is a migration rather than a change here
        # (D12). Until then the scan is skipped wherever the answer cannot have changed.
        existing = await self.mcp_endpoints_dao.query_endpoints(project_id=project_id)
        for other in existing:
            if excluding is not None and other.id == excluding:
                continue
            if tool_prefix(other.name) == prefix:
                raise MCPConnectionNameTakenError(
                    name=name or "", conflicting_slug=other.slug or str(other.id)
                )

    async def fetch_endpoint(
        self,
        *,
        project_id: UUID,
        #
        endpoint_id: UUID,
    ) -> Optional[MCPEndpoint]:
        return await self.mcp_endpoints_dao.fetch_endpoint(
            project_id=project_id,
            #
            endpoint_id=endpoint_id,
        )

    async def bind_endpoint_secret(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        endpoint_id: UUID,
        secret_id: Optional[UUID],
    ) -> Optional[MCPEndpoint]:
        """Bind a connection to its stored authorization, or clear it. See the DAO."""
        return await self.mcp_endpoints_dao.bind_endpoint_secret(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint_id=endpoint_id,
            secret_id=secret_id,
        )

    async def cache_endpoint_discovery(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        endpoint_id: UUID,
        oauth: MCPOAuthData,
    ) -> Optional[MCPEndpoint]:
        """Record what discovery learned. See the DAO."""
        return await self.mcp_endpoints_dao.cache_endpoint_discovery(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint_id=endpoint_id,
            oauth=oauth,
        )

    async def record_endpoint_check(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        #
        endpoint_id: UUID,
        ok: bool,
        reason: Optional[str] = None,
    ) -> Optional[MCPEndpoint]:
        """Record an explicit check of a connection, stamped now. See the DAO."""
        return await self.mcp_endpoints_dao.record_endpoint_check(
            project_id=project_id,
            user_id=user_id,
            #
            endpoint_id=endpoint_id,
            check=MCPEndpointCheck(
                ok=ok,
                reason=None if ok else reason,
                checked_at=datetime.now(timezone.utc),
            ),
        )

    async def edit_endpoint(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        user_id: UUID,
        scope: AuthScope,
        can_view_secrets: bool,
        #
        endpoint: MCPEndpointEdit,
    ) -> Optional[MCPEndpoint]:
        # The connection's OAuth lock, which a completing consent, a refresh and a
        # sign-in also take, so none of them can interleave with the retired sign-ins,
        # the cancelled consents and the edit. They are separate writes; the order is
        # what keeps an old sign-in from meeting a new address (`_retire_for_edit`).
        async with self.mcp_endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint.id
        ):
            current = await self.mcp_endpoints_dao.fetch_endpoint(
                project_id=project_id, endpoint_id=endpoint.id
            )
            # Reads mask `route.headers`; a form sends the masks back to keep the values.
            endpoint = restore_data_header_values(endpoint, stored=current)
            # Only when the rendered prefix actually moves, and excluding itself, so
            # re-saving a connection is never a collision with the name it already has
            # (D12).
            if current is None or tool_prefix(current.name) != tool_prefix(
                endpoint.name
            ):
                await self._check_name_is_free(
                    project_id=project_id, name=endpoint.name, excluding=endpoint.id
                )
            if current is not None and self.oauth_refresher is not None:
                endpoint = await self._retire_for_edit(
                    organization_id=organization_id,
                    project_id=project_id,
                    current=current,
                    endpoint=endpoint,
                )
            # After the retirement, which drops an OAuth grant that a move leaves behind.
            # Without the stored row, every pair counts as new.
            bindings = await check_secret_destinations(
                resolver=self.resolver,
                scope=scope,
                can_view_secrets=can_view_secrets,
                wanted=_secret_destinations(endpoint),
                kept=(
                    kept_destinations(
                        _secret_destinations(current), current.data.secret_bindings
                    )
                    if current is not None
                    else ()
                ),
            )
            endpoint = _with_bindings(endpoint, bindings)
            # Clears the binding itself when the connection leaves OAuth at its address.
            return await self.mcp_endpoints_dao.edit_endpoint(
                project_id=project_id,
                user_id=user_id,
                #
                endpoint=endpoint,
            )

    async def _retire_for_edit(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        current: MCPEndpoint,
        endpoint: MCPEndpointEdit,
    ) -> MCPEndpointEdit:
        """Retire what an edit leaves behind, BEFORE the edit is written, and return the
        edit to write.

        A consent begun for another mode, address or client must not finish on the
        edited server; a grant whose client changed stays, because it renews only as the
        client it was issued to. On a change of mode or address, every sign-in of the old
        mode goes too, the project's grant and each person's grant or token, because it
        was issued for the old address or mode.

        Before, not after: a relay reads the server and then the sign-in without this
        lock, so a new address written first could receive an old credential in between,
        and a failure between the two writes would leave it so. If the edit then fails,
        the sign-ins are gone and people sign in again, which is the safe side.

        An edit that still names the project's grant it retires stops naming it: the
        grant is gone, and the write would refuse a credential the project no longer
        holds. Any other credential it names is checked by the write as before.
        """
        moved = (
            current.auth_mode != endpoint.auth_mode
            or current.data.route.base_url != endpoint.data.route.base_url
        )
        if moved or configured_oauth_client(current) != configured_oauth_client(
            endpoint
        ):
            await self.oauth_refresher.cancel_attempts(
                project_id=project_id, endpoint_id=current.id
            )
        stale_slug = sign_in_slug(current)
        if not moved or stale_slug is None:
            return endpoint
        await self.oauth_refresher.delete_sign_ins(
            organization_id=organization_id,
            project_id=project_id,
            slugs=[stale_slug],
        )
        if (
            current.auth_mode == MCPAuthScheme.OAUTH
            and endpoint.secret_id is not None
            and endpoint.secret_id == current.secret_id
        ):
            return endpoint.model_copy(update={"secret_id": None})
        return endpoint

    async def delete_endpoint(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        #
        endpoint_id: UUID,
        pending_auth_mode: Optional[MCPAuthScheme] = None,
    ) -> bool:
        """Delete a connection, and its consents and every sign-in to it with it: the
        project's grant and each person's grant or token.

        A grant left behind would sit in the vault with nothing naming it, still holding
        a live token. Under the connection's OAuth lock, so no consent binds a grant to
        the row as it goes.

        With `pending_auth_mode`, only a connection still in that mode with no credential
        bound, no sign-in in flight and no person's own finished sign-in is deleted: the
        pending row a connect sheet made and is abandoning, after it cancelled its own
        sign-in. A row that another tab moved on since, or is signing in on, raises
        `MCPConnectionChangedError` and stays. So does a row a person signed in to with
        their own account ("Only me"): it binds no credential, and the sheet may leave
        before it hears that the sign-in finished.
        """
        async with self.mcp_endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint_id
        ):
            current = await self.mcp_endpoints_dao.fetch_endpoint(
                project_id=project_id, endpoint_id=endpoint_id
            )
            if current is not None and pending_auth_mode is not None:
                if (
                    current.auth_mode != pending_auth_mode
                    or current.secret_id is not None
                    or (
                        self.oauth_refresher is not None
                        and (
                            await self.oauth_refresher.has_active_attempts(
                                project_id=project_id, endpoint_id=endpoint_id
                            )
                            or await self.oauth_refresher.has_personal_sign_ins(
                                organization_id=organization_id,
                                slugs=[
                                    grant_slug(endpoint_id),
                                    token_slug(endpoint_id),
                                ],
                            )
                        )
                    )
                ):
                    raise MCPConnectionChangedError()
            if current is not None and self.oauth_refresher is not None:
                await self.oauth_refresher.cancel_attempts(
                    project_id=project_id, endpoint_id=endpoint_id
                )
                await self.oauth_refresher.delete_sign_ins(
                    organization_id=organization_id,
                    project_id=project_id,
                    slugs=[grant_slug(endpoint_id), token_slug(endpoint_id)],
                )
            return await self.mcp_endpoints_dao.delete_endpoint(
                project_id=project_id,
                #
                endpoint_id=endpoint_id,
            )

    async def query_endpoints(
        self,
        *,
        project_id: UUID,
        #
        endpoint: Optional[MCPEndpointQuery] = None,
        #
        windowing: Optional[Windowing] = None,
    ) -> List[MCPEndpoint]:
        return await self.mcp_endpoints_dao.query_endpoints(
            project_id=project_id,
            #
            endpoint=endpoint,
            #
            windowing=windowing,
        )

    async def probe_secret_value(
        self,
        *,
        scope: AuthScope,
        secret_id: UUID,
        url: str,
        can_view_secrets: bool,
    ) -> Optional[str]:
        """The value of a project secret, for a probe that sends it as an API key to `url`.

        Resolved the way an API-key endpoint's secret is, so the probe reads the same value
        the relay will later put in the same place. Refused where an endpoint write would
        be: `url` must be an address a connection already sends this secret to, or one
        the caller may send it to.
        """
        saved = await self.mcp_endpoints_dao.query_endpoints(
            project_id=scope.project_id
        )
        await check_secret_destinations(
            resolver=self.resolver,
            scope=scope,
            can_view_secrets=can_view_secrets,
            wanted=[(secret_id, url)],
            kept=[
                kept
                for row in saved
                for kept in kept_destinations(
                    _secret_destinations(row), row.data.secret_bindings
                )
            ],
            verify_kept=True,
        )
        secret = await self.resolver.resolve(
            scope=scope,
            ref=BoundSecretRef(secret_id=secret_id),
        )
        return api_key_value(secret.secret.data)

    # Endpoint listing

    async def list_endpoints(self, *, scope: AuthScope) -> List[MCPEndpoint]:
        """Takes the scope rather than a bare project_id (R14). §8 derives
        GatewayConnectionState "per owner and per namespace", which a project_id alone
        cannot express; `_connection_state` is the seam that wiring lands on."""
        project_id = scope.project_id
        custom = await self.mcp_endpoints_dao.query_endpoints(project_id=project_id)

        # Include inactive connections so their endpoint can report its connection state.
        connections = await self.connections_service.query_connections(
            project_id=project_id,
            provider_key="composio",
            is_active=None,
        )
        builtin = [self._builtin_endpoint(connection) for connection in connections]

        provider_keys = await self.resolver.available_provider_keys(scope=scope)
        standard = []
        if self._mocks_enabled() and MOCK_PROVIDER in provider_keys:
            standard.append(self._standard_mock_endpoint())
        if COMPOSIO_PROVIDER in provider_keys:
            standard.append(self._standard_composio_endpoint())

        # Return built-in, standard, then custom endpoints.
        return [
            *self._agenta_endpoints(),
            *builtin,
            *self._mock_endpoints(),
            *self._managed_endpoints(),
            *standard,
            *custom,
        ]

    @staticmethod
    def _mocks_enabled() -> bool:
        return env.mock_gateways.enabled

    def _agenta_endpoints(self) -> List[MCPEndpoint]:
        """Return Agenta-provided built-in MCP endpoints."""
        return [
            MCPEndpoint(
                slug="run",
                name="Agenta Tools",
                auth_mode=MCPAuthScheme.NONE,
                namespace=GatewayEndpointNamespace.BUILTIN,
                provider_key=AGENTA_PROVIDER,
                data=MCPEndpointData(route=MCPEndpointRoute()),
            )
        ]

    def _mock_endpoints(self) -> List[MCPEndpoint]:
        if not self._mocks_enabled():
            return []
        return [
            MCPEndpoint(
                slug="mock",
                name="Mock Tools",
                auth_mode=MCPAuthScheme.NONE,
                namespace=GatewayEndpointNamespace.BUILTIN,
                provider_key=MOCK_PROVIDER,
                data=MCPEndpointData(route=MCPEndpointRoute()),
            )
        ]

    def _managed_endpoints(self) -> List[MCPEndpoint]:
        if self.managed_tools is None:
            return []
        return [
            MCPEndpoint(
                slug=MANAGED_PROVIDER,
                name="Managed Tools",
                auth_mode=MCPAuthScheme.NONE,
                namespace=GatewayEndpointNamespace.BUILTIN,
                provider_key=MANAGED_PROVIDER,
                data=MCPEndpointData(route=MCPEndpointRoute()),
            )
        ]

    def _standard_mock_endpoint(self) -> MCPEndpoint:
        return MCPEndpoint(
            slug=MOCK_PROVIDER,
            name="Mock MCP",
            auth_mode=MCPAuthScheme.API_KEY,
            namespace=GatewayEndpointNamespace.STANDARD,
            provider_key=MOCK_PROVIDER,
            data=MCPEndpointData(route=MCPEndpointRoute()),
        )

    def _standard_composio_endpoint(self) -> MCPEndpoint:
        return MCPEndpoint(
            slug=COMPOSIO_PROVIDER,
            name="Composio",
            auth_mode=MCPAuthScheme.API_KEY,
            namespace=GatewayEndpointNamespace.STANDARD,
            provider_key=COMPOSIO_PROVIDER,
            data=MCPEndpointData(route=MCPEndpointRoute()),
        )

    @staticmethod
    def _brokered_tools(connection: Connection) -> MCPToolFilter:
        """The tools a brokered connection grants, deny-by-default (OR58).

        A brokered endpoint spends a credential Agenta holds on the tenant's behalf, so
        the filter is built explicitly instead of taking `MCPToolFilter()`'s default,
        whose `allowlist=None` `GatewayEndpointFilter.allows` reads as allow-all. Any
        member with `USE_MCP_ENDPOINTS` could otherwise call every tool on the connection.

        The grant is the connection row's own `data.tools`, the place the connect flow
        records what was approved for it. A connection that names none grants none: the
        empty allowlist refuses every tool, and `_filter_tool_list` lists none, because on
        this namespace an unstated grant is not the same as an unlimited one.

        The default itself is left alone. `GatewayEndpointFilter.allows` is shared with
        the LLM plane, where `models` with no allowlist means a built-in endpoint serving
        Agenta's whole catalogue, and with every stored custom MCP endpoint, which is
        registered with no tool filter and would go dark. Those are the field's other
        readers: `MCPGatewayService._check_allowlist`, `_filter_tool_list`,
        `LLMGatewayService._check_allowlist` and `GatewayEndpointFilter.enumerate`, which
        backs `GET /v1/models`.
        """
        data = connection.data if isinstance(connection.data, dict) else {}
        granted = data.get("tools")
        return MCPToolFilter(
            allowlist=(
                [tool for tool in granted if isinstance(tool, str) and tool]
                if isinstance(granted, list)
                else []
            )
        )

    def _builtin_endpoint(self, connection: Connection) -> MCPEndpoint:
        """Build one generated MCP endpoint for a Composio connection."""
        return MCPEndpoint(
            slug=connection.slug,
            name=connection.name,
            namespace=GatewayEndpointNamespace.BUILTIN,
            connection_id=connection.id,
            provider_key=connection.provider_key.value,
            integration_key=connection.integration_key,
            auth_mode=(
                MCPAuthScheme.NONE if not connection.has_auth else MCPAuthScheme.OAUTH
            ),
            data=MCPEndpointData(
                route=MCPEndpointRoute(
                    base_url=_builtin_placeholder_url(
                        provider=connection.provider_key.value,
                        integration=connection.integration_key,
                        slug=connection.slug,
                    )
                ),
                tools=self._brokered_tools(connection),
            ),
        )

    # Connection state

    async def _connection_state(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        #
        endpoint: MCPEndpoint,
    ) -> GatewayConnectionState:
        """Derive an endpoint's connection state for an owner."""
        if endpoint.auth_mode == MCPAuthScheme.NONE:
            return GatewayConnectionState.READY

        if endpoint.namespace == GatewayEndpointNamespace.CUSTOM:
            if endpoint.secret_id is not None and endpoint.flags.is_valid:
                return GatewayConnectionState.READY
            return GatewayConnectionState.NEEDS_AUTH

        if endpoint.connection_id is not None:
            connection = await self.connections_service.get_connection(
                project_id=project_id,
                connection_id=endpoint.connection_id,
            )
            if connection is not None and connection.is_active and connection.is_valid:
                return GatewayConnectionState.READY
            return GatewayConnectionState.NEEDS_AUTH

        # API-key endpoints require user input when no usable secret is available.
        return GatewayConnectionState.NEEDS_AUTH

    # Data plane

    async def relay(
        self,
        *,
        scope: AuthScope,
        namespace: GatewayEndpointNamespace,
        name: str,
        provider: Optional[str] = None,
        integration: Optional[str] = None,
        #
        context: MCPCallContext,
        body: bytes,
        headers: Dict[str, str],
        request: Optional["Request"] = None,
        account_source: AccountSource = "agent",
    ) -> MCPRelayResult:
        """Relay an MCP request through policy and the selected upstream adapter.

        `account_source` is `user` for a "user" item of the agent: the call then uses the
        run person's own sign-in to the project's server, from the run's claim, and never
        the project's (see `_sign_in_ref`).
        """

        # `_ResolvedTarget` is a plain dataclass, not a pydantic model, so a caller
        # passing the namespace as a bare string (the FastAPI path-param case, or a
        # test) is not auto-coerced the way GatewayTarget's own field would be —
        # every downstream `.value` access (MCPEndpointNotFoundError, _adapter_key)
        # needs a real enum member.
        namespace = GatewayEndpointNamespace(namespace)

        started = monotonic()
        run_id = gateway_run_id(request)

        # 1. Resolve target.
        target = await self._resolve_target(
            project_id=scope.project_id,
            namespace=namespace,
            name=name,
            provider=provider,
            integration=integration,
        )

        self._check_active(target)

        # 2. Allowlist before secret — a refused tool must not cost a vault read.
        self._check_allowlist(target, context)

        policy_target = GatewayTarget(
            plane=GatewayPlane.MCP,
            namespace=namespace,
            name=name,
            provider=provider,
            integration=integration,
            endpoint_id=target.endpoint.id,
            method=context.method,
            tool=context.target,
        )

        # 3. Authorize. The denial is recorded before the exception leaves.
        decision = await self.policy.authorize(
            scope=scope,
            permission=Permission.USE_MCP_ENDPOINTS,
            target=policy_target,
        )

        async def record(outcome: GatewayOutcome) -> None:
            """Record one ending of this relay.

            Every `policy.record` below goes through here, so the two things a call site
            cannot know on its own — how long the call took, and which run it belongs
            to — are stamped in one place rather than five, and an ending added later
            cannot quietly omit them.
            """
            await self.policy.record(
                scope=scope,
                target=policy_target,
                decision=decision,
                outcome=outcome.model_copy(
                    update={"duration_ms": _elapsed_ms(started)}
                ),
                run_id=run_id,
            )

        if not decision.allowed:
            await record(GatewayOutcome(status_code=403))
            raise PolicyDeniedError(
                permission=Permission.USE_MCP_ENDPOINTS,
                target=_target_path(
                    namespace=namespace,
                    provider=provider,
                    integration=integration,
                    name=name,
                ),
            )

        # The builtin Agenta bridge never dials an upstream.  It exposes only
        # the callback tools carried in the invocation-scoped credential and
        # reuses the normal ToolsRouter permission/approval dispatch.
        if provider == AGENTA_PROVIDER:
            if self.agenta_tools_router is None or request is None:
                raise MCPEndpointNotFoundError(namespace=namespace, name=name)
            from oss.src.core.gateways.mcps.providers.agenta.adapter import (
                AgentaMCPAdapter,
            )

            result = await AgentaMCPAdapter(
                tools_router=self.agenta_tools_router
            ).relay(request=request, body=body)
            await record(
                self._outcome_for(result=result, auth=MCPDirectAuth(secret=None))
            )
            return result

        # Managed actions dial no gateway upstream either. The executor admits and bills
        # each `tools/call`; the context comes from the credential, never the body.
        if provider == MANAGED_PROVIDER and self.managed_tools is not None:
            labels = gateway_run_labels(request) or {}
            result = await self.managed_tools.relay(
                context=ManagedActionContext(
                    organization_id=scope.organization_id,
                    project_id=scope.project_id,
                    user_id=scope.user_id,
                    run_id=run_id,
                    session_id=labels.get("session_id"),
                    agent_id=labels.get("agent_id"),
                ),
                body=body,
            )
            await record(
                self._outcome_for(result=result, auth=MCPDirectAuth(secret=None))
            )
            return result

        # Resolve the endpoint credentials. A "user" item names the run person's own
        # sign-in; it costs no read before the one the agent path makes.
        # A server that takes no sign-in has no per-person account: a "user" item on it
        # uses the server directly, as an "agent" item does (owner decision).
        sign_in_ref = (
            self._sign_in_ref(target=target)
            if account_source == "user"
            and target.endpoint.auth_mode != MCPAuthScheme.NONE
            else None
        )
        auth = await self._resolve_auth(
            scope=scope, target=target, sign_in_ref=sign_in_ref
        )

        # 5. Dispatch. Usage is recorded even on failure.
        route = self._route_for(target=target, project_id=scope.project_id)
        adapter_key = _adapter_key(namespace=namespace, provider=provider)
        # A stored custom endpoint can deliberately target the development mock.
        # Keep it on the real socket adapter so its credential/profile assertion is
        # exercised, while all other custom URLs retain the normal SSRF-protected path.
        if (
            namespace == GatewayEndpointNamespace.CUSTOM
            and self._mocks_enabled()
            and route.url.rstrip("/") == env.mock_gateways.mcp_url.rstrip("/")
        ):
            adapter_key = "mock_http"

        async def dispatch(auth: MCPRelayAuth) -> MCPRelayResult:
            try:
                return await self.upstream_registry.get(adapter_key).relay(
                    route=route,
                    auth=auth,
                    context=context,
                    body=body,
                    headers=headers,
                )
            except MCPUpstreamError as exc:
                await record(GatewayOutcome(status_code=exc.status_code))
                raise

        result = await dispatch(auth)

        oauth_connection = (
            namespace == GatewayEndpointNamespace.CUSTOM
            and target.endpoint.auth_mode == MCPAuthScheme.OAUTH
        )

        # A refused token is refreshed and the call made again, once. The provider can
        # retire a token before the expiry it stated, and a grant with a refresh token
        # recovers from that without the person. Only on a real HTTP 401: a timeout or a
        # transport failure raised above and is never retried, a tool's own error is a
        # 200, and a 403 is a refusal of the request, not of the token.
        presented = _presented_access_token(auth)
        if (
            oauth_connection
            and result.status_code == 401
            and isinstance(auth, MCPDirectAuth)
            and auth.secret is not None
            and presented is not None
            and self.oauth_refresher is not None
        ):
            try:
                secret = await self._renewed(
                    scope=scope,
                    target=target,
                    endpoint=target.endpoint,
                    secret=auth.secret,
                    sign_in_ref=sign_in_ref,
                    failed_access_token=presented,
                )
            except (MCPAuthRequiredError, MCPUpstreamError):
                await record(GatewayOutcome(status_code=401))
                raise
            auth = MCPDirectAuth(secret=secret)
            result = await dispatch(auth)

        # Still refused with a fresh token, so only the person can repair the grant: mark
        # the connection and ask for a reconnect rather than relay the 401.
        if oauth_connection and result.status_code == 401:
            await record(GatewayOutcome(status_code=401))
            # A person's refused sign-in is that person's to repair; the project's
            # connection stays as it is.
            if sign_in_ref is None:
                await self._invalidate_endpoint(
                    scope=scope,
                    endpoint=target.endpoint,
                    presented_access_token=_presented_access_token(auth),
                )
            raise self._reconnect_required(
                endpoint=target.endpoint,
                for_person=sign_in_ref is not None,
                path=_target_path(
                    namespace=namespace,
                    provider=provider,
                    integration=integration,
                    name=name,
                ),
            )

        # Convert OAuth insufficient-scope challenges into a reconnect interaction, in the
        # server's own words when it gave any. Any other 403 is the server's refusal of
        # this request and is relayed as it came.
        if oauth_connection and result.status_code == 403:
            challenged_scopes = _parse_scope_challenge(result.headers)
            if challenged_scopes is not None:
                await record(GatewayOutcome(status_code=403))
                raise MCPScopeInsufficientError(
                    target=_target_path(
                        namespace=namespace,
                        provider=provider,
                        integration=integration,
                        name=name,
                    ),
                    scopes=challenged_scopes,
                    endpoint_id=target.endpoint.id,
                    detail=_challenge_description(result.headers),
                    for_person=sign_in_ref is not None,
                )

        # Record the relay and filter tool listings when configured.
        await record(self._outcome_for(result=result, auth=auth))

        if context.method == "tools/list":
            result = _filter_tool_list(result=result, tools=target.endpoint.data.tools)

        return result

    # Relay helpers

    async def _resolve_target(
        self,
        *,
        project_id: UUID,
        namespace: GatewayEndpointNamespace,
        name: str,
        provider: Optional[str],
        integration: Optional[str],
    ) -> _ResolvedTarget:
        if (
            namespace == GatewayEndpointNamespace.BUILTIN
            and provider == AGENTA_PROVIDER
        ):
            endpoint = next(
                (e for e in self._agenta_endpoints() if e.slug == name), None
            )
            if endpoint is None:
                raise MCPEndpointNotFoundError(namespace=namespace, name=name)
            return _ResolvedTarget(
                namespace=namespace, name=name, provider=provider, endpoint=endpoint
            )

        if (
            namespace == GatewayEndpointNamespace.BUILTIN
            and provider == MANAGED_PROVIDER
        ):
            endpoint = next(
                (e for e in self._managed_endpoints() if e.slug == name), None
            )
            if endpoint is None:
                raise MCPEndpointNotFoundError(namespace=namespace, name=name)
            return _ResolvedTarget(
                namespace=namespace, name=name, provider=provider, endpoint=endpoint
            )

        if namespace == GatewayEndpointNamespace.BUILTIN and provider == MOCK_PROVIDER:
            endpoint = next((e for e in self._mock_endpoints() if e.slug == name), None)
            if endpoint is None:
                raise MCPEndpointNotFoundError(namespace=namespace, name=name)
            return _ResolvedTarget(
                namespace=namespace, name=name, provider=provider, endpoint=endpoint
            )

        if (
            namespace == GatewayEndpointNamespace.STANDARD
            and name == MOCK_PROVIDER
            and self._mocks_enabled()
        ):
            return _ResolvedTarget(
                namespace=namespace, name=name, endpoint=self._standard_mock_endpoint()
            )

        if namespace == GatewayEndpointNamespace.STANDARD and name == COMPOSIO_PROVIDER:
            return _ResolvedTarget(
                namespace=namespace,
                name=name,
                endpoint=self._standard_composio_endpoint(),
            )

        if namespace == GatewayEndpointNamespace.BUILTIN:
            connections = await self.connections_service.query_connections(
                project_id=project_id,
                provider_key=provider,
                integration_key=integration,
                is_active=None,
            )
            connection = next((c for c in connections if c.slug == name), None)
            if connection is None:
                raise MCPEndpointNotFoundError(
                    namespace=namespace,
                    provider=provider,
                    integration=integration,
                    name=name,
                )
            return _ResolvedTarget(
                namespace=namespace,
                name=name,
                provider=provider,
                integration=integration,
                endpoint=self._builtin_endpoint(connection),
                connection=connection,
            )

        # CUSTOM
        endpoint = await self.mcp_endpoints_dao.fetch_endpoint_by_slug(
            project_id=project_id, slug=name
        )
        if endpoint is None:
            raise MCPEndpointNotFoundError(namespace=namespace, name=name)
        return _ResolvedTarget(namespace=namespace, name=name, endpoint=endpoint)

    @staticmethod
    def _check_active(target: _ResolvedTarget) -> None:
        if not target.endpoint.flags.is_active:
            raise GatewayEndpointInactiveError(
                target=_target_path(
                    namespace=target.namespace,
                    provider=target.provider,
                    integration=target.integration,
                    name=target.name,
                )
            )

    def _check_allowlist(
        self, target: _ResolvedTarget, context: MCPCallContext
    ) -> None:
        tool = context.target
        if tool is None:
            return

        if not target.endpoint.data.tools.allows(tool):
            raise MCPToolNotAllowedError(
                tool=tool,
                namespace=target.namespace,
                name=target.name,
                provider=target.provider,
                integration=target.integration,
            )

    def _sign_in_ref(self, *, target: _ResolvedTarget) -> BoundSecretRef:
        """The run person's own sign-in to a project server, as the run's claim names it.

        No read: the claim was resolved at run start, and the run person comes from the
        credential's authority. A run with no person or no entry for the item has no
        sign-in, and the call is refused rather than answered with the project's.
        """
        path = _target_path(
            namespace=target.namespace,
            provider=target.provider,
            integration=target.integration,
            name=target.name,
        )
        if target.namespace != GatewayEndpointNamespace.CUSTOM:
            raise MCPSignInMissingError(target=path, server_name=target.endpoint.name)
        access = get_request_access()
        person_id = run_person_id(access.envelope if access is not None else None)
        entry = run_account(
            access, user_item_key(kind="mcp_server", match_text=target.name)
        )
        if person_id is None or entry is None or entry.secret_id is None:
            raise MCPSignInMissingError(target=path, server_name=target.endpoint.name)
        return BoundSecretRef(
            secret_id=entry.secret_id,
            owner_kind=SecretOwnerKind.USER,
            user_id=person_id,
        )

    async def _resolve_sign_in_auth(
        self, *, scope: AuthScope, target: _ResolvedTarget, sign_in_ref: BoundSecretRef
    ) -> MCPRelayAuth:
        """Read the run person's sign-in, and renew it when it is a grant that is due."""
        endpoint = target.endpoint
        path = _target_path(
            namespace=target.namespace,
            provider=target.provider,
            integration=target.integration,
            name=target.name,
        )
        try:
            secret = await self.resolver.resolve(scope=scope, ref=sign_in_ref)
        except SecretNotFoundError as e:
            # Deleted since the run started (a sign-out, or the server changed mode).
            raise MCPSignInMissingError(
                target=path, server_name=target.endpoint.name
            ) from e
        # The claim names a row by id; it answers only for this server in its current
        # mode, so a token is never sent to an OAuth server or to another server.
        if not is_sign_in_of(endpoint, secret.secret):
            raise MCPSignInMissingError(target=path, server_name=target.endpoint.name)
        if endpoint.auth_mode == MCPAuthScheme.OAUTH:
            secret = await self._renewed(
                scope=scope,
                target=target,
                endpoint=endpoint,
                secret=secret,
                sign_in_ref=sign_in_ref,
            )
        return MCPDirectAuth(secret=secret)

    async def _resolve_auth(
        self,
        *,
        scope: AuthScope,
        target: _ResolvedTarget,
        sign_in_ref: Optional[BoundSecretRef] = None,
    ) -> MCPRelayAuth:
        if sign_in_ref is not None:
            return await self._resolve_sign_in_auth(
                scope=scope, target=target, sign_in_ref=sign_in_ref
            )
        if (
            target.namespace == GatewayEndpointNamespace.BUILTIN
            and target.provider == COMPOSIO_PROVIDER
        ):
            # the broker's secret never enters our vault
            # (§4.4) — never routed through the resolver.
            connection = target.connection
            if connection is None or not (connection.is_active and connection.is_valid):
                # §1: secret death refuses the call, it never hides the configuration.
                raise SecretInvalidError(
                    target=_target_path(
                        namespace=target.namespace,
                        provider=target.provider,
                        integration=target.integration,
                        name=target.name,
                    )
                )
            return MCPBrokeredAuth(connection=connection)

        endpoint = target.endpoint
        if target.namespace == GatewayEndpointNamespace.STANDARD:
            secret = await self.resolver.resolve(
                scope=scope,
                ref=ProviderKeyRef(provider_key=target.name),
            )
            return MCPDirectAuth(secret=secret)
        if endpoint.auth_mode == MCPAuthScheme.NONE:
            return MCPDirectAuth(secret=None)

        if endpoint.auth_mode == MCPAuthScheme.OAUTH:
            # An OAuth connection with no grant is one consent away from working, so the
            # refusal has to say so and carry the action that does it.
            #
            # This used to raise `SecretNotFoundError`, which the proxy renders as
            # `secret_missing` with no affordance at all: a true statement and a dead end.
            # Every OAuth connection is in this state before its first consent and again
            # after a disconnect, so the ordinary way to reach it was to press Disconnect
            # and then run the agent. `_renewed` below already raises the reconnect when a
            # renewal fails, and its own docstring calls that "the same reconnect
            # affordance a never-connected endpoint gets" — which is what a
            # never-connected endpoint did not get.
            #
            # A missing grant is not a dead credential, so the connection is left valid
            # rather than marked invalid. `_connection_state` reads a missing handle as
            # needing authorization on its own, which is the same reading the router uses
            # when a disconnect clears one.
            path = _target_path(
                namespace=target.namespace,
                provider=target.provider,
                integration=target.integration,
                name=target.name,
            )
            if endpoint.secret_id is None:
                raise self._reconnect_required(endpoint=endpoint, path=path)
            try:
                # one consent per server (out-of-scope.md). A grant the platform wrote
                # has no binding; a secret a person bound here is checked like an API key.
                secret = await self.resolver.resolve(
                    scope=scope, ref=_api_key_ref(endpoint)
                )
            except SecretNotFoundError as e:
                # The row names a grant the vault no longer holds. Reachable only if a
                # grant was removed without its connection being disconnected, but the
                # caller's position is identical to having never connected, so the answer
                # is too.
                raise self._reconnect_required(endpoint=endpoint, path=path) from e
            secret = await self._renewed(
                scope=scope, target=target, endpoint=endpoint, secret=secret
            )
            return MCPDirectAuth(secret=secret)

        if endpoint.auth_mode == MCPAuthScheme.API_KEY:
            if endpoint.secret_id is None:
                raise SecretNotFoundError(
                    missing=SecretOwnerKind.PROJECT,
                    target=_target_path(
                        namespace=target.namespace,
                        provider=target.provider,
                        integration=target.integration,
                        name=target.name,
                    ),
                )
            secret = await self.resolver.resolve(
                scope=scope, ref=_api_key_ref(endpoint)
            )
            return MCPDirectAuth(secret=secret)

        raise AssertionError(f"unsupported MCP auth mode: {endpoint.auth_mode!r}")

    async def _renewed(
        self,
        *,
        scope: AuthScope,
        target: _ResolvedTarget,
        endpoint: MCPEndpoint,
        secret: ResolvedSecret,
        sign_in_ref: Optional[BoundSecretRef] = None,
        failed_access_token: Optional[str] = None,
    ) -> ResolvedSecret:
        """Return a live grant for an OAuth endpoint, refreshing it if it is due, or if
        the upstream just refused `failed_access_token`.

        `sign_in_ref` names a person's own grant (a "user" item). The refresh then renews
        that person's row, and a dead grant asks that person to sign in again and leaves
        the project's connection alone.

        Without this the relay sends an expired access token, the upstream answers 401,
        and the endpoint goes on reporting READY because a secret still exists (OR55).
        A grant that cannot be renewed is a grant only its owner can replace, so the
        endpoint is marked invalid — which is what `_connection_state` reads — and the
        caller gets the same reconnect affordance a never-connected endpoint gets.
        """
        grant = getattr(secret.secret.data, "grant", None)
        if failed_access_token is None and not grant_refresh_due(grant):
            return secret

        server_url = endpoint.data.route.base_url or ""
        path = _target_path(
            namespace=target.namespace,
            provider=target.provider,
            integration=target.integration,
            name=target.name,
        )

        for_person = sign_in_ref is not None
        if self.oauth_refresher is None or not server_url:
            raise self._reconnect_required(
                endpoint=endpoint, path=path, for_person=for_person
            )

        owner = (
            SecretOwner.for_user(
                organization_id=scope.organization_id, user_id=sign_in_ref.user_id
            )
            if sign_in_ref is not None
            else None
        )
        try:
            await self.oauth_refresher.refresh_grant(
                project_id=scope.project_id,
                endpoint_id=endpoint.id,
                server_url=server_url,
                failed_access_token=failed_access_token,
                owner=owner,
            )
        except MCPOAuthRefreshUnavailableError as e:
            raise MCPUpstreamError(
                target=path,
                status_code=503,
                detail="The authorization server did not renew the sign-in. Try again.",
            ) from e
        except MCPConnectionBusyError as e:
            # Another change held the connection's lock past the wait. Nothing about the
            # grant is known, so the connection is left as it is.
            raise MCPUpstreamError(
                target=path, status_code=503, detail=f"{e.message} Try again."
            ) from e
        except MCPOAuthRefreshFailedError as e:
            if not for_person:
                await self._invalidate_endpoint(
                    scope=scope,
                    endpoint=endpoint,
                    presented_access_token=getattr(grant, "access_token", None),
                )
            raise self._reconnect_required(
                endpoint=endpoint,
                path=path,
                message=e.reconnect_message,
                for_person=for_person,
            ) from e

        # The refresh rewrote the row this reference already names, so the same lookup
        # returns the new tokens.
        return await self.resolver.resolve(
            scope=scope,
            ref=sign_in_ref or _api_key_ref(endpoint),
        )

    @staticmethod
    def _reconnect_required(
        *,
        endpoint: MCPEndpoint,
        path: str,
        message: Optional[str] = None,
        for_person: bool = False,
    ) -> MCPAuthRequiredError:
        # A person repairs their own sign-in; the project's connect needs an admin.
        query = "?owner_kind=user" if for_person else ""
        return MCPAuthRequiredError(
            message=message,
            requirement=GatewayConnectionRequirement(
                target=path,
                state=GatewayConnectionState.NEEDS_AUTH,
                connect=GatewayConnectAffordance(
                    endpoint=f"/gateways/mcps/endpoints/{endpoint.id}/connect{query}",
                    body={},
                ),
            ),
        )

    async def _credential_was_replaced(
        self,
        *,
        scope: AuthScope,
        endpoint: MCPEndpoint,
        presented: Optional[str],
    ) -> bool:
        """Whether the connection now holds a different credential from the one that failed.

        A reconnect rewrites the grant in place, under the slug the connection's identity
        derives, so the row keeps its id and only the tokens inside it change. Comparing
        the row's id therefore cannot tell a repaired connection from the one that failed
        (D33): what moves is the access token, so that is what is compared.

        Reads through the resolver rather than the vault directly, which is the same path
        the relay used to obtain the credential in the first place. A grant that has gone
        entirely is not this caller's to invalidate either.
        """
        if presented is None or endpoint.secret_id is None:
            return False
        try:
            current = await self.resolver.resolve(
                scope=scope,
                ref=BoundSecretRef(secret_id=endpoint.secret_id),
            )
        except (SecretNotFoundError, SecretInvalidError):
            return True
        grant = getattr(current.secret.data, "grant", None)
        return getattr(grant, "access_token", None) != presented

    async def _invalidate_endpoint(
        self,
        *,
        scope: AuthScope,
        endpoint: MCPEndpoint,
        presented_access_token: Optional[str] = None,
    ) -> None:
        """Record that the endpoint's stored authorization is dead.

        Only a stored row can be marked: generated endpoints (builtin, standard) carry no
        persisted flags, and none of them reach this path.

        `presented_access_token` is the credential the failing call actually sent. The
        connection is marked invalid only while it still holds that credential, so a
        reconnect that landed during the round trip is not condemned by the 401 the old
        token earned.
        """
        if endpoint.namespace != GatewayEndpointNamespace.CUSTOM:
            return
        if not endpoint.flags.is_valid:
            return
        if await self._credential_was_replaced(
            scope=scope, endpoint=endpoint, presented=presented_access_token
        ):
            return
        # One column. This used to be a full PUT built from `endpoint`, which is the
        # snapshot read before the relay dialled the upstream, so an administrator who
        # deactivated the connection or tightened its tool filter while the call was in
        # flight had that change reverted by the eventual 401 (D3).
        await self.mcp_endpoints_dao.invalidate_endpoint_secret(
            project_id=scope.project_id,
            user_id=scope.user_id,  # type: ignore[arg-type]
            #
            endpoint_id=endpoint.id,
            # The handle this call was made with. Compared, never written: if a
            # reconnect landed while the call was in flight, the credential that failed
            # is not the one the connection holds now (D21).
            secret_id=endpoint.secret_id,
        )

    def _route_for(
        self, *, target: _ResolvedTarget, project_id: UUID
    ) -> MCPResolvedRoute:
        if (
            target.namespace == GatewayEndpointNamespace.BUILTIN
            and target.provider == COMPOSIO_PROVIDER
        ):
            return MCPResolvedRoute(
                url=_builtin_placeholder_url(
                    provider=target.provider or "",
                    integration=target.integration or "",
                    slug=target.name,
                )
            )
        endpoint = target.endpoint
        return MCPResolvedRoute(
            url=endpoint.data.route.base_url or "",
            headers=endpoint.data.route.headers or {},
            settings=endpoint.data.settings,
            credential_binding=endpoint.data.route.credential_binding,
            project_id=(
                project_id
                if target.namespace == GatewayEndpointNamespace.STANDARD
                and target.name == COMPOSIO_PROVIDER
                else None
            ),
        )

    def _outcome_for(
        self, *, result: MCPRelayResult, auth: MCPRelayAuth
    ) -> GatewayOutcome:
        if isinstance(auth, MCPDirectAuth) and auth.secret is not None:
            return GatewayOutcome(
                status_code=result.status_code,
                owner=auth.secret.owner,
                origin=auth.secret.origin,
            )
        # No secret resolved (NONE-scheme), or a MCPBrokeredAuth connection —
        # neither came from our resolver/vault, so owner/origin stay unset (§2.7:
        # "None when no secret was resolved").
        return GatewayOutcome(status_code=result.status_code)


def _content_type(result: MCPRelayResult) -> str:
    for name, value in (result.headers or {}).items():
        if name.lower() == "content-type":
            return value.split(";")[0].strip().lower()
    return ""


def _filtered_tool_payload(
    payload: Any, tools: MCPToolFilter
) -> Optional[Dict[str, Any]]:
    """One JSON-RPC payload with its tool entries filtered, or None if it is not a
    tool list. Whole entries only; a surviving one is never renamed."""
    if not isinstance(payload, dict):
        return None
    listed = (payload.get("result") or {}).get("tools")
    if not isinstance(listed, list):
        return None

    filtered = dict(payload)
    filtered["result"] = {
        **payload["result"],
        "tools": [
            entry
            for entry in listed
            if isinstance(entry, dict) and tools.allows(str(entry.get("name")))
        ],
    }
    return filtered


def _filter_event_stream(body: bytes, tools: MCPToolFilter) -> Optional[bytes]:
    """The same filter over a body framed as an event stream.

    A Streamable HTTP server may answer `tools/list` as one or more SSE events rather
    than a JSON document, and the transport allows it to send a notification before the
    response. So the tool list is found by looking at each `data:` payload rather than by
    taking the last one, and only the frame that carries it is rewritten.

    Everything else is returned exactly as it arrived: event names, ids, blank lines,
    ordering and line endings. A `data:` line that is not a JSON document on its own —
    a payload split across several lines, which this does not join — is left untouched
    rather than guessed at.
    """
    rewritten = False
    lines = body.split(b"\n")

    for index, raw in enumerate(lines):
        line = raw[:-1] if raw.endswith(b"\r") else raw
        ending = b"\r" if raw.endswith(b"\r") else b""
        if not line.startswith(b"data:"):
            continue

        data = line[len(b"data:") :].strip()
        try:
            payload = json.loads(data)
        except (json.JSONDecodeError, UnicodeDecodeError):
            continue

        filtered = _filtered_tool_payload(payload, tools)
        if filtered is None:
            continue

        lines[index] = b"data: " + json.dumps(filtered).encode() + ending
        rewritten = True

    return b"\n".join(lines) if rewritten else None


def _filter_tool_list(
    *, result: MCPRelayResult, tools: MCPToolFilter
) -> MCPRelayResult:
    """Step 6's one body rewrite (§8): the filter drops whole tool entries, never
    renames a surviving one; an unconstrained filter passes the response through
    untouched. Scoped strictly to `tools/list`'s own JSON-RPC shape — never applied
    to resources/list or prompts/list, whose entries a tool filter says nothing
    about.

    Both framings, because a Streamable HTTP server chooses. Reading the body with a
    JSON decoder alone meant an event-framed list failed to parse and was returned whole
    (D62): a person restricted a connection to three tools and the model was offered
    everything the server had. Execution is refused separately, so what that cost was
    the catalogue, not unauthorised calls.
    """
    if tools.allowlist is None and tools.denylist is None:
        return result
    if not result.body:
        return result

    body: Optional[bytes] = None
    if _content_type(result) == "text/event-stream":
        body = _filter_event_stream(result.body, tools)
    else:
        try:
            payload = json.loads(result.body)
        except (json.JSONDecodeError, TypeError, UnicodeDecodeError):
            payload = None
        filtered = _filtered_tool_payload(payload, tools)
        body = json.dumps(filtered).encode() if filtered is not None else None

    if body is None:
        return result

    return MCPRelayResult(
        status_code=result.status_code,
        headers=result.headers,
        body=body,
    )


def _builtin_placeholder_url(*, provider: str, integration: str, slug: str) -> str:
    return f"composio://{provider}/{integration}/{slug}"
