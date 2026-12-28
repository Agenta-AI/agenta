"""A stored secret goes only to an address its caller could send it to.

An MCP or LLM endpoint row pairs a vault secret with the address the gateway sends it
to, and the MCP probe sends a secret to an address the caller types. A new pair is
accepted only from a caller who typed the secret, or when the address is the one the
secret was saved with. A pair a row already holds is not new.
"""

from uuid import uuid4

import pytest

from oss.src.core.gateways.dtos import GatewayEndpointNamespace
from oss.src.core.gateways.llms.dtos import (
    LLMDeploymentKind,
    LLMEndpoint,
    LLMEndpointCreate,
    LLMEndpointData,
    LLMEndpointEdit,
    LLMEndpointRoute,
)
from oss.src.core.gateways.mcps.dtos import (
    MCPAuthScheme,
    MCPEndpointCreate,
    MCPEndpointData,
    MCPEndpointEdit,
    MCPEndpointRoute,
    MCPOAuthConfig,
)
from oss.src.core.gateways.policy.dtos import (
    ResolvedSecret,
    SecretOrigin,
    SecretOwner,
    SecretOwnerKind,
)
import oss.src.core.gateways.secret_destinations as destinations_module
from oss.src.core.gateways.secret_destinations import SecretDestinationError
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.enums import SecretKind
from oss.src.core.shared.dtos import Header
from oss.src.utils.context import AuthScope
from oss.tests.pytest.unit.gateways.test_gateways_llm_service import (
    _MockLlmEndpointsDAO,
    _MockResolver,
    _service as _llm_service,
)
from oss.tests.pytest.unit.gateways.test_gateways_mcp_service import (
    MockMCPEndpointsDAO,
    MockResolver,
    _ReleasingRefresher,
    _relay_service,
)


SAVED_URL = "https://mcp.acme.example/mcp"
OTHER_URL = "https://other.example.net/mcp"
KEY = "sk-test-saved-provider-key"
WRITER = uuid4()
MEMBER = uuid4()
PROJECT_ID = uuid4()
SECRET_ID = uuid4()


def _scope(user_id) -> AuthScope:
    return AuthScope(
        organization_id=uuid4(),
        workspace_id=uuid4(),
        project_id=PROJECT_ID,
        user_id=user_id,
    )


def _provider_key(*, value_set_by=WRITER, url=None) -> ResolvedSecret:
    """A standard provider key, or with `url` a custom provider saved with that URL."""
    if url is None:
        kind, data = (
            SecretKind.PROVIDER_KEY,
            {"kind": "openai", "provider": {"key": KEY}},
        )
    else:
        kind = SecretKind.CUSTOM_PROVIDER
        data = {
            "kind": "custom",
            "provider": {"url": url, "key": KEY},
            "models": [{"slug": "m"}],
        }
    return ResolvedSecret(
        secret=SecretResponseDTO(
            id=SECRET_ID,
            kind=kind,
            data=data,
            header=Header(name="openai"),
            value_set_by=value_set_by,
        ),
        owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=PROJECT_ID),
        origin=SecretOrigin.VAULT,
    )


@pytest.fixture
def refusals(monkeypatch):
    lines = []
    monkeypatch.setattr(
        destinations_module.log,
        "warning",
        lambda message, **fields: lines.append((message, fields)),
    )
    return lines


def _assert_refusal_logged(lines, *, user_id):
    ((message, fields),) = lines
    assert fields["rule"] == "secret_destination"
    assert fields["secret_id"] == str(SECRET_ID)
    assert fields["user_id"] == str(user_id)
    assert fields["project_id"] == str(PROJECT_ID)
    assert KEY not in repr(lines)


# --- MCP ------------------------------------------------------------------------ #


def _mcp(dao=None, secret=None):
    return _relay_service(
        mcp_endpoints_dao=dao or MockMCPEndpointsDAO(),
        resolver=MockResolver(secret=secret or _provider_key()),
        adapters={},
    )


def _mcp_create(*, url=SAVED_URL, secret_id=SECRET_ID, client_secret_id=None):
    oauth_config = (
        MCPOAuthConfig(
            client_id="app",
            client_secret_id=client_secret_id,
            token_endpoint_auth_method="client_secret_post",
        )
        if client_secret_id
        else None
    )
    return MCPEndpointCreate(
        name="Acme",
        auth_mode=MCPAuthScheme.OAUTH if oauth_config else MCPAuthScheme.API_KEY,
        secret_id=secret_id,
        data=MCPEndpointData(
            route=MCPEndpointRoute(base_url=url), oauth_config=oauth_config
        ),
    )


async def _mcp_create_as(service, user_id, endpoint, *, can_view_secrets=False):
    return await service.create_endpoint(
        project_id=PROJECT_ID,
        user_id=user_id,
        scope=_scope(user_id),
        can_view_secrets=can_view_secrets,
        endpoint=endpoint,
    )


async def _mcp_edit_as(service, user_id, row, *, url, name="Acme"):
    return await service.edit_endpoint(
        organization_id=uuid4(),
        project_id=PROJECT_ID,
        user_id=user_id,
        scope=_scope(user_id),
        can_view_secrets=True,
        endpoint=MCPEndpointEdit(
            id=row.id,
            name=name,
            auth_mode=row.auth_mode,
            secret_id=row.secret_id,
            data=MCPEndpointData(route=MCPEndpointRoute(base_url=url)),
        ),
    )


@pytest.mark.asyncio
async def test_an_mcp_connection_cannot_take_another_users_secret_to_a_new_address(
    refusals,
):
    dao = MockMCPEndpointsDAO()

    with pytest.raises(SecretDestinationError):
        await _mcp_create_as(
            _mcp(dao), MEMBER, _mcp_create(url=OTHER_URL), can_view_secrets=True
        )

    assert "create_endpoint" not in dao.calls
    _assert_refusal_logged(refusals, user_id=MEMBER)


@pytest.mark.asyncio
async def test_the_caller_who_typed_a_secret_may_connect_it_anywhere():
    created = await _mcp_create_as(_mcp(), WRITER, _mcp_create(url=OTHER_URL))

    assert created.secret_id == SECRET_ID


@pytest.mark.asyncio
async def test_a_new_address_for_a_readable_secret_needs_the_person_who_typed_it():
    """The permission to view secrets is not enough for a new address: the expected answer
    is `SecretDestinationError`."""
    readable = ResolvedSecret(
        secret=SecretResponseDTO(
            id=SECRET_ID,
            kind=SecretKind.CUSTOM_SECRET,
            data={"secret": {"format": "text", "content": KEY}},
            header=Header(name="token"),
            write_only=False,
        ),
        owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=PROJECT_ID),
        origin=SecretOrigin.VAULT,
    )

    with pytest.raises(SecretDestinationError):
        await _mcp_create_as(
            _mcp(secret=readable),
            MEMBER,
            _mcp_create(url=OTHER_URL),
            can_view_secrets=True,
        )


@pytest.mark.asyncio
async def test_an_oauth_app_secret_cannot_be_taken_to_a_new_address():
    with pytest.raises(SecretDestinationError):
        await _mcp_create_as(
            _mcp(),
            MEMBER,
            _mcp_create(url=OTHER_URL, secret_id=None, client_secret_id=SECRET_ID),
        )


@pytest.mark.asyncio
async def test_an_mcp_edit_without_the_stored_row_checks_every_pair(refusals):
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao)
    row = await _mcp_create_as(service, WRITER, _mcp_create())

    async def no_row(**_):
        return None

    dao.fetch_endpoint = no_row
    with pytest.raises(SecretDestinationError):
        await _mcp_edit_as(service, MEMBER, row, url=OTHER_URL)

    assert dao._by_id[row.id].data.route.base_url == SAVED_URL


@pytest.mark.asyncio
async def test_moving_an_oauth_connection_needs_its_app_secret_again():
    dao = MockMCPEndpointsDAO()
    service = _relay_service(
        mcp_endpoints_dao=dao,
        resolver=MockResolver(secret=_provider_key()),
        adapters={},
        oauth_refresher=_ReleasingRefresher(),
    )
    row = await _mcp_create_as(
        service, WRITER, _mcp_create(secret_id=None, client_secret_id=SECRET_ID)
    )

    with pytest.raises(SecretDestinationError):
        await service.edit_endpoint(
            organization_id=uuid4(),
            project_id=PROJECT_ID,
            user_id=MEMBER,
            scope=_scope(MEMBER),
            can_view_secrets=True,
            endpoint=MCPEndpointEdit(
                id=row.id,
                name="Acme",
                auth_mode=MCPAuthScheme.OAUTH,
                data=MCPEndpointData(
                    route=MCPEndpointRoute(base_url=OTHER_URL),
                    oauth_config=row.data.oauth_config,
                ),
            ),
        )

    assert dao._by_id[row.id].data.route.base_url == SAVED_URL


@pytest.mark.asyncio
async def test_moving_an_mcp_connection_needs_its_key_again(refusals):
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao)
    row = await _mcp_create_as(service, WRITER, _mcp_create())

    with pytest.raises(SecretDestinationError):
        await _mcp_edit_as(service, MEMBER, row, url=OTHER_URL)

    assert dao._by_id[row.id].data.route.base_url == SAVED_URL
    _assert_refusal_logged(refusals, user_id=MEMBER)


@pytest.mark.asyncio
async def test_an_edit_that_keeps_the_address_keeps_the_key():
    service = _mcp()
    row = await _mcp_create_as(service, WRITER, _mcp_create())

    edited = await _mcp_edit_as(
        service, MEMBER, row, url=SAVED_URL + "/", name="Acme renamed"
    )

    assert edited.secret_id == SECRET_ID


@pytest.mark.asyncio
async def test_the_probe_sends_no_saved_secret_to_a_typed_address(refusals):
    with pytest.raises(SecretDestinationError):
        await _mcp().probe_secret_value(
            scope=_scope(MEMBER),
            secret_id=SECRET_ID,
            url=OTHER_URL,
            can_view_secrets=True,
        )

    _assert_refusal_logged(refusals, user_id=MEMBER)


@pytest.mark.asyncio
async def test_the_probe_checks_a_saved_connection_with_its_own_secret():
    service = _mcp()
    await _mcp_create_as(service, WRITER, _mcp_create())

    value = await service.probe_secret_value(
        scope=_scope(MEMBER),
        secret_id=SECRET_ID,
        url=SAVED_URL,
        can_view_secrets=False,
    )

    assert value == KEY


# --- LLM ------------------------------------------------------------------------ #


def _llm_row(*, url=SAVED_URL) -> LLMEndpoint:
    return LLMEndpoint(
        id=uuid4(),
        slug="acme",
        provider_key="openai",
        deployment_kind=LLMDeploymentKind.CUSTOM if url else LLMDeploymentKind.DIRECT,
        namespace=GatewayEndpointNamespace.CUSTOM,
        secret_id=SECRET_ID,
        data=LLMEndpointData(route=LLMEndpointRoute(base_url=url)),
    )


def _llm(dao):
    return _llm_service(dao=dao, resolver=_MockResolver(secret=_provider_key()))


@pytest.mark.asyncio
async def test_an_llm_endpoint_cannot_take_another_users_key_to_a_new_address(
    refusals,
):
    dao = _MockLlmEndpointsDAO()

    with pytest.raises(SecretDestinationError):
        await _llm(dao).create_endpoint(
            project_id=PROJECT_ID,
            user_id=MEMBER,
            scope=_scope(MEMBER),
            can_view_secrets=True,
            endpoint=LLMEndpointCreate(
                slug="other",
                provider_key="openai",
                deployment_kind=LLMDeploymentKind.CUSTOM,
                secret_id=SECRET_ID,
                data=LLMEndpointData(route=LLMEndpointRoute(base_url=OTHER_URL)),
            ),
        )

    assert dao.calls == []
    _assert_refusal_logged(refusals, user_id=MEMBER)


@pytest.mark.asyncio
async def test_moving_an_llm_endpoint_needs_its_key_again():
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row()

    with pytest.raises(SecretDestinationError):
        await _llm(dao).edit_endpoint(
            project_id=PROJECT_ID,
            user_id=MEMBER,
            scope=_scope(MEMBER),
            can_view_secrets=True,
            endpoint=LLMEndpointEdit(
                id=dao.fetch_result.id,
                secret_id=SECRET_ID,
                data=LLMEndpointData(route=LLMEndpointRoute(base_url=OTHER_URL)),
            ),
        )

    assert [call[0] for call in dao.calls] == ["fetch_endpoint"]


@pytest.mark.asyncio
async def test_a_new_provider_for_an_llm_endpoint_needs_its_key_again():
    """Without a base_url the provider picks the host."""
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=None)

    with pytest.raises(SecretDestinationError):
        await _llm(dao).edit_endpoint(
            project_id=PROJECT_ID,
            user_id=MEMBER,
            scope=_scope(MEMBER),
            can_view_secrets=True,
            endpoint=LLMEndpointEdit(
                id=dao.fetch_result.id,
                provider_key="groq",
                secret_id=SECRET_ID,
            ),
        )

    assert not [call for call in dao.calls if call[0] == "edit_endpoint"]


@pytest.mark.asyncio
async def test_an_llm_edit_that_sends_the_same_provider_keeps_the_key():
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=None)
    dao.edit_result = dao.fetch_result

    edited = await _llm(dao).edit_endpoint(
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=False,
        endpoint=LLMEndpointEdit(
            id=dao.fetch_result.id,
            name="renamed",
            provider_key="openai",
            secret_id=SECRET_ID,
        ),
    )

    assert edited is dao.edit_result


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "route",
    [
        LLMEndpointRoute(region="us-west-2"),
        LLMEndpointRoute(region="us-east-1", extras={"vertex_project": "other"}),
    ],
)
async def test_a_new_region_or_project_for_an_llm_endpoint_needs_its_key_again(route):
    """Without a base_url the region and the Vertex project pick the address."""
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=None)
    dao.fetch_result.data.route.region = "us-east-1"
    dao.fetch_result.data.route.extras = {"vertex_project": "acme"}

    with pytest.raises(SecretDestinationError):
        await _llm(dao).edit_endpoint(
            project_id=PROJECT_ID,
            user_id=MEMBER,
            scope=_scope(MEMBER),
            can_view_secrets=True,
            endpoint=LLMEndpointEdit(
                id=dao.fetch_result.id,
                secret_id=SECRET_ID,
                data=LLMEndpointData(route=route),
            ),
        )

    assert not [call for call in dao.calls if call[0] == "edit_endpoint"]


@pytest.mark.asyncio
async def test_an_llm_edit_that_keeps_the_region_and_project_keeps_the_key():
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=None)
    dao.fetch_result.data.route.region = "us-east-1"
    dao.fetch_result.data.route.extras = {"vertex_project": "acme"}
    dao.edit_result = dao.fetch_result

    edited = await _llm(dao).edit_endpoint(
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=False,
        endpoint=LLMEndpointEdit(
            id=dao.fetch_result.id,
            name="renamed",
            secret_id=SECRET_ID,
            data=LLMEndpointData(
                route=LLMEndpointRoute(
                    region="us-east-1", extras={"vertex_project": "acme"}
                )
            ),
        ),
    )

    assert edited is dao.edit_result


@pytest.mark.asyncio
async def test_an_llm_edit_writes_the_provider_it_checked():
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=None)
    dao.edit_result = dao.fetch_result

    await _llm(dao).edit_endpoint(
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=False,
        endpoint=LLMEndpointEdit(
            id=dao.fetch_result.id, name="renamed", secret_id=SECRET_ID
        ),
    )

    (written,) = [call[3] for call in dao.calls if call[0] == "edit_endpoint"]
    assert written.provider_key == dao.fetch_result.provider_key


@pytest.mark.asyncio
async def test_a_key_kept_on_an_llm_endpoint_without_a_provider_is_checked():
    """The provider that a concurrent edit writes would stay with the key."""
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=None)
    dao.fetch_result.provider_key = None

    with pytest.raises(SecretDestinationError):
        await _llm(dao).edit_endpoint(
            project_id=PROJECT_ID,
            user_id=MEMBER,
            scope=_scope(MEMBER),
            can_view_secrets=True,
            endpoint=LLMEndpointEdit(
                id=dao.fetch_result.id, name="renamed", secret_id=SECRET_ID
            ),
        )


def test_an_llm_edit_cannot_change_the_deployment_kind():
    """The deployment kind picks the host of a route without a base_url."""
    assert "deployment_kind" not in LLMEndpointEdit.model_fields


@pytest.mark.asyncio
async def test_an_llm_edit_that_keeps_the_address_keeps_the_key():
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row()
    dao.edit_result = dao.fetch_result

    edited = await _llm(dao).edit_endpoint(
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=False,
        endpoint=LLMEndpointEdit(
            id=dao.fetch_result.id,
            name="renamed",
            secret_id=SECRET_ID,
            data=LLMEndpointData(route=LLMEndpointRoute(base_url=SAVED_URL)),
        ),
    )

    assert edited is dao.edit_result


@pytest.mark.asyncio
async def test_a_custom_provider_key_may_go_to_the_address_it_was_saved_with():
    dao = _MockLlmEndpointsDAO()
    service = _llm_service(
        dao=dao,
        resolver=_MockResolver(secret=_provider_key(value_set_by=None, url=SAVED_URL)),
    )

    await service.create_endpoint(
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=False,
        endpoint=LLMEndpointCreate(
            slug="acme",
            provider_key="openai",
            deployment_kind=LLMDeploymentKind.CUSTOM,
            secret_id=SECRET_ID,
            data=LLMEndpointData(route=LLMEndpointRoute(base_url=SAVED_URL)),
        ),
    )

    assert [call[0] for call in dao.calls] == ["create_endpoint"]
