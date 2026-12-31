"""The OAuth attempt lifecycle on the production DAOs, against real Postgres.

The unit suites run the same service over in-memory fakes, which cannot show what a
shared, task-scoped session does to a lock held across nested DAO calls. These cases use
the real attempt, endpoint and vault DAOs, and pause one side of each race on purpose.
"""

from __future__ import annotations

import asyncio
from uuid import UUID, uuid4

import httpx
import pytest
from mcp.shared.auth import OAuthToken
from sqlalchemy import text

from oss.src.core.gateway.connections.service import ConnectionsService
from oss.src.core.gateways.mcps.dtos import (
    MCPAuthScheme,
    MCPEndpointCreate,
    MCPEndpointData,
    MCPEndpointEdit,
    MCPEndpointRoute,
    MCPOAuthConfig,
)
from oss.src.core.gateways.mcps.oauth.client import MCPOAuthClient
from oss.src.core.gateways.mcps.oauth.dtos import MCPOAuthAttemptStatus
from oss.src.core.gateways.mcps.oauth.service import MCPOAuthConnectService
from oss.src.core.gateways.mcps.oauth.storage import (
    SecretsTokenStorage,
    grant_slug,
    token_slug,
)
from oss.src.core.gateways.mcps.oauth.types import (
    MCPOAuthAttemptCancelledError,
    MCPOAuthBindFailedError,
)
from oss.src.core.gateways.mcps.registry import MCPUpstreamRegistry
from oss.src.core.gateways.mcps.service import MCPGatewayService
from oss.src.core.gateways.mcps.types import (
    MCPConnectionBusyError,
    MCPConnectionChangedError,
)
from oss.src.core.gateways.policy.dtos import GatewayPlane
from oss.src.core.gateways.policy.resolution import SecretsResolver
from oss.src.core.gateways.policy.service import GatewayPolicyService
from oss.src.core.secrets.dtos import (
    CreateSecretDTO,
    CustomSecretDTO,
    CustomSecretSettingsDTO,
    OAuthGrantDTO,
    OAuthGrantSettingsDTO,
    SecretDTO,
    StandardProviderDTO,
    StandardProviderSettingsDTO,
)
from oss.src.core.secrets.enums import (
    CustomSecretFormat,
    LLMStandardProviderKind,
    SecretKind,
)
from oss.src.core.secrets.services import VaultService
from oss.src.core.shared.dtos import Header
from oss.src.dbs.postgres.gateways.mcps import dao as endpoints_dao_module
from oss.src.dbs.postgres.gateways.mcps.dao import MCPEndpointsDAO
from oss.src.dbs.postgres.gateways.mcps.oauth_dao import MCPOAuthAttemptsDAO
from oss.src.dbs.postgres.secrets.dao import SecretsDAO
from oss.src.dbs.postgres.shared.engine import get_transactions_engine
from oss.src.utils.context import AuthScope

pytestmark = [pytest.mark.integration]

_NEW_URL = "https://mcp.moved.local/"


@pytest.fixture
def services(local_mcp_oauth_provider, _public_dns_for_the_oauth_provider):
    endpoints = MCPEndpointsDAO(engine=get_transactions_engine())
    vault = VaultService(secrets_dao=SecretsDAO())
    connect = MCPOAuthConnectService(
        vault_service=vault,
        client=MCPOAuthClient(transport=local_mcp_oauth_provider.transport),
        api_url="https://api.oauth.local",
        attempts_dao=MCPOAuthAttemptsDAO(),
        endpoints_dao=endpoints,
        resolve=lambda _hostname: ["10.0.0.1"],
    )
    resolver = SecretsResolver(vault_service=vault, plane=GatewayPlane.MCP)
    gateway = MCPGatewayService(
        mcp_endpoints_dao=endpoints,
        policy=GatewayPolicyService(resolver=resolver),
        resolver=resolver,
        connections_service=ConnectionsService(
            connections_dao=None,  # type: ignore[arg-type]
            adapter_registry=None,  # type: ignore[arg-type]
        ),
        upstream_registry=MCPUpstreamRegistry(adapters={}),
        oauth_refresher=connect,
    )
    return connect, gateway, endpoints


async def _connection(endpoints, project, provider, slug):
    return await endpoints.create_endpoint(
        project_id=project["project_id"],
        user_id=project["user_id"],
        endpoint=MCPEndpointCreate(
            slug=slug,
            name=slug,
            auth_mode=MCPAuthScheme.OAUTH,
            data=MCPEndpointData(route=MCPEndpointRoute(base_url=provider.server_url)),
        ),
    )


async def _claimed(connect, project, provider, endpoint):
    start = await connect.begin(
        project_id=project["project_id"],
        user_id=project["user_id"],
        endpoint_id=endpoint.id,
        server_url=provider.server_url,
        scopes=["tools:call"],
    )
    attempt = await connect.claim(state=start.state, caller_user_id=project["user_id"])
    code = provider.callback_params(state=start.state)["code"]
    return start, attempt, code


async def _status(connect, project, endpoint, start):
    outcome = await connect.outcome(
        project_id=project["project_id"],
        endpoint_id=endpoint.id,
        attempt_id=start.attempt_id,
    )
    return outcome.status


async def _grant_ids(project, endpoint_id: UUID):
    async with get_transactions_engine().session() as session:
        rows = await session.execute(
            text("SELECT id FROM secrets WHERE project_id = :p AND slug = :s"),
            {"p": project["project_id"], "s": grant_slug(endpoint_id)},
        )
        return [row[0] for row in rows]


async def _grant(connect, project, endpoint, server_url):
    return await SecretsTokenStorage(
        vault_service=connect.vault_service,
        project_id=project["project_id"],
        server_url=server_url,
        endpoint_id=endpoint.id,
    ).get_grant()


async def _edit(gateway, project, endpoint, **changes):
    current = await gateway.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    return await gateway.edit_endpoint(
        # The person who edits is the one who entered every secret these cases name, so
        # the edit needs no right to read a secret.
        scope=AuthScope(
            organization_id=project["organization_id"],
            project_id=project["project_id"],
            user_id=project["user_id"],
        ),
        can_view_secrets=False,
        organization_id=project["organization_id"],
        project_id=project["project_id"],
        user_id=project["user_id"],
        endpoint=MCPEndpointEdit(
            id=current.id,
            name=current.name,
            auth_mode=changes.get("auth_mode", current.auth_mode),
            secret_id=changes.get("secret_id", current.secret_id),
            data=current.data.model_copy(
                update={
                    "route": MCPEndpointRoute(
                        base_url=changes.get("base_url", current.data.route.base_url)
                    ),
                    "oauth_config": changes.get(
                        "oauth_config", current.data.oauth_config
                    ),
                }
            ),
        ),
    )


def _pause_after(owner, name):
    """Hold the next call of `owner.name` after it returns, until the test lets it go."""
    reached, release = asyncio.Event(), asyncio.Event()
    original = getattr(owner, name)

    async def paused(*args, **kwargs):
        result = await original(*args, **kwargs)
        if not reached.is_set():
            reached.set()
            await release.wait()
        return result

    setattr(owner, name, paused)
    return reached, release


@pytest.mark.asyncio
async def test_a_successful_completion_persists_connected(
    services, project, local_mcp_oauth_provider
):
    connect, _gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-success"
    )
    start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )

    completion = await connect.complete(attempt=attempt, code=code)

    assert await _status(connect, project, endpoint, start) == (
        MCPOAuthAttemptStatus.CONNECTED
    )
    bound = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    assert bound.secret_id == completion.secret_id
    assert await _grant_ids(project, endpoint.id) == [completion.secret_id]


@pytest.mark.asyncio
async def test_a_cancel_during_a_completion_waits_for_it(
    services, project, local_mcp_oauth_provider
):
    """The completion holds the connection's lock from its check to its last write. A
    cancel arriving then waits, and finds a finished attempt."""
    connect, _gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-cancel-mid"
    )
    start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    reached, release = _pause_after(connect.attempts_dao, "fetch_attempt_by_id")

    completing = asyncio.create_task(connect.complete(attempt=attempt, code=code))
    await reached.wait()
    cancelling = asyncio.create_task(
        connect.cancel(project_id=project["project_id"], endpoint_id=endpoint.id)
    )
    await asyncio.sleep(0.3)
    assert not cancelling.done()
    release.set()

    await completing
    assert await cancelling == 0
    assert await _status(connect, project, endpoint, start) == (
        MCPOAuthAttemptStatus.CONNECTED
    )


@pytest.mark.asyncio
async def test_a_cancel_before_finalization_wins(
    services, project, local_mcp_oauth_provider
):
    connect, _gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-cancel"
    )
    start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )

    await connect.cancel(
        project_id=project["project_id"],
        endpoint_id=endpoint.id,
        attempt_id=start.attempt_id,
    )
    with pytest.raises(MCPOAuthAttemptCancelledError):
        await connect.complete(attempt=attempt, code=code)

    assert await _grant_ids(project, endpoint.id) == []
    assert await _status(connect, project, endpoint, start) == (
        MCPOAuthAttemptStatus.CANCELLED
    )


@pytest.mark.asyncio
async def test_an_edit_during_a_completion_waits_then_retires_what_it_bound(
    services, project, local_mcp_oauth_provider
):
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-edit-mid"
    )
    start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    reached, release = _pause_after(connect.attempts_dao, "fetch_attempt_by_id")

    completing = asyncio.create_task(connect.complete(attempt=attempt, code=code))
    await reached.wait()
    editing = asyncio.create_task(_edit(gateway, project, endpoint, base_url=_NEW_URL))
    await asyncio.sleep(0.3)
    assert not editing.done()
    release.set()

    await completing
    edited = await editing

    assert await _status(connect, project, endpoint, start) == (
        MCPOAuthAttemptStatus.CONNECTED
    )
    assert (edited.data.route.base_url, edited.secret_id) == (_NEW_URL, None)
    assert await _grant_ids(project, endpoint.id) == []


@pytest.mark.asyncio
async def test_a_change_waits_for_the_connection_lock_only_so_long(monkeypatch):
    """A waiter holds a pooled connection, so it gives up rather than wait forever
    behind a holder that does not let go."""
    monkeypatch.setattr(endpoints_dao_module, "_OAUTH_LOCK_TIMEOUT", "200ms")
    endpoints = MCPEndpointsDAO(engine=get_transactions_engine())
    ids = {"project_id": uuid4(), "endpoint_id": uuid4()}
    held, release = asyncio.Event(), asyncio.Event()

    async def holder():
        async with endpoints.oauth_lock(**ids):
            held.set()
            await release.wait()

    holding = asyncio.create_task(holder())
    await held.wait()
    try:
        with pytest.raises(MCPConnectionBusyError):
            async with endpoints.oauth_lock(**ids):
                pass
    finally:
        release.set()
        await holding

    # Released, the lock is taken at once.
    async with endpoints.oauth_lock(**ids):
        pass


@pytest.mark.asyncio
async def test_an_old_callback_cannot_overwrite_the_grant_of_a_newer_attempt(
    services, project, local_mcp_oauth_provider
):
    """Attempt A finishes its exchange for the old address and stalls. The address
    changes, attempt B consents at the new one and binds its grant. A then resumes: it
    is cancelled, and the connection keeps B's grant for the new address."""
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-two-attempts"
    )
    new_url = f"{local_mcp_oauth_provider.server_url}v2"
    start_a, attempt_a, code_a = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    reached, release = _pause_after(connect.client, "exchange_token")
    completing_a = asyncio.create_task(connect.complete(attempt=attempt_a, code=code_a))
    await reached.wait()

    moved = await _edit(gateway, project, endpoint, base_url=new_url)
    start_b = await connect.begin(
        project_id=project["project_id"],
        user_id=project["user_id"],
        endpoint_id=endpoint.id,
        server_url=new_url,
        scopes=["tools:call"],
    )
    attempt_b = await connect.claim(
        state=start_b.state, caller_user_id=project["user_id"]
    )
    completion_b = await connect.complete(
        attempt=attempt_b,
        code=local_mcp_oauth_provider.callback_params(state=start_b.state)["code"],
    )
    release.set()
    with pytest.raises(MCPOAuthAttemptCancelledError):
        await completing_a

    bound = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    assert bound.data.route.base_url == moved.data.route.base_url == new_url
    assert bound.secret_id == completion_b.secret_id
    assert (await _grant(connect, project, endpoint, new_url)).server == new_url
    assert await _status(connect, project, endpoint, start_a) == (
        MCPOAuthAttemptStatus.CANCELLED
    )


@pytest.mark.asyncio
async def test_cleanup_cannot_delete_a_grant_a_newer_attempt_binds(
    services, project, local_mcp_oauth_provider
):
    """An address edit pauses in its cleanup. A consent for the new address starts
    meanwhile. It waits for the edit, then completes and binds a grant that stays."""
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-cleanup-race"
    )
    new_url = f"{local_mcp_oauth_provider.server_url}v2"
    _start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    await connect.complete(attempt=attempt, code=code)

    reached, release = _pause_after(connect, "cancel_attempts")
    editing = asyncio.create_task(_edit(gateway, project, endpoint, base_url=new_url))
    await reached.wait()
    # The new consent starts while the cleanup is paused, and waits for it.
    beginning = asyncio.create_task(
        connect.begin(
            project_id=project["project_id"],
            user_id=project["user_id"],
            endpoint_id=endpoint.id,
            server_url=new_url,
            scopes=["tools:call"],
        )
    )
    await asyncio.sleep(0.3)
    assert not beginning.done()
    release.set()
    await editing
    start_b = await beginning
    attempt_b = await connect.claim(
        state=start_b.state, caller_user_id=project["user_id"]
    )
    completion_b = await connect.complete(
        attempt=attempt_b,
        code=local_mcp_oauth_provider.callback_params(state=start_b.state)["code"],
    )

    bound = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    assert bound.secret_id == completion_b.secret_id
    assert await _grant_ids(project, endpoint.id) == [completion_b.secret_id]
    assert (await _grant(connect, project, endpoint, new_url)).server == new_url


@pytest.mark.asyncio
async def test_a_client_change_during_the_exchange_binds_nothing(
    services, project, local_mcp_oauth_provider
):
    """A consent begun as the client Agenta chose must not finish once the person has
    entered their own client for the connection."""
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-client-change"
    )
    start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    reached, release = _pause_after(connect.client, "exchange_token")
    completing = asyncio.create_task(connect.complete(attempt=attempt, code=code))
    await reached.wait()

    await _edit(
        gateway,
        project,
        endpoint,
        oauth_config=MCPOAuthConfig(client_id="app-from-github"),
    )
    release.set()

    with pytest.raises(MCPOAuthAttemptCancelledError):
        await completing
    assert await _grant_ids(project, endpoint.id) == []
    assert await _status(connect, project, endpoint, start) == (
        MCPOAuthAttemptStatus.CANCELLED
    )


async def _api_key(connect, project, slug):
    return (
        await connect.vault_service.create_secret(
            project_id=project["project_id"],
            # Entered by the person who later puts it on the connection.
            user_id=project["user_id"],
            create_secret_dto=CreateSecretDTO(
                slug=slug,
                header=Header(name=slug),
                secret=SecretDTO(
                    kind=SecretKind.PROVIDER_KEY,
                    data=StandardProviderDTO(
                        kind=LLMStandardProviderKind.OPENAI,
                        provider=StandardProviderSettingsDTO(key="test-key-one"),
                    ),
                ),
            ),
        )
    ).id


@pytest.mark.asyncio
async def test_a_disconnect_behind_a_switch_to_an_api_key_keeps_the_key(
    services, project, local_mcp_oauth_provider
):
    """The disconnect was decided on the connection read before an edit moved it to an
    API key. It waits for the edit, reads the connection again, and changes nothing."""
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-disconnect-key"
    )
    _start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    await connect.complete(attempt=attempt, code=code)
    key = await _api_key(connect, project, "pg-disconnect-key-k")

    reached, release = _pause_after(connect, "cancel_attempts")
    editing = asyncio.create_task(
        _edit(
            gateway, project, endpoint, auth_mode=MCPAuthScheme.API_KEY, secret_id=key
        )
    )
    await reached.wait()
    disconnecting = asyncio.create_task(
        connect.disconnect(
            project_id=project["project_id"],
            user_id=project["user_id"],
            endpoint_id=endpoint.id,
        )
    )
    await asyncio.sleep(0.3)
    assert not disconnecting.done()
    release.set()
    await editing
    answered = await disconnecting

    final = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    assert answered.auth_mode == MCPAuthScheme.API_KEY
    assert (final.auth_mode, final.secret_id) == (MCPAuthScheme.API_KEY, key)


@pytest.mark.asyncio
async def test_a_bind_that_fails_records_a_failure_and_removes_the_grant(
    services, project, local_mcp_oauth_provider, monkeypatch
):
    connect, _gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-bind-fails"
    )
    start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )

    async def no_row(**_kwargs):
        return None

    monkeypatch.setattr(endpoints, "bind_endpoint_secret", no_row)

    with pytest.raises(MCPOAuthBindFailedError):
        await connect.complete(attempt=attempt, code=code)

    assert await _grant_ids(project, endpoint.id) == []
    assert await _status(connect, project, endpoint, start) == (
        MCPOAuthAttemptStatus.FAILED
    )


@pytest.mark.asyncio
async def test_a_disconnect_during_a_begin_leaves_nothing_to_bind(
    services, project, local_mcp_oauth_provider
):
    """Begin pauses in discovery. A disconnect waits for it, then cancels the attempt it
    recorded, so that consent never binds a grant."""
    connect, _gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-begin-disconnect"
    )
    reached, release = _pause_after(connect.client, "discover")
    beginning = asyncio.create_task(
        connect.begin(
            project_id=project["project_id"],
            user_id=project["user_id"],
            endpoint_id=endpoint.id,
            server_url=local_mcp_oauth_provider.server_url,
            scopes=["tools:call"],
        )
    )
    await reached.wait()
    disconnecting = asyncio.create_task(
        connect.disconnect(
            project_id=project["project_id"],
            user_id=project["user_id"],
            endpoint_id=endpoint.id,
        )
    )
    await asyncio.sleep(0.3)
    assert not disconnecting.done()
    release.set()
    start = await beginning
    await disconnecting

    with pytest.raises(MCPOAuthAttemptCancelledError):
        attempt = await connect.claim(
            state=start.state, caller_user_id=project["user_id"]
        )
        await connect.complete(
            attempt=attempt,
            code=local_mcp_oauth_provider.callback_params(state=start.state)["code"],
        )
    assert await _grant_ids(project, endpoint.id) == []


@pytest.mark.asyncio
async def test_a_reader_during_an_address_edit_never_sees_the_new_address_with_the_old_grant(
    services, project, local_mcp_oauth_provider, monkeypatch
):
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-edit-read"
    )
    _start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    completion = await connect.complete(attempt=attempt, code=code)

    reached, release = asyncio.Event(), asyncio.Event()
    original_check = endpoints_dao_module.check_secret_is_owned_by_project

    async def paused_check(*args, **kwargs):
        await original_check(*args, **kwargs)
        reached.set()
        await release.wait()

    monkeypatch.setattr(
        endpoints_dao_module, "check_secret_is_owned_by_project", paused_check
    )

    editing = asyncio.create_task(_edit(gateway, project, endpoint, base_url=_NEW_URL))
    await reached.wait()
    during = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    release.set()
    await editing
    after = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )

    # A relay reads the row as one of these two, never a mix. The grant is retired before
    # the address is written, so while the edit is in flight the row is the old address
    # with no grant: never the new address with the old grant.
    assert completion.secret_id is not None
    assert (during.data.route.base_url, during.secret_id) == (
        local_mcp_oauth_provider.server_url,
        None,
    )
    assert (after.data.route.base_url, after.secret_id) == (_NEW_URL, None)
    assert await _grant_ids(project, endpoint.id) == []


@pytest.mark.asyncio
async def test_a_switch_to_an_api_key_during_an_address_edits_cleanup_keeps_its_key(
    services, project, local_mcp_oauth_provider
):
    """Edit A moves the address and pauses in its cleanup. Edit B, switching the
    connection to an API key with the person's own secret, waits for A, and its secret
    is the one bound at the end."""
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-edit-race"
    )
    _start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    await connect.complete(attempt=attempt, code=code)
    key = (
        await connect.vault_service.create_secret(
            project_id=project["project_id"],
            user_id=project["user_id"],
            create_secret_dto=CreateSecretDTO(
                slug="pg-edit-race-key",
                header=Header(name="b-key"),
                secret=SecretDTO(
                    kind=SecretKind.PROVIDER_KEY,
                    data=StandardProviderDTO(
                        kind=LLMStandardProviderKind.OPENAI,
                        provider=StandardProviderSettingsDTO(key="test-key-one"),
                    ),
                ),
            ),
        )
    ).id

    reached, release = _pause_after(connect, "cancel_attempts")
    editing_a = asyncio.create_task(
        _edit(gateway, project, endpoint, base_url=_NEW_URL)
    )
    await reached.wait()
    editing_b = asyncio.create_task(
        _edit(
            gateway,
            project,
            endpoint,
            auth_mode=MCPAuthScheme.API_KEY,
            secret_id=key,
        )
    )
    await asyncio.sleep(0.3)
    assert not editing_b.done()
    release.set()
    await editing_a
    await editing_b

    final = await endpoints.fetch_endpoint(
        project_id=project["project_id"], endpoint_id=endpoint.id
    )
    assert final.auth_mode == MCPAuthScheme.API_KEY
    assert final.secret_id == key
    assert await _grant_ids(project, endpoint.id) == []


@pytest.mark.asyncio
async def test_two_workers_renewing_one_grant_spend_its_refresh_token_once(
    services, project, local_mcp_oauth_provider
):
    """Two API workers share the database and nothing else, so only the connection's
    Postgres lock can stop the second from presenting a refresh token the first has
    already rotated, which a rotating server refuses."""
    connect, _gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-two-workers"
    )
    _start, attempt, code = await _claimed(
        connect, project, local_mcp_oauth_provider, endpoint
    )
    await connect.complete(attempt=attempt, code=code)
    issued = await _grant(
        connect, project, endpoint, local_mcp_oauth_provider.server_url
    )
    await SecretsTokenStorage(
        vault_service=connect.vault_service,
        project_id=project["project_id"],
        server_url=local_mcp_oauth_provider.server_url,
        endpoint_id=endpoint.id,
        authorization_server=issued.issuer,
    ).write_tokens(
        OAuthToken(
            access_token=issued.access_token,
            token_type="Bearer",
            expires_in=-3600,
            refresh_token=issued.refresh_token,
        )
    )

    async def slow(request: httpx.Request) -> httpx.Response:
        # The exchange takes time, as a real one does, so the other worker runs while it
        # is in flight.
        await asyncio.sleep(0.05)
        return local_mcp_oauth_provider._handle(request)  # noqa: SLF001 - the fixture

    def worker() -> MCPOAuthConnectService:
        return MCPOAuthConnectService(
            vault_service=VaultService(secrets_dao=SecretsDAO()),
            client=MCPOAuthClient(transport=httpx.MockTransport(slow)),
            api_url="https://api.oauth.local",
            attempts_dao=MCPOAuthAttemptsDAO(),
            endpoints_dao=MCPEndpointsDAO(engine=get_transactions_engine()),
            resolve=lambda _hostname: ["10.0.0.1"],
        )

    requests_before = local_mcp_oauth_provider.token_requests
    await asyncio.gather(
        *(
            worker().refresh_grant(
                project_id=project["project_id"],
                endpoint_id=endpoint.id,
                server_url=local_mcp_oauth_provider.server_url,
            )
            for _ in range(2)
        )
    )

    assert local_mcp_oauth_provider.token_requests == requests_before + 1
    renewed = await _grant(
        connect, project, endpoint, local_mcp_oauth_provider.server_url
    )
    assert renewed.access_token != issued.access_token


# --- people's own sign-ins, against the real vault and secrets table ---------------- #


async def _person(organization_id=None) -> tuple:
    """A user row, and an organization of their own when none is given, for the user
    foreign key of a person's sign-in."""
    user_id = uuid4()
    async with get_transactions_engine().session() as session:
        await session.execute(
            text(
                "INSERT INTO users (id, uid, username, email) "
                "VALUES (:id, :uid, :username, :email)"
            ),
            {
                "id": user_id,
                "uid": str(user_id),
                "username": "mcp-sign-in-test",
                "email": f"mcp-sign-in-{user_id.hex[:8]}@example.com",
            },
        )
        if organization_id is None:
            organization_id = uuid4()
            await session.execute(
                text(
                    "INSERT INTO organizations (id, name, owner_id) "
                    "VALUES (:id, :name, :owner_id)"
                ),
                {"id": organization_id, "name": "other-org", "owner_id": user_id},
            )
        await session.commit()
    return organization_id, user_id


async def _put_sign_in(vault, *, organization_id, user_id, slug, kind):
    if kind == SecretKind.OAUTH_GRANT:
        data = OAuthGrantDTO(
            grant=OAuthGrantSettingsDTO(
                server="https://mcp.example.test/", access_token="a", scopes=[]
            )
        )
    else:
        data = CustomSecretDTO(
            secret=CustomSecretSettingsDTO(format=CustomSecretFormat.TEXT, content="t")
        )
    await vault.put_personal_secret(
        organization_id=organization_id,
        user_id=user_id,
        create_secret_dto=CreateSecretDTO(
            slug=slug,
            header=Header(name="sign-in"),
            secret=SecretDTO(kind=kind, data=data),
        ),
    )


async def _person_rows(*slugs):
    async with get_transactions_engine().session() as session:
        rows = await session.execute(
            text(
                "SELECT organization_id, user_id, slug FROM secrets "
                "WHERE user_id IS NOT NULL AND slug = ANY(:slugs)"
            ),
            {"slugs": list(slugs)},
        )
        return {(row[0], row[1], row[2]) for row in rows}


@pytest.mark.asyncio
async def test_deleting_a_server_deletes_every_persons_sign_in_and_nothing_else(
    services, project, local_mcp_oauth_provider
):
    connect, gateway, endpoints = services
    vault = connect.vault_service
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-person-delete"
    )
    other_endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-person-keep"
    )
    organization_id = project["organization_id"]
    _, ana = await _person(organization_id)
    _, ben = await _person(organization_id)
    elsewhere, cyd = await _person()
    for user_id in (ana, ben):
        await _put_sign_in(
            vault,
            organization_id=organization_id,
            user_id=user_id,
            slug=grant_slug(endpoint.id),
            kind=SecretKind.OAUTH_GRANT,
        )
        await _put_sign_in(
            vault,
            organization_id=organization_id,
            user_id=user_id,
            slug=token_slug(endpoint.id),
            kind=SecretKind.MCP_TOKEN,
        )
    # Kept: the same slug in another organization, and another server's sign-in.
    await _put_sign_in(
        vault,
        organization_id=elsewhere,
        user_id=cyd,
        slug=grant_slug(endpoint.id),
        kind=SecretKind.OAUTH_GRANT,
    )
    await _put_sign_in(
        vault,
        organization_id=organization_id,
        user_id=ana,
        slug=grant_slug(other_endpoint.id),
        kind=SecretKind.OAUTH_GRANT,
    )

    assert await gateway.delete_endpoint(
        organization_id=organization_id,
        project_id=project["project_id"],
        endpoint_id=endpoint.id,
    )

    assert await _person_rows(
        grant_slug(endpoint.id),
        token_slug(endpoint.id),
        grant_slug(other_endpoint.id),
    ) == {
        (elsewhere, cyd, grant_slug(endpoint.id)),
        (organization_id, ana, grant_slug(other_endpoint.id)),
    }


@pytest.mark.asyncio
async def test_a_sheet_leaving_a_pending_server_a_person_signed_in_to_keeps_it(
    services, project, local_mcp_oauth_provider
):
    """Only me: the person's own grant binds nothing to the pending row, and the sheet
    may leave before it hears that the sign-in finished. Its pending delete is refused,
    and the server and the grant stay. Another organization's grant at the same slug
    does not count."""
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-person-pending"
    )
    organization_id = project["organization_id"]
    elsewhere, cyd = await _person()
    await _put_sign_in(
        connect.vault_service,
        organization_id=elsewhere,
        user_id=cyd,
        slug=grant_slug(endpoint.id),
        kind=SecretKind.OAUTH_GRANT,
    )
    assert not await connect.has_personal_sign_ins(
        organization_id=organization_id, slugs=[grant_slug(endpoint.id)]
    )

    _, ana = await _person(organization_id)
    await _put_sign_in(
        connect.vault_service,
        organization_id=organization_id,
        user_id=ana,
        slug=grant_slug(endpoint.id),
        kind=SecretKind.OAUTH_GRANT,
    )

    with pytest.raises(MCPConnectionChangedError):
        await gateway.delete_endpoint(
            organization_id=organization_id,
            project_id=project["project_id"],
            endpoint_id=endpoint.id,
            pending_auth_mode=MCPAuthScheme.OAUTH,
        )

    assert (organization_id, ana, grant_slug(endpoint.id)) in await _person_rows(
        grant_slug(endpoint.id)
    )


@pytest.mark.asyncio
async def test_an_address_edit_deletes_every_persons_grant_to_the_old_address(
    services, project, local_mcp_oauth_provider
):
    connect, gateway, endpoints = services
    endpoint = await _connection(
        endpoints, project, local_mcp_oauth_provider, "pg-person-move"
    )
    organization_id = project["organization_id"]
    _, ana = await _person(organization_id)
    await _put_sign_in(
        connect.vault_service,
        organization_id=organization_id,
        user_id=ana,
        slug=grant_slug(endpoint.id),
        kind=SecretKind.OAUTH_GRANT,
    )

    await _edit(gateway, project, endpoint, base_url=_NEW_URL)

    assert await _person_rows(grant_slug(endpoint.id)) == set()
