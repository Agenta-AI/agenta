"""A saved connection sends its secret only while the person who saved it may.

An endpoint row records who approved each (secret, address) pair. When someone else
types a new value into the secret later, the gateway does not send that value to an
address the approver chose for the earlier one.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from oss.src.core.gateways.dtos import GatewayEndpointNamespace, GatewaySecretBinding
from oss.src.core.gateways.llms.dtos import LLMEndpointCreate, LLMEndpointEdit
from oss.src.core.gateways.llms.service import LLMGatewayService
from oss.src.core.gateways.mcps.dtos import (
    MCPAuthScheme,
    MCPEndpointData,
    MCPEndpointEdit,
    MCPEndpointRoute,
    MCPOAuthConfig,
)
from oss.src.core.gateways.mcps.oauth.service import MCPOAuthConnectService
from oss.src.core.gateways.mcps.service import _ResolvedTarget
from oss.src.core.gateways.policy.dtos import (
    BoundSecretDestination,
    BoundSecretRef,
    GatewayPlane,
    ResolvedSecret,
    SecretOrigin,
    SecretOwner,
    SecretOwnerKind,
)
import oss.src.core.gateways.secret_destinations as destinations_module
from oss.src.core.gateways.policy.resolution import SecretsResolver
from oss.src.core.gateways.policy.types import SecretInvalidError
from oss.src.core.gateways.secret_destinations import (
    SecretDestinationError,
    value_fingerprint,
)
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.enums import SecretKind
from oss.src.core.shared.dtos import Header
from oss.tests.pytest.unit.gateways.test_gateways_mcp_service import (
    MockMCPEndpointsDAO,
)
from oss.tests.pytest.unit.gateways.test_gateways_secret_destinations import (
    KEY,
    MEMBER,
    OTHER_URL,
    PROJECT_ID,
    SAVED_URL,
    SECRET_ID,
    WRITER,
    _llm,
    _llm_row,
    _mcp,
    _mcp_create,
    _mcp_create_as,
    _provider_key,
    _scope,
)
from oss.tests.pytest.unit.gateways.test_gateways_llm_service import (
    _MockLlmEndpointsDAO,
)

ADMIN = uuid4()


def _custom_secret(
    *, value_set_by, write_only=True, url=None, content=KEY
) -> SecretResponseDTO:
    if url is not None:
        return SecretResponseDTO(
            id=SECRET_ID,
            kind=SecretKind.CUSTOM_PROVIDER,
            data={
                "kind": "custom",
                "provider": {"url": url, "key": KEY},
                "models": [{"slug": "m"}],
            },
            header=Header(name="custom"),
            value_set_by=value_set_by,
        )
    return SecretResponseDTO(
        id=SECRET_ID,
        kind=SecretKind.CUSTOM_SECRET,
        data={"secret": {"format": "text", "content": content}},
        header=Header(name="token"),
        write_only=write_only,
        value_set_by=value_set_by,
    )


def _resolver(secret: SecretResponseDTO) -> SecretsResolver:
    vault = SimpleNamespace(get_secret_by_id=AsyncMock(return_value=secret))
    return SecretsResolver(vault_service=vault, plane=GatewayPlane.MCP)


@pytest.fixture
def send_refusals(monkeypatch):
    lines = []
    monkeypatch.setattr(
        destinations_module.log,
        "warning",
        lambda message, **fields: lines.append((message, fields)),
    )
    return lines


# --- the resolver checks the approver when it sends ---------------------------- #


@pytest.mark.asyncio
async def test_a_value_typed_by_someone_else_is_not_sent_where_the_approver_chose(
    send_refusals,
):
    resolver = _resolver(_custom_secret(value_set_by=ADMIN))

    with pytest.raises(SecretInvalidError):
        await resolver.resolve(
            scope=_scope(MEMBER),
            ref=BoundSecretRef(
                secret_id=SECRET_ID,
                destination=BoundSecretDestination(url=OTHER_URL, by=MEMBER),
            ),
        )

    ((_, fields),) = send_refusals
    assert fields["rule"] == "secret_destination_at_send"
    assert fields["secret_id"] == str(SECRET_ID)
    assert fields["approved_by"] == str(MEMBER)
    assert KEY not in repr(send_refusals)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "secret, destination",
    [
        # The approver typed the current value.
        (
            _custom_secret(value_set_by=MEMBER),
            BoundSecretDestination(url=OTHER_URL, by=MEMBER),
        ),
        # Anyone may read the value, and it is the value the approver saw.
        (
            _custom_secret(value_set_by=ADMIN, write_only=False),
            BoundSecretDestination(
                url=OTHER_URL,
                by=MEMBER,
                value_id=value_fingerprint(
                    _custom_secret(value_set_by=ADMIN, write_only=False)
                ),
            ),
        ),
        # The address the secret was saved with.
        (
            _custom_secret(value_set_by=ADMIN, url=SAVED_URL),
            BoundSecretDestination(url=SAVED_URL, by=MEMBER),
        ),
        # A row saved before bindings.
        (_custom_secret(value_set_by=ADMIN), None),
    ],
)
async def test_the_resolver_sends_where_the_approver_may(secret, destination):
    resolved = await _resolver(secret).resolve(
        scope=_scope(MEMBER),
        ref=BoundSecretRef(secret_id=SECRET_ID, destination=destination),
    )

    assert resolved.secret.id == SECRET_ID


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "approved_by, current_by",
    [
        # Someone else typed the current value.
        (ADMIN, WRITER),
        # The same person typed a new value.
        (ADMIN, ADMIN),
        # Nobody is recorded as the writer of either value.
        (None, None),
    ],
)
async def test_a_readable_value_changed_after_the_approval_is_not_sent(
    send_refusals, approved_by, current_by
):
    """The approver could read the earlier value; the current one came later."""
    seen = _custom_secret(value_set_by=approved_by, write_only=False)
    current = _custom_secret(
        value_set_by=current_by, write_only=False, content="a-new-value-0000"
    )

    with pytest.raises(SecretInvalidError):
        await _resolver(current).resolve(
            scope=_scope(MEMBER),
            ref=BoundSecretRef(
                secret_id=SECRET_ID,
                destination=BoundSecretDestination(
                    url=OTHER_URL, by=MEMBER, value_id=value_fingerprint(seen)
                ),
            ),
        )


def test_a_value_fingerprint_depends_on_the_value_and_the_server_key(monkeypatch):
    secret = _custom_secret(value_set_by=None, write_only=False)
    first = value_fingerprint(secret)

    assert KEY not in first
    assert first == value_fingerprint(secret.model_copy())
    assert first != value_fingerprint(
        _custom_secret(value_set_by=None, write_only=False, content="other-0000")
    )
    monkeypatch.setattr(destinations_module.env.agenta, "crypt_key", "another-key")
    assert first != value_fingerprint(secret)


# --- the services record and pass the binding ---------------------------------- #


class _RecordingResolver:
    def __init__(self, secret):
        self.secret = secret
        self.refs = []

    async def resolve(self, *, scope, ref):
        self.refs.append(ref)
        return self.secret

    async def available_provider_keys(self, *, scope):
        return set()


@pytest.mark.asyncio
async def test_an_mcp_create_records_its_approver_and_ignores_a_sent_binding():
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao, secret=_provider_key(value_set_by=MEMBER))
    create = _mcp_create(url=OTHER_URL)
    create.data.secret_bindings = {SECRET_ID: GatewaySecretBinding(by=ADMIN)}

    row = await _mcp_create_as(service, MEMBER, create)

    # A write-only value is sent only by its writer, so no fingerprint is kept.
    assert dao._by_id[row.id].data.secret_bindings == {
        SECRET_ID: GatewaySecretBinding(by=MEMBER, value_id=None)
    }


@pytest.mark.asyncio
async def test_an_mcp_create_with_a_readable_secret_records_its_fingerprint():
    dao = MockMCPEndpointsDAO()
    secret = _custom_secret(value_set_by=ADMIN, write_only=False)
    service = _mcp(
        dao=dao,
        secret=ResolvedSecret(
            secret=secret,
            owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=PROJECT_ID),
            origin=SecretOrigin.VAULT,
        ),
    )

    # The member may read the value, so they may bind it.
    row = await _mcp_create_as(
        service, MEMBER, _mcp_create(url=OTHER_URL), can_view_secrets=True
    )

    assert dao._by_id[row.id].data.secret_bindings == {
        SECRET_ID: GatewaySecretBinding(by=MEMBER, value_id=value_fingerprint(secret))
    }


@pytest.mark.asyncio
async def test_an_mcp_relay_sends_the_key_with_its_binding():
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao, secret=_provider_key(value_set_by=MEMBER))
    row = await _mcp_create_as(service, MEMBER, _mcp_create(url=OTHER_URL))
    resolver = _RecordingResolver(_provider_key(value_set_by=MEMBER))
    service.resolver = resolver

    await service._resolve_auth(
        scope=_scope(MEMBER),
        target=_ResolvedTarget(
            namespace=GatewayEndpointNamespace.CUSTOM,
            name=row.slug,
            endpoint=dao._by_id[row.id],
        ),
    )

    (ref,) = resolver.refs
    assert (ref.destination.url, ref.destination.by) == (OTHER_URL, MEMBER)
    assert ref.destination.value_id is None


@pytest.mark.asyncio
async def test_an_oauth_mode_row_sends_a_bound_secret_with_its_binding():
    """A row in OAuth mode can name a secret a person bound, not only a grant."""
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao, secret=_provider_key(value_set_by=MEMBER))
    row = await _mcp_create_as(service, MEMBER, _mcp_create(url=OTHER_URL))
    stored = dao._by_id[row.id]
    stored.auth_mode = MCPAuthScheme.OAUTH
    resolver = _RecordingResolver(_provider_key(value_set_by=MEMBER))
    service.resolver = resolver
    service._renewed = _return_secret

    await service._resolve_auth(
        scope=_scope(MEMBER),
        target=_ResolvedTarget(
            namespace=GatewayEndpointNamespace.CUSTOM, name=row.slug, endpoint=stored
        ),
    )

    (ref,) = resolver.refs
    assert (ref.destination.url, ref.destination.by) == (OTHER_URL, MEMBER)
    assert ref.destination.value_id is None


async def _return_secret(*, secret, **_):
    return secret


@pytest.mark.asyncio
async def test_an_edit_by_someone_who_may_not_send_keeps_the_approver():
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao, secret=_provider_key(value_set_by=WRITER))
    row = await _mcp_create_as(service, WRITER, _mcp_create(url=OTHER_URL))

    await service.edit_endpoint(
        organization_id=uuid4(),
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=True,
        endpoint=MCPEndpointEdit(
            id=row.id,
            name="Renamed",
            auth_mode=row.auth_mode,
            secret_id=row.secret_id,
            data=MCPEndpointData(route=MCPEndpointRoute(base_url=OTHER_URL)),
        ),
    )

    (binding,) = dao._by_id[row.id].data.secret_bindings.values()
    assert (binding.by, binding.value_id) == (WRITER, None)
    assert list(dao._by_id[row.id].data.secret_bindings) == [SECRET_ID]


@pytest.mark.asyncio
async def test_a_probe_does_not_reuse_a_binding_whose_approver_may_no_longer_send():
    """The approver typed the earlier value; an admin typed the current one."""
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao, secret=_provider_key(value_set_by=MEMBER))
    await _mcp_create_as(service, MEMBER, _mcp_create(url=OTHER_URL))
    service.resolver = _RecordingResolver(_provider_key(value_set_by=ADMIN))

    with pytest.raises(SecretDestinationError):
        await service.probe_secret_value(
            scope=_scope(MEMBER),
            secret_id=SECRET_ID,
            url=OTHER_URL,
            can_view_secrets=True,
        )


@pytest.mark.asyncio
async def test_a_probe_reuses_a_row_saved_before_bindings():
    dao = MockMCPEndpointsDAO()
    service = _mcp(dao=dao, secret=_provider_key(value_set_by=MEMBER))
    row = await _mcp_create_as(service, MEMBER, _mcp_create(url=OTHER_URL))
    dao._by_id[row.id].data.secret_bindings = None
    service.resolver = _RecordingResolver(_provider_key(value_set_by=ADMIN))

    value = await service.probe_secret_value(
        scope=_scope(MEMBER), secret_id=SECRET_ID, url=OTHER_URL, can_view_secrets=True
    )

    assert value == KEY


@pytest.mark.asyncio
async def test_an_llm_endpoint_records_and_sends_its_binding():
    dao = _MockLlmEndpointsDAO()
    service = _llm(dao)
    service.resolver = _RecordingResolver(
        _provider_key(value_set_by=MEMBER, url=SAVED_URL)
    )

    await service.create_endpoint(
        project_id=PROJECT_ID,
        user_id=MEMBER,
        scope=_scope(MEMBER),
        can_view_secrets=False,
        endpoint=LLMEndpointCreate(
            slug="acme",
            provider_key="openai",
            deployment_kind=_llm_row().deployment_kind,
            secret_id=SECRET_ID,
            data=_llm_row(url=OTHER_URL).data,
        ),
    )

    (created,) = [call[3] for call in dao.calls if call[0] == "create_endpoint"]
    (binding,) = created.data.secret_bindings.values()
    assert (binding.by, binding.value_id) == (MEMBER, None)
    assert list(created.data.secret_bindings) == [SECRET_ID]

    row = _llm_row(url=OTHER_URL)
    row.data.secret_bindings = created.data.secret_bindings
    ref = LLMGatewayService._custom_target(name="acme", row=row).secret_ref()
    assert (ref.destination.url, ref.destination.by) == (OTHER_URL, MEMBER)
    assert ref.destination.value_id is None


@pytest.mark.asyncio
async def test_an_llm_edit_by_someone_who_may_send_records_them():
    dao = _MockLlmEndpointsDAO()
    dao.fetch_result = _llm_row(url=OTHER_URL)
    dao.fetch_result.data.secret_bindings = {SECRET_ID: GatewaySecretBinding(by=WRITER)}
    dao.edit_result = dao.fetch_result
    service = _llm(dao)
    service.resolver = _RecordingResolver(_provider_key(value_set_by=ADMIN))

    await service.edit_endpoint(
        project_id=PROJECT_ID,
        user_id=ADMIN,
        scope=_scope(ADMIN),
        can_view_secrets=False,
        endpoint=LLMEndpointEdit(
            id=dao.fetch_result.id,
            name="renamed",
            secret_id=SECRET_ID,
            data=_llm_row(url=OTHER_URL).data,
        ),
    )

    (written,) = [call[3] for call in dao.calls if call[0] == "edit_endpoint"]
    (binding,) = written.data.secret_bindings.values()
    assert (binding.by, binding.value_id) == (ADMIN, None)
    assert list(written.data.secret_bindings) == [SECRET_ID]


# --- the OAuth app's client secret --------------------------------------------- #


def _oauth_service(endpoint, secret):
    service = MCPOAuthConnectService.__new__(MCPOAuthConnectService)
    service.endpoints_dao = SimpleNamespace(
        fetch_endpoint=AsyncMock(return_value=endpoint)
    )
    service.vault_service = SimpleNamespace(
        get_secret_by_id=AsyncMock(return_value=secret)
    )
    return service


def _oauth_row(bindings):
    row = SimpleNamespace(
        data=MCPEndpointData(
            route=MCPEndpointRoute(base_url=OTHER_URL),
            oauth_config=MCPOAuthConfig(
                client_id="app",
                client_secret_id=SECRET_ID,
                token_endpoint_auth_method="client_secret_post",
            ),
            secret_bindings=bindings,
        ),
        auth_mode=MCPAuthScheme.OAUTH,
    )
    return row


@pytest.mark.asyncio
async def test_the_client_secret_is_not_sent_after_someone_else_typed_it():
    row = _oauth_row({SECRET_ID: GatewaySecretBinding(by=MEMBER)})
    service = _oauth_service(row, _custom_secret(value_set_by=ADMIN))

    with pytest.raises(SecretInvalidError):
        await service._explicit_client_info(
            project_id=PROJECT_ID,
            endpoint_id=uuid4(),
            oauth_config=row.data.oauth_config,
            redirect_uri="https://agenta.example/callback",
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bindings",
    [{SECRET_ID: GatewaySecretBinding(by=ADMIN)}, None],
    ids=["typed", "old"],
)
async def test_the_client_secret_is_sent_while_the_approver_may(bindings):
    row = _oauth_row(bindings)
    service = _oauth_service(row, _custom_secret(value_set_by=ADMIN))

    info = await service._explicit_client_info(
        project_id=PROJECT_ID,
        endpoint_id=uuid4(),
        oauth_config=row.data.oauth_config,
        redirect_uri="https://agenta.example/callback",
    )

    assert info.client_secret == KEY


@pytest.mark.asyncio
async def test_the_client_secret_is_not_sent_without_a_connection_to_check():
    row = _oauth_row(None)
    service = _oauth_service(row, _custom_secret(value_set_by=ADMIN))

    with pytest.raises(SecretInvalidError):
        await service._explicit_client_info(
            project_id=PROJECT_ID,
            endpoint_id=None,
            oauth_config=row.data.oauth_config,
            redirect_uri="https://agenta.example/callback",
        )


# --- the routes never answer the bindings -------------------------------------- #


@pytest.mark.parametrize("plane", ["llm", "mcp"])
def test_an_endpoint_response_leaves_out_the_bindings(plane):
    from oss.src.apis.fastapi.gateways.llms.models import (
        LLMEndpointResponse,
        LLMEndpointsResponse,
    )
    from oss.src.apis.fastapi.gateways.mcps.models import (
        MCPEndpointResponse,
        MCPEndpointsResponse,
    )

    bindings = {SECRET_ID: GatewaySecretBinding(by=MEMBER, value_id="fingerprint")}
    if plane == "llm":
        endpoint = _llm_row(url=OTHER_URL)
        endpoint.data.secret_bindings = bindings
        one, many = LLMEndpointResponse, LLMEndpointsResponse
    else:
        endpoint = _mcp_row_with(bindings)
        one, many = MCPEndpointResponse, MCPEndpointsResponse

    answers = [
        one(count=1, endpoint=endpoint).model_dump(mode="json"),
        many(count=1, endpoints=[endpoint]).model_dump(mode="json"),
    ]

    assert endpoint.data.secret_bindings == bindings
    for answer in answers:
        assert "secret_bindings" not in repr(answer)
        assert "fingerprint" not in repr(answer)
        assert str(MEMBER) not in repr(answer)
    assert answers[0]["endpoint"]["data"]["route"]


def _mcp_row_with(bindings):
    from oss.src.core.gateways.mcps.dtos import MCPEndpoint

    return MCPEndpoint(
        id=uuid4(),
        slug="acme",
        name="acme",
        auth_mode=MCPAuthScheme.API_KEY,
        secret_id=SECRET_ID,
        data=MCPEndpointData(
            route=MCPEndpointRoute(base_url=OTHER_URL), secret_bindings=bindings
        ),
    )
