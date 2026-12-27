"""Run the two-phase MCP OAuth connection flow, and renew the grants it stores."""

import asyncio
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from uuid import UUID

from mcp.shared.auth import OAuthClientInformationFull

from oss.src.core.gateways.dtos import GatewayEndpointNamespace
from oss.src.core.gateways.mcps.dtos import (
    MCPEndpoint,
    MCPAuthScheme,
    MCPOAuthConfig,
    api_key_value,
    is_oauth_connection_for,
)
from oss.src.core.gateways.mcps.interfaces import MCPEndpointsDAOInterface
from oss.src.core.gateways.mcps.oauth.client import (
    MCPOAuthClient,
    MCPOAuthTokenResponse,
    account_name_from_id_token,
    same_issuer,
)
from oss.src.core.gateways.mcps.oauth.dtos import (
    MCPUserSignIn,
    MCPOAuthAttempt,
    MCPOAuthAttemptCreate,
    MCPOAuthAttemptOutcome,
    MCPOAuthAttemptStatus,
    MCPOAuthAuthorizationStart,
    MCPOAuthCompletion,
    MCPOAuthDiscovery,
)
from oss.src.core.gateways.mcps.oauth.interfaces import (
    MCPOAuthAttemptsDAOInterface,
    MCPOAuthRefresherInterface,
)
from oss.src.core.gateways.mcps.oauth.registration import (
    Resolver,
    callback_redirect_uri,
    identity_document_client_info,
    is_publicly_resolvable_async,
    registration_covers,
)
from oss.src.core.gateways.mcps.oauth.state import STATE_TTL_SECONDS, new_state
from oss.src.core.gateways.mcps.oauth.sign_ins import (
    sign_in_kind,
    sign_in_slug,
    user_sign_in,
)
from oss.src.core.gateways.mcps.oauth.storage import (
    SecretsTokenStorage,
    grant_refresh_due,
)
from oss.src.core.gateways.mcps.oauth.types import (
    MCPOAuthAttemptCancelledError,
    MCPOAuthBindFailedError,
    MCPOAuthCallerMismatchError,
    MCPOAuthClientNotRegisteredError,
    MCPOAuthIssuerChangedError,
    MCPOAuthNoRefreshTokenError,
    MCPOAuthRefreshFailedError,
    MCPOAuthRefreshUnavailableError,
    MCPOAuthRegistrationUnresolvablePinError,
    MCPOAuthStateExpiredError,
    MCPOAuthStateInvalidError,
    MCPOAuthTokenExchangeError,
    MCPOAuthRegistrationUnavailableError,
)
from oss.src.core.gateways.policy.types import SecretInvalidError
from oss.src.core.gateways.secret_destinations import (
    bound_destination,
    check_bound_destination,
)
from oss.src.core.gateways.types import GatewaysError
from oss.src.core.secrets.dtos import (
    CreateSecretDTO,
    CustomSecretDTO,
    CustomSecretSettingsDTO,
    OAuthGrantSettingsDTO,
    SecretDTO,
    SecretOwner,
    SecretResponseDTO,
)
from oss.src.core.secrets.enums import CustomSecretFormat, SecretKind, SecretOwnerKind
from oss.src.core.shared.dtos import Header
from oss.src.core.secrets.services import VaultService


def _expired(attempt: MCPOAuthAttempt) -> bool:
    return attempt.expires_at <= datetime.now(timezone.utc)


@dataclass
class _RefreshLock:
    """One connection's refresh lock, and how many coroutines are holding or awaiting it."""

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    holders: int = 0


class MCPOAuthConnectService(MCPOAuthRefresherInterface):
    def __init__(
        self,
        *,
        vault_service: VaultService,
        client: MCPOAuthClient,
        api_url: str,
        attempts_dao: MCPOAuthAttemptsDAOInterface,
        endpoints_dao: MCPEndpointsDAOInterface,
        resolve: Optional[Resolver] = None,
    ) -> None:
        self.vault_service = vault_service
        self.client = client
        self.api_url = api_url
        self.attempts_dao = attempts_dao
        # The connection a completed attempt binds its grant to. See `complete`.
        self.endpoints_dao = endpoints_dao
        # Tests may inject DNS resolution.
        self._resolve_kwargs = {"resolve": resolve} if resolve is not None else {}
        # One lock per connection, for as long as a refresh is using it. See
        # `refresh_grant`.
        self._refresh_locks: Dict[Tuple[UUID, UUID], _RefreshLock] = {}

    async def discover(self, *, server_url: str) -> MCPOAuthDiscovery:
        return await self.client.discover(server_url=server_url)

    async def _resolve_client_info(
        self,
        *,
        storage: SecretsTokenStorage,
        discovery: MCPOAuthDiscovery,
        redirect_uri: str,
        scopes: List[str],
        oauth_config: Optional[MCPOAuthConfig],
    ) -> Tuple[OAuthClientInformationFull, str]:
        """Choose the client this connection signs in as, and how it was chosen.

        The order is the MCP authorization specification's: a client the person
        registered in advance, then a registration this deployment already holds, then a
        client ID metadata document where the authorization server says it accepts one,
        then a new dynamic registration.

        The stored registration comes before the document so that a connection working
        with a registered client keeps that client: an authorization server refuses a
        refresh presented by any other client.
        """
        if oauth_config is not None and oauth_config.client_id:
            return (
                await self._explicit_client_info(
                    project_id=storage.project_id,
                    endpoint_id=storage.endpoint_id,
                    oauth_config=oauth_config,
                    redirect_uri=redirect_uri,
                ),
                "explicit",
            )

        # A stored registration that does not cover the callback this deployment would
        # send is not reusable (OR78): a registration under RFC 7591 is bound to the
        # redirect URIs it was created with. The fresh registration below is written
        # under a slug that includes this callback, so it accumulates BESIDE the stale
        # one, whose grants still renew by presenting it (D66).
        stored = await storage.get_client_info()
        if stored is not None and registration_covers(
            stored, redirect_uri=redirect_uri
        ):
            return stored, "outbound"

        # Only where the authorization server advertises support. One that does not sees
        # a URL client id it never issued and refuses the authorization in its own page
        # (GitHub, #6985; Linear answered "the clientId provided does not match to this
        # client").
        if discovery.client_id_metadata_document_supported and (
            await is_publicly_resolvable_async(self.api_url, **self._resolve_kwargs)
        ):
            return (
                identity_document_client_info(
                    api_url=self.api_url, redirect_uri=redirect_uri
                ),
                "document",
            )

        if not discovery.registration_endpoint:
            raise MCPOAuthRegistrationUnavailableError(
                authorization_server=discovery.authorization_server
            )

        registered = await self.client.register(
            authorization_server=discovery.authorization_server,
            registration_endpoint=discovery.registration_endpoint,
            redirect_uri=redirect_uri,
            scopes=scopes,
        )
        await storage.set_client_info(registered)
        return registered, "outbound"

    async def _explicit_client_info(
        self,
        *,
        project_id: UUID,
        endpoint_id: Optional[UUID],
        oauth_config: MCPOAuthConfig,
        redirect_uri: str,
    ) -> OAuthClientInformationFull:
        """The client the person registered with the provider, with its secret read
        from the vault for this one request."""
        client_secret = None
        if oauth_config.client_secret_id is not None:
            secret = await self.vault_service.get_secret_by_id(
                secret_id=oauth_config.client_secret_id, project_id=project_id
            )
            if secret is not None:
                await self._check_client_secret_binding(
                    project_id=project_id, endpoint_id=endpoint_id, secret=secret
                )
            client_secret = api_key_value(secret.data) if secret is not None else None
            if not client_secret:
                raise SecretInvalidError(
                    target="the OAuth client",
                    detail=(
                        "the project secret chosen as its client secret is gone or "
                        "empty"
                    ),
                )
        return OAuthClientInformationFull(
            client_id=oauth_config.client_id,
            client_secret=client_secret,
            redirect_uris=[redirect_uri],
            token_endpoint_auth_method=oauth_config.token_endpoint_auth_method,
        )

    async def _check_client_secret_binding(
        self,
        *,
        project_id: UUID,
        endpoint_id: Optional[UUID],
        secret: SecretResponseDTO,
    ) -> None:
        """Send the app's client secret only while the person who saved the connection
        may still send its current value to the connection's address."""
        endpoint = (
            None
            if endpoint_id is None
            else await self.endpoints_dao.fetch_endpoint(
                project_id=project_id, endpoint_id=endpoint_id
            )
        )
        if endpoint is None:
            raise SecretInvalidError(
                target="the OAuth client", detail="the connection could not be read"
            )
        check_bound_destination(
            secret,
            bound_destination(
                secret_id=secret.id,
                url=endpoint.data.route.base_url,
                bindings=endpoint.data.secret_bindings,
            ),
            target="the OAuth client",
            project_id=project_id,
            endpoint_id=endpoint_id,
        )

    async def _oauth_config(
        self, *, project_id: UUID, endpoint_id: UUID
    ) -> Optional[MCPOAuthConfig]:
        endpoint = await self.endpoints_dao.fetch_endpoint(
            project_id=project_id, endpoint_id=endpoint_id
        )
        return endpoint.data.oauth_config if endpoint is not None else None

    async def begin(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        endpoint_id: UUID,
        server_url: str,
        scopes: List[str],
        oauth_config: Optional[MCPOAuthConfig] = None,
        owner_kind: SecretOwnerKind = SecretOwnerKind.PROJECT,
    ) -> MCPOAuthAuthorizationStart:
        """Start a consent: discover, choose the client, and record the attempt.

        `owner_kind` is whose grant the consent writes: the project's, or the own sign-in
        of `user_id`. The client registration is the project's either way.

        All of it under the connection's OAuth lock, discovery included, so a disconnect,
        edit or delete that arrives meanwhile waits for the attempt to exist and then
        cancels it. Recording the attempt first and filling it in after discovery would
        hold the lock for less time, but needs a half-written attempt row; the lock costs
        the connection's other OAuth changes a wait of one discovery at most.
        """
        async with self.endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint_id
        ):
            return await self._begin(
                project_id=project_id,
                user_id=user_id,
                endpoint_id=endpoint_id,
                server_url=server_url,
                scopes=scopes,
                oauth_config=oauth_config,
                owner_kind=owner_kind,
            )

    async def _begin(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        endpoint_id: UUID,
        server_url: str,
        scopes: List[str],
        oauth_config: Optional[MCPOAuthConfig],
        owner_kind: SecretOwnerKind,
    ) -> MCPOAuthAuthorizationStart:
        discovery = await self.client.discover(server_url=server_url)
        redirect_uri = callback_redirect_uri(api_url=self.api_url)

        storage = SecretsTokenStorage(
            vault_service=self.vault_service,
            project_id=project_id,
            server_url=server_url,
            endpoint_id=endpoint_id,
            authorization_server=discovery.authorization_server,
            redirect_uri=redirect_uri,
        )

        client_info, strategy = await self._resolve_client_info(
            storage=storage,
            discovery=discovery,
            redirect_uri=redirect_uri,
            scopes=scopes,
            oauth_config=oauth_config,
        )

        pkce = self.client.build_pkce()
        state = new_state()

        # The record is written BEFORE the browser is sent anywhere. A handle that
        # reaches the authorization server always has a record behind it.
        attempt = await self.attempts_dao.create_attempt(
            attempt=MCPOAuthAttemptCreate(
                state=state,
                project_id=project_id,
                user_id=user_id,
                endpoint_id=endpoint_id,
                server_url=server_url,
                issuer=discovery.authorization_server,
                token_endpoint=discovery.token_endpoint,
                redirect_uri=redirect_uri,
                resource=discovery.resource,
                code_verifier=pkce.code_verifier,
                scopes=list(scopes),
                strategy=strategy,
                # Only a client the person entered: the connection must still name it
                # when the attempt completes.
                client_id=client_info.client_id if strategy == "explicit" else None,
                expires_at=datetime.now(timezone.utc)
                + timedelta(seconds=STATE_TTL_SECONDS),
                owner_kind=owner_kind,
            )
        )

        authorization_url = self.client.authorization_url(
            authorization_endpoint=discovery.authorization_endpoint,
            client_id=client_info.client_id or "",
            redirect_uri=redirect_uri,
            code_challenge=pkce.code_challenge,
            state=state,
            scopes=scopes,
            resource=discovery.resource,
        )

        return MCPOAuthAuthorizationStart(
            authorization_url=authorization_url,
            state=state,
            attempt_id=attempt.id,
            expires_in=STATE_TTL_SECONDS,
        )

    async def lookup(self, *, state: str) -> Optional[MCPOAuthAttempt]:
        """The attempt a handle names, read only, so every callback page can name it."""
        return await self.attempts_dao.fetch_attempt(state=state)

    async def claim(
        self,
        *,
        state: str,
        caller_user_id: Optional[UUID],
    ) -> MCPOAuthAttempt:
        """Consume the attempt the handle names and hand it to the caller.

        This is the first half of the callback, split from `complete()` so that the
        facts the caller must be authorised against — the project above all — are in
        the caller's hands BEFORE any code is exchanged or any grant is written. The
        record is claimed atomically, pending to claimed under a row lock, so there is
        no read that leaves the handle reusable, and a caller refused after this point has
        spent the attempt: single-use is the property that makes the handle safe, and
        the person must start the connection again.

        `caller_user_id` is the user behind the browser that presented the callback.
        The authorization server also holds the handle, so the attempt is checked
        against that caller before anything is consumed at all.
        """
        attempt = await self.attempts_dao.fetch_attempt(state=state)
        if attempt is None:
            raise MCPOAuthStateInvalidError()
        if attempt.status == MCPOAuthAttemptStatus.CANCELLED:
            raise MCPOAuthAttemptCancelledError()

        # Refuse before consuming: a stranger presenting someone else's handle must
        # not be able to burn it, and this path writes nothing at all.
        if caller_user_id is None or caller_user_id != attempt.user_id:
            raise MCPOAuthCallerMismatchError()

        consumed = await self.attempts_dao.consume_attempt(state=state)
        if consumed is None:
            # Another callback took it, or a cancel landed, between the read and the
            # claim.
            raise MCPOAuthStateInvalidError()

        if _expired(consumed):
            await self.settle(attempt=consumed, status=MCPOAuthAttemptStatus.CANCELLED)
            raise MCPOAuthStateExpiredError()

        return consumed

    async def settle(
        self,
        *,
        attempt: MCPOAuthAttempt,
        status: MCPOAuthAttemptStatus,
        error: Optional[str] = None,
    ) -> None:
        """Record how a claimed attempt ended, for the browser that may ask."""
        await self.attempts_dao.settle_attempt(
            attempt_id=attempt.id, status=status, error=error
        )

    async def cancel(
        self,
        *,
        project_id: UUID,
        endpoint_id: UUID,
        attempt_id: Optional[UUID] = None,
    ) -> int:
        """Cancel one active attempt, or every active attempt of a connection, under the
        connection's OAuth lock, so a completion in progress finishes first."""
        async with self.endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint_id
        ):
            return await self.cancel_attempts(
                project_id=project_id, endpoint_id=endpoint_id, attempt_id=attempt_id
            )

    async def cancel_attempts(
        self,
        *,
        project_id: UUID,
        endpoint_id: UUID,
        attempt_id: Optional[UUID] = None,
        person_id: Optional[UUID] = None,
    ) -> int:
        return await self.attempts_dao.cancel_attempts(
            project_id=project_id,
            endpoint_id=endpoint_id,
            attempt_id=attempt_id,
            person_id=person_id,
        )

    async def has_active_attempts(self, *, project_id: UUID, endpoint_id: UUID) -> bool:
        return await self.attempts_dao.has_active_attempts(
            project_id=project_id, endpoint_id=endpoint_id
        )

    async def has_personal_sign_ins(
        self, *, organization_id: UUID, slugs: List[str]
    ) -> bool:
        return await self.vault_service.has_personal_sign_ins(
            organization_id=organization_id, slugs=slugs
        )

    async def fetch_attempt(
        self, *, project_id: UUID, endpoint_id: UUID, attempt_id: UUID
    ) -> Optional[MCPOAuthAttempt]:
        """One attempt as the browser names it, to check who may follow it."""
        return await self.attempts_dao.fetch_attempt_by_id(
            project_id=project_id, endpoint_id=endpoint_id, attempt_id=attempt_id
        )

    async def outcome(
        self,
        *,
        project_id: UUID,
        endpoint_id: UUID,
        attempt_id: UUID,
    ) -> Optional[MCPOAuthAttemptOutcome]:
        """How one attempt stands, for a browser whose popup message never arrived."""
        attempt = await self.attempts_dao.fetch_attempt_by_id(
            project_id=project_id, endpoint_id=endpoint_id, attempt_id=attempt_id
        )
        if attempt is None:
            return None

        status = attempt.status
        if status == MCPOAuthAttemptStatus.CLAIMED:
            status = MCPOAuthAttemptStatus.PENDING
        if status == MCPOAuthAttemptStatus.PENDING and _expired(attempt):
            status = MCPOAuthAttemptStatus.CANCELLED

        return MCPOAuthAttemptOutcome(id=attempt.id, status=status, error=attempt.error)

    async def complete(
        self,
        *,
        attempt: MCPOAuthAttempt,
        code: str,
        organization_id: Optional[UUID] = None,
    ) -> MCPOAuthCompletion:
        """Exchange the code, then write and bind the grant, or write nothing at all.

        An attempt for a person (`owner_kind` user) writes that person's own grant in
        `organization_id`, the project's organization, and binds nothing to the server.

        Takes the attempt `claim()` returned rather than the `state` handle: everything
        here writes, so the caller has already authorised itself against that record.

        The exchange runs first and outside any lock, because it is a call to another
        server. Everything after it runs under the connection's OAuth lock, which every
        cancel, disconnect and edit of the connection also takes: the attempt must still
        be claimed and unexpired, and the connection must still be OAuth at the address
        and with the client the attempt was started for. Only then is the grant written
        and bound, and the attempt settled as connected. Nothing that changes the
        connection can land between that check and the write.

        Raises `MCPOAuthAttemptCancelledError` when the attempt no longer applies, and the
        exchange's own refusal, recorded as the attempt's failure, when it fails.
        """
        for_person = attempt.owner_kind == SecretOwnerKind.USER
        if for_person and organization_id is None:
            raise ValueError("a person's sign-in is written in their organization")
        owner = (
            SecretOwner.for_user(
                organization_id=organization_id, user_id=attempt.user_id
            )
            if for_person
            else None
        )
        try:
            storage, client_id, tokens = await self._exchange(
                attempt=attempt, code=code, owner=owner
            )
        except MCPOAuthAttemptCancelledError:
            await self.settle(attempt=attempt, status=MCPOAuthAttemptStatus.CANCELLED)
            raise
        except GatewaysError as e:
            await self.settle(
                attempt=attempt, status=MCPOAuthAttemptStatus.FAILED, error=e.message
            )
            raise

        # Read before the lock, like the exchange: it may call the server again.
        account_name = (
            await self._account_name(attempt=attempt, tokens=tokens)
            if for_person
            else None
        )

        try:
            async with self.endpoints_dao.oauth_lock(
                project_id=attempt.project_id, endpoint_id=attempt.endpoint_id
            ):
                current = await self.attempts_dao.fetch_attempt_by_id(
                    project_id=attempt.project_id,
                    endpoint_id=attempt.endpoint_id,
                    attempt_id=attempt.id,
                )
                endpoint = await self.endpoints_dao.fetch_endpoint(
                    project_id=attempt.project_id, endpoint_id=attempt.endpoint_id
                )
                if (
                    current is None
                    or current.status != MCPOAuthAttemptStatus.CLAIMED
                    or _expired(current)
                    or not is_oauth_connection_for(
                        endpoint, attempt.server_url, attempt.client_id
                    )
                ):
                    await self.settle(
                        attempt=attempt, status=MCPOAuthAttemptStatus.CANCELLED
                    )
                    raise MCPOAuthAttemptCancelledError()
                # `storage` carries the attempt's issuer, so the grant is written pinned to
                # the authorization server that actually issued it. `refresh_grant` requires
                # that pin to still hold before it presents the refresh token anywhere.
                grant = await storage.write_tokens(
                    tokens, client_id=client_id, account_name=account_name
                )
                if for_person:
                    # A person's own grant: the server row names the project's grant
                    # only, so nothing is bound.
                    await self.settle(
                        attempt=attempt, status=MCPOAuthAttemptStatus.CONNECTED
                    )
                    return MCPOAuthCompletion(
                        project_id=attempt.project_id,
                        user_id=attempt.user_id,
                        endpoint_id=attempt.endpoint_id,
                        server_url=attempt.server_url,
                        secret_id=grant.id,
                    )
                bound = await self.endpoints_dao.bind_endpoint_secret(
                    project_id=attempt.project_id,
                    user_id=attempt.user_id,
                    endpoint_id=attempt.endpoint_id,
                    secret_id=grant.id,
                )
                if bound is None:
                    # A grant no connection names is a live token nothing can use or revoke.
                    await storage.delete_grant()
                    failure = MCPOAuthBindFailedError()
                    await self.settle(
                        attempt=attempt,
                        status=MCPOAuthAttemptStatus.FAILED,
                        error=failure.message,
                    )
                    raise failure
                await self.settle(
                    attempt=attempt, status=MCPOAuthAttemptStatus.CONNECTED
                )
        except GatewaysError as e:
            # A lock timeout or a failed write leaves the attempt claimed, so the sheet
            # would wait out the expiry and a pending delete would see a sign-in in
            # flight. `settle` changes only a claimed attempt, so this does nothing when
            # the block above already settled it.
            await self.settle(
                attempt=attempt, status=MCPOAuthAttemptStatus.FAILED, error=e.message
            )
            raise

        return MCPOAuthCompletion(
            project_id=attempt.project_id,
            user_id=attempt.user_id,
            endpoint_id=attempt.endpoint_id,
            server_url=attempt.server_url,
            secret_id=grant.id,
        )

    async def _account_name(
        self, *, attempt: MCPOAuthAttempt, tokens: MCPOAuthTokenResponse
    ) -> Optional[str]:
        """The account a person signed in as: from the ID token when the token response
        carries one, else from the issuer's user info endpoint. None when neither names
        it, or the read fails; the sign-in goes on without a name either way."""
        return account_name_from_id_token(
            tokens.id_token
        ) or await self.client.read_account_name(
            issuer=attempt.issuer, access_token=tokens.access_token
        )

    async def _exchange(
        self,
        *,
        attempt: MCPOAuthAttempt,
        code: str,
        owner: Optional[SecretOwner] = None,
    ) -> Tuple[SecretsTokenStorage, str, MCPOAuthTokenResponse]:
        """Spend the code at the token endpoint the attempt recorded.

        Returns the client the code was spent as, which the grant records."""
        # Issuer, token endpoint and redirect URI come from the record, not from a
        # fresh discovery round: the server cannot move its token endpoint between the
        # redirect it was handed and the code it returns.
        storage = SecretsTokenStorage(
            vault_service=self.vault_service,
            project_id=attempt.project_id,
            server_url=attempt.server_url,
            # The connection the person pressed connect on, carried through the browser
            # leg on the attempt. The grant is written for that connection, so a second
            # account at the same server gets its own row instead of overwriting the
            # first one's.
            endpoint_id=attempt.endpoint_id,
            authorization_server=attempt.issuer,
            # From the record, like the issuer and the token endpoint beside it: the
            # registration to present is the one `begin()` resolved, and the deployment's
            # address could have changed since the browser left.
            redirect_uri=attempt.redirect_uri,
            owner=owner,
        )

        if attempt.strategy == "document":
            # Identity-document client information is deterministic and not persisted.
            client_info = identity_document_client_info(
                api_url=self.api_url, redirect_uri=attempt.redirect_uri
            )
        elif attempt.strategy == "explicit":
            # The secret is read now, from the client the attempt started with. A
            # connection that has moved to another client since is cancelled here, and
            # again under the connection lock, so a change during the exchange binds
            # nothing.
            oauth_config = await self._oauth_config(
                project_id=attempt.project_id, endpoint_id=attempt.endpoint_id
            )
            if oauth_config is None or oauth_config.client_id != attempt.client_id:
                raise MCPOAuthAttemptCancelledError()
            client_info = await self._explicit_client_info(
                project_id=attempt.project_id,
                endpoint_id=attempt.endpoint_id,
                oauth_config=oauth_config,
                redirect_uri=attempt.redirect_uri,
            )
        else:
            client_info = await storage.get_client_info()
            if client_info is None:
                raise MCPOAuthClientNotRegisteredError(server_url=attempt.server_url)

        tokens = await self.client.exchange_token(
            token_endpoint=attempt.token_endpoint,
            code=code,
            code_verifier=attempt.code_verifier,
            redirect_uri=attempt.redirect_uri,
            client_info=client_info,
            resource=attempt.resource,
        )
        return storage, client_info.client_id, tokens

    async def disconnect(
        self, *, project_id: UUID, user_id: UUID, endpoint_id: UUID
    ) -> Optional[MCPEndpoint]:
        """Drop one connection's authorization and keep the connection.

        Under the connection's OAuth lock, and decided on the connection as it stands
        there: a custom OAuth connection has its consents in flight cancelled, its
        binding cleared and its grant row deleted, so no callback can bind a grant
        afterwards. Any other connection, such as one an edit just moved to an API key,
        is returned unchanged. `None` when there is no connection. Keyed by connection,
        so another account at the same server keeps its own. The client registration is
        not touched: it names this deployment to the authorization server.
        """
        async with self.endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint_id
        ):
            endpoint = await self.endpoints_dao.fetch_endpoint(
                project_id=project_id, endpoint_id=endpoint_id
            )
            if (
                endpoint is None
                or endpoint.namespace != GatewayEndpointNamespace.CUSTOM
                or endpoint.auth_mode != MCPAuthScheme.OAUTH
            ):
                return endpoint
            await self.release_grant(
                project_id=project_id,
                endpoint_id=endpoint_id,
                server_url=endpoint.data.route.base_url or "",
            )
            return await self.endpoints_dao.bind_endpoint_secret(
                project_id=project_id,
                user_id=user_id,
                endpoint_id=endpoint_id,
                secret_id=None,
            )

    async def release_grant(
        self, *, project_id: UUID, endpoint_id: UUID, server_url: str
    ) -> None:
        """Cancel a connection's consents in flight and delete its grant row. The caller
        holds the connection's OAuth lock."""
        await self.cancel_attempts(project_id=project_id, endpoint_id=endpoint_id)
        await SecretsTokenStorage(
            vault_service=self.vault_service,
            project_id=project_id,
            server_url=server_url,
            endpoint_id=endpoint_id,
        ).delete_grant()

    # A person's own sign-in

    async def sign_in_with_token(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        user_id: UUID,
        endpoint_id: UUID,
        server_url: Optional[str],
        token: str,
    ) -> Optional[SecretResponseDTO]:
        """Store a person's own token for a token server, replacing the one they had.

        The row is the person's, at `token_slug(endpoint id)`, so one sign-in serves every
        agent of the project and never touches the project's own key. Under the server's
        OAuth lock, which an edit and a delete also take, and only while the server still
        takes a token at `server_url`, the address the person entered it for: a token
        written after its server was deleted, moved to OAuth or moved to another address
        would outlive that cleanup and reach a server it was not meant for. None when the
        server changed.
        """
        async with self.endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint_id
        ):
            endpoint = await self.endpoints_dao.fetch_endpoint(
                project_id=project_id, endpoint_id=endpoint_id
            )
            if (
                endpoint is None
                or sign_in_kind(endpoint) != SecretKind.MCP_TOKEN
                or endpoint.data.route.base_url != server_url
            ):
                return None
            return await self.vault_service.put_personal_secret(
                organization_id=organization_id,
                user_id=user_id,
                create_secret_dto=CreateSecretDTO(
                    slug=sign_in_slug(endpoint),
                    header=Header(
                        name=f"MCP token for {endpoint.name or endpoint.slug}"
                    ),
                    secret=SecretDTO(
                        kind=SecretKind.MCP_TOKEN,
                        data=CustomSecretDTO(
                            secret=CustomSecretSettingsDTO(
                                format=CustomSecretFormat.TEXT, content=token
                            )
                        ),
                    ),
                ),
            )

    async def sign_out(
        self,
        *,
        organization_id: UUID,
        project_id: UUID,
        user_id: UUID,
        endpoint_id: UUID,
    ) -> Optional[MCPEndpoint]:
        """Delete the person's own sign-in to a server, at the slug its mode selects, and
        cancel their sign-ins in flight. Returns the server, or None when it is gone.

        Under the server's OAuth lock, which a refresh and a completing consent also
        take, so neither can write the grant back once this returns. Other people's
        sign-ins and the project's are left alone.
        """
        async with self.endpoints_dao.oauth_lock(
            project_id=project_id, endpoint_id=endpoint_id
        ):
            endpoint = await self.endpoints_dao.fetch_endpoint(
                project_id=project_id, endpoint_id=endpoint_id
            )
            if endpoint is None:
                return None
            await self.cancel_attempts(
                project_id=project_id, endpoint_id=endpoint_id, person_id=user_id
            )
            slug = sign_in_slug(endpoint)
            if slug is not None:
                await self.vault_service.delete_personal_secret_by_slug(
                    organization_id=organization_id, user_id=user_id, slug=slug
                )
            return endpoint

    async def sign_ins(
        self,
        *,
        organization_id: UUID,
        user_id: UUID,
        endpoints: List[MCPEndpoint],
    ) -> Dict[UUID, MCPUserSignIn]:
        """The person's sign-in to each server they have a sign-in row for, by server id.

        One read for the whole list, and none when no server takes a sign-in. A server
        missing from the answer has no sign-in row of this person.
        """
        slugs = {
            slug: endpoint.id
            for endpoint in endpoints
            if (slug := sign_in_slug(endpoint)) is not None
        }
        if not slugs:
            return {}
        rows = await self.vault_service.list_personal_sign_ins(
            organization_id=organization_id, user_id=user_id, slugs=list(slugs)
        )
        now = time.time()
        return {
            slugs[row.slug]: user_sign_in(row, now=now)
            for row in rows
            if row.slug in slugs
        }

    async def delete_sign_ins(
        self, *, organization_id: UUID, project_id: UUID, slugs: List[str]
    ) -> int:
        """Delete every sign-in at these slugs, the project's grant and each person's
        grant or token, when a server changes its mode or address, or is deleted."""
        return await self.vault_service.delete_sign_ins(
            organization_id=organization_id, project_id=project_id, slugs=slugs
        )

    # Refresh

    @asynccontextmanager
    async def _refresh_lock(self, *, project_id: UUID, endpoint_id: UUID):
        """Hold this connection's refresh lock, and drop it when nobody is left holding it.

        The dictionary used to be `setdefault` with no removal, so a worker accumulated
        one `asyncio.Lock` for every connection it had ever refreshed, for its whole life
        (D15). Small per entry and unbounded in time, which is the shape of a leak.

        Counting holders rather than reading `lock.locked()`: a coroutine waiting to
        acquire is a holder too, and evicting the entry while it waits would hand the next
        arrival a different lock and defeat the serialization this exists for. Every line
        between the lookup and the increment runs without awaiting, so no other coroutine
        can interleave and find the entry mid-registration.
        """
        key = (project_id, endpoint_id)
        entry = self._refresh_locks.get(key)
        if entry is None:
            entry = _RefreshLock()
            self._refresh_locks[key] = entry
        entry.holders += 1
        try:
            async with entry.lock:
                yield
        finally:
            entry.holders -= 1
            if entry.holders == 0 and self._refresh_locks.get(key) is entry:
                del self._refresh_locks[key]

    async def refresh_grant(
        self,
        *,
        project_id: UUID,
        endpoint_id: UUID,
        server_url: str,
        failed_access_token: Optional[str] = None,
        owner: Optional[SecretOwner] = None,
    ) -> None:
        """Renew one connection's stored grant, in place.

        `owner` names a person's own sign-in; None is the project's grant, as
        before. A person's grant that the server refuses for good is deleted, so their
        sign-in reads as absent rather than ready.

        Without `failed_access_token` this renews a grant that is due (see
        `grant_refresh_due`). With it, the upstream refused that token, and the grant is
        renewed whatever its expiry says, but only while the row still holds that token:
        a row holding another one was already renewed or reconnected, and that token is
        the one to use.

        **Concurrency.** A rotating authorization server retires a refresh token the
        instant it is spent, so two exchanges for one grant would leave one caller with a
        token the server has already retired. The exchange and the write run under the
        connection's OAuth lock, the per-connection Postgres lock that every consent,
        cancel, disconnect, edit and delete of the connection also takes. It serializes
        every API worker, and the grant is re-read once it is held, so the second caller
        finds the first one's token and performs no exchange. Inside one worker a
        per-connection `asyncio.Lock` is taken first, so callers that would only wait do
        so without holding a pooled database connection each. Both locks are per
        connection rather than per server: two accounts at one server hold two grants.

        The refreshed tokens are written back to the same vault row the endpoint's
        `secret_id` names, so the caller re-reads its own reference rather than being
        handed one.
        """
        async with (
            self._refresh_lock(project_id=project_id, endpoint_id=endpoint_id),
            self.endpoints_dao.oauth_lock(
                project_id=project_id, endpoint_id=endpoint_id
            ),
        ):
            storage = SecretsTokenStorage(
                vault_service=self.vault_service,
                project_id=project_id,
                server_url=server_url,
                endpoint_id=endpoint_id,
                owner=owner,
            )

            stored = await storage.get_grant()
            if stored is None:
                raise MCPOAuthRefreshFailedError(
                    server_url=server_url, detail="no stored grant"
                )
            try:
                if failed_access_token is not None:
                    if stored.access_token != failed_access_token:
                        return
                elif not grant_refresh_due(stored):
                    # Another caller refreshed while we waited.
                    return
                if not stored.refresh_token:
                    raise MCPOAuthNoRefreshTokenError(server_url=server_url)
                if not stored.issuer:
                    # Nothing to check the resource's answer against, so there is no safe
                    # way to present this refresh token. Reconnecting writes the pin.
                    raise MCPOAuthIssuerChangedError(
                        server_url=server_url, stored_issuer=None, named_issuer=None
                    )

                # The token endpoint is rediscovered rather than stored — it is not part of a
                # grant, and a server may move it within its own authorization server. The
                # ISSUER is not rediscovered. Discovery's checks are only internally
                # consistent: the protected-resource document is published by the MCP server
                # itself, so a server that was honest at connect time can later name an
                # authorization server it controls and satisfy every one of them. Pinning the
                # refresh to the issuer that actually granted these tokens is what stops the
                # refresh token being handed to that new server.
                discovery = await self.client.discover(server_url=server_url)
                if not same_issuer(discovery.authorization_server, stored.issuer):
                    raise MCPOAuthIssuerChangedError(
                        server_url=server_url,
                        stored_issuer=stored.issuer,
                        named_issuer=discovery.authorization_server,
                    )
                # The pinned value, not the discovered one: the client registration is
                # addressed by issuer, and this keeps the rewritten grant pinned as it was.
                storage.authorization_server = stored.issuer

                # The registration this grant was issued against, not the one this
                # deployment would register today. An authorization server refuses a refresh
                # presented by a client it never issued those tokens to, so reading "the
                # current registration for this issuer" is what made a changed public address
                # quietly stop every connection that was working (D6).
                client_info = await self._client_info_for_grant(
                    storage=storage,
                    stored=stored,
                    project_id=project_id,
                    endpoint_id=endpoint_id,
                )

                try:
                    refreshed = await self.client.refresh_token(
                        token_endpoint=discovery.token_endpoint,
                        refresh_token=stored.refresh_token,
                        client_info=client_info,
                        resource=discovery.resource,
                    )
                except MCPOAuthTokenExchangeError as e:
                    if e.temporary:
                        raise MCPOAuthRefreshUnavailableError(
                            server_url=server_url, detail=e.detail
                        ) from e
                    raise MCPOAuthRefreshFailedError(
                        server_url=server_url, detail=e.detail
                    ) from e

                if not refreshed.refresh_token:
                    # RFC 6749 s6: a server that does not rotate returns no new refresh
                    # token, and the old one stays valid. Dropping it would make the next
                    # expiry unrecoverable.
                    refreshed.refresh_token = stored.refresh_token

                await storage.write_tokens(
                    refreshed,
                    client_id=client_info.client_id,
                    account_name=stored.account_name,
                )
            except MCPOAuthRefreshFailedError:
                # Refused for good. A person's own grant goes, so their list says "not
                # signed in" and Needs setup asks them again; nothing else marks it dead.
                # The project's grant stays, and the relay marks its server instead.
                if owner is not None:
                    await storage.delete_grant()
                raise

    async def _client_info_for_grant(
        self,
        *,
        storage: SecretsTokenStorage,
        stored: OAuthGrantSettingsDTO,
        project_id: UUID,
        endpoint_id: UUID,
    ) -> OAuthClientInformationFull:
        """The client a stored grant was issued to, never a different one.

        A grant from a registration names its row. A grant from the person's own client or
        from the identity document names the client id instead, and is renewed only by a
        client with that id: a client id changed since the consent means connecting again,
        because the authorization server refuses a refresh from any other client.
        """
        redirect_uri = callback_redirect_uri(api_url=self.api_url)
        document = identity_document_client_info(
            api_url=self.api_url, redirect_uri=redirect_uri
        )
        if stored.client_registration_slug or stored.client_id is None:
            # A grant written before it recorded its client id resolves as it always did.
            client_info = await storage.get_client_info_for_grant(stored)
            return client_info or document

        if document.client_id == stored.client_id:
            return document
        oauth_config = await self._oauth_config(
            project_id=project_id, endpoint_id=endpoint_id
        )
        if oauth_config is not None and oauth_config.client_id == stored.client_id:
            return await self._explicit_client_info(
                project_id=project_id,
                endpoint_id=endpoint_id,
                oauth_config=oauth_config,
                redirect_uri=redirect_uri,
            )
        # A registration found by the issuer scan can carry no slug.
        registered = await storage.get_client_info_for_grant(stored)
        if registered is not None and registered.client_id == stored.client_id:
            return registered
        raise MCPOAuthRegistrationUnresolvablePinError(server_url=storage.server_url)

    async def sweep_expired_attempts(self) -> int:
        """Drop attempts nobody came back for. Driven by the cron service."""
        return await self.attempts_dao.sweep_expired_attempts()
