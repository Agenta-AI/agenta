"""The connection an agent that names none runs on, on the gateway route.

The gateway's resolve applies the direct route's rule (`unnamed_connection_id` in the SDK) and
routes the chosen row, so the same account pays on both routes. The parity test runs one
table of vault states through the direct route (`_resolve_from_secrets`) and through the
gateway's resolve, and checks that both pick the same row or fail the same way.
"""

from dataclasses import dataclass
from typing import Dict, List, Optional
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from agenta.sdk.agents.connections import AmbiguousConnectionError, ModelRef
from agenta.sdk.agents.platform import connections as sdk_connections

from oss.src.apis.fastapi.gateways.exceptions import handle_gateway_exceptions
from oss.src.core.gateways.dtos import GatewayEndpointNamespace
from oss.src.core.gateways.llms.dtos import LLMEndpoint
from oss.src.core.gateways.llms.interfaces import LLMEndpointsDAOInterface
from oss.src.core.gateways.llms.registrar import map_custom_provider_secret_to_endpoint
from oss.src.core.gateways.llms.registry import LLMUpstreamRegistry
from oss.src.core.gateways.llms.service import LLMGatewayService
from oss.src.core.gateways.llms.types import (
    LLMAmbiguousConnectionError,
    LLMConnectionNotRoutableError,
)
from oss.src.core.gateways.policy.dtos import GatewayPlane, ProviderKeyRef
from oss.src.core.gateways.policy.resolution import SecretsResolver
from oss.src.core.secrets.dtos import (
    SecretResponseDTO,
    StandardProviderDTO,
    StandardProviderSettingsDTO,
)
from oss.src.core.secrets.enums import SecretKind, StandardProviderKind
from oss.src.core.shared.dtos import Header
from oss.src.utils.context import AuthScope


MODEL = "gpt-5.5"


@pytest.fixture(autouse=True)
def _no_dns(monkeypatch):
    # The direct route checks a custom provider's URL against the egress policy, which
    # resolves the host; the choice does not depend on it.
    monkeypatch.setattr(
        sdk_connections, "assert_endpoint_url_allowed", lambda *args, **kwargs: None
    )


def _scope() -> AuthScope:
    return AuthScope(
        organization_id=uuid4(),
        workspace_id=uuid4(),
        project_id=uuid4(),
        user_id=uuid4(),
    )


def _key(
    name: str,
    *,
    slug: Optional[str],
    models: Optional[List[str]] = None,
    provider: StandardProviderKind = StandardProviderKind.OPENAI,
) -> SecretResponseDTO:
    return SecretResponseDTO(
        id=uuid4(),
        slug=slug,
        kind=SecretKind.PROVIDER_KEY,
        data=StandardProviderDTO(
            kind=provider,
            provider=StandardProviderSettingsDTO(key=f"sk-{name}"),
            models=None if models is None else [{"slug": model} for model in models],
        ),
        header=Header(name=name),
    )


def _custom(
    name: str, *, kind: str, models: List[str], slug: Optional[str] = None
) -> SecretResponseDTO:
    return SecretResponseDTO(
        id=uuid4(),
        slug=slug or name,
        kind=SecretKind.CUSTOM_PROVIDER,
        data={
            "kind": kind,
            "provider": {"url": "https://llm.example.com/v1", "key": f"ck-{name}"},
            "models": [{"slug": model} for model in models],
        },
        header=Header(name=name),
    )


class _Vault:
    def __init__(self, secrets: List[SecretResponseDTO]) -> None:
        self.secrets = secrets

    async def list_secrets(self, project_id=None, organization_id=None):
        return list(self.secrets)

    async def get_secret_by_id(self, secret_id, project_id=None, organization_id=None):
        return next((s for s in self.secrets if s.id == secret_id), None)


class _Endpoints(LLMEndpointsDAOInterface):
    """The endpoint rows the vault registers for slugged custom providers."""

    def __init__(self, secrets: List[SecretResponseDTO]) -> None:
        self.rows: Dict[str, LLMEndpoint] = {}
        for secret in secrets:
            create = map_custom_provider_secret_to_endpoint(secret)
            if create is not None:
                self.rows[create.slug] = LLMEndpoint(
                    id=uuid4(),
                    namespace=GatewayEndpointNamespace.CUSTOM,
                    **create.model_dump(),
                )

    async def fetch_endpoint_by_slug(self, *, project_id, slug):
        return self.rows.get(slug)

    async def create_endpoint(self, **_):
        raise NotImplementedError

    async def fetch_endpoint(self, **_):
        raise NotImplementedError

    async def edit_endpoint(self, **_):
        raise NotImplementedError

    async def delete_endpoint(self, **_):
        raise NotImplementedError

    async def query_endpoints(self, **_):
        return []


def _gateway(secrets: List[SecretResponseDTO]):
    resolver = SecretsResolver(vault_service=_Vault(secrets), plane=GatewayPlane.LLM)
    service = LLMGatewayService(
        llm_endpoints_dao=_Endpoints(secrets),
        policy=None,
        resolver=resolver,
        upstream_registry=LLMUpstreamRegistry(adapters={}),
    )
    return service, resolver


async def _gateway_choice(
    secrets: List[SecretResponseDTO], *, model: str = MODEL
) -> Optional[UUID]:
    """The row the gateway's resolve pins, as its id; None for the provider scan."""
    service, _ = _gateway(secrets)
    resolved = await service.resolve_agent_connection(
        scope=_scope(), model=model, provider_key="openai", connection_slug=None
    )
    if resolved.namespace == GatewayEndpointNamespace.STANDARD and (
        resolved.name == "openai"
    ):
        return None
    return next(s.id for s in secrets if s.slug == resolved.name)


def _direct_choice(secrets: List[SecretResponseDTO], *, model: str = MODEL) -> UUID:
    """The row the direct route uses, found by the credential it puts in the run."""
    records = [s.model_dump(mode="json") for s in secrets]
    resolved = sdk_connections._resolve_from_secrets(
        secrets=records, model=ModelRef(provider="openai", model=model)
    )
    values = {credential.value for credential in resolved.credentials}
    return next(
        s.id for s in secrets if {f"sk-{s.header.name}", f"ck-{s.header.name}"} & values
    )


@dataclass
class _Case:
    name: str
    secrets: List[SecretResponseDTO]
    # The header name of the chosen row, or None when the choice stays open.
    chosen: Optional[str]


def _cases() -> List[_Case]:
    return [
        _Case("one key", [_key("work", slug="work-1a2b")], "work"),
        _Case(
            "two keys, one lists the model",
            [
                _key("a", slug="a-1", models=["gpt-4o"]),
                _key("b", slug="b-1", models=[MODEL]),
            ],
            "b",
        ),
        _Case(
            "two keys, a saved list beats no list",
            [_key("a", slug="a-1"), _key("b", slug="b-1", models=[MODEL])],
            "b",
        ),
        _Case(
            "two keys, none lists it, one named default",
            [_key("a", slug="a-1"), _key("default", slug="default")],
            "default",
        ),
        _Case(
            "two keys, neither", [_key("a", slug="a-1"), _key("b", slug="b-1")], None
        ),
        _Case(
            "two keys list it",
            [
                _key("a", slug="a-1", models=[MODEL]),
                _key("b", slug="b-1", models=[MODEL]),
            ],
            None,
        ),
        _Case(
            "a custom provider that lists the model wins over a key",
            [_key("a", slug="a-1"), _custom("proxy", kind="custom", models=[MODEL])],
            "proxy",
        ),
        _Case(
            "a custom provider of the family is in the pool",
            [_key("a", slug="a-1"), _custom("relay", kind="openai", models=["gpt-4o"])],
            None,
        ),
        _Case(
            "a key of another provider is not a candidate",
            [
                _key("a", slug="a-1"),
                _key("claude", slug="c-1", provider=StandardProviderKind.ANTHROPIC),
            ],
            "a",
        ),
        _Case(
            "a key saved before slugs, chosen by its list",
            [_key("legacy", slug=None, models=[MODEL]), _key("b", slug="b-1")],
            "legacy",
        ),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("case", _cases(), ids=lambda case: case.name)
async def test_the_gateway_chooses_as_the_direct_route_does(case):
    by_name = {s.header.name: s for s in case.secrets}

    if case.chosen is None:
        with pytest.raises(AmbiguousConnectionError) as direct:
            _direct_choice(case.secrets)
        with pytest.raises(LLMAmbiguousConnectionError) as gateway:
            await _gateway_choice(case.secrets)
        assert gateway.value.message == str(direct.value)
        assert gateway.value.candidates == direct.value.candidates
        return

    chosen = by_name[case.chosen]
    assert _direct_choice(case.secrets) == chosen.id
    pinned = await _gateway_choice(case.secrets)
    if chosen.slug is None:
        # A key with no slug is the one `standard/openai` addresses at call time.
        _, resolver = _gateway(case.secrets)
        resolved = await resolver.resolve(
            scope=_scope(), ref=ProviderKeyRef(provider_key="openai")
        )
        assert pinned is None
        assert resolved.secret.id == chosen.id
    else:
        assert pinned == chosen.id


@pytest.mark.asyncio
async def test_a_chosen_key_is_pinned_by_its_slug():
    secrets = [_key("a", slug="a-1"), _key("b", slug="b-1", models=[MODEL])]
    service, _ = _gateway(secrets)

    resolved = await service.resolve_agent_connection(
        scope=_scope(), model=MODEL, provider_key="openai", connection_slug=None
    )

    assert resolved.namespace == GatewayEndpointNamespace.STANDARD
    assert resolved.name == "b-1"
    assert resolved.provider_key == "openai"


@pytest.mark.asyncio
async def test_a_chosen_custom_provider_routes_to_its_endpoint():
    secrets = [_key("a", slug="a-1"), _custom("proxy", kind="custom", models=[MODEL])]
    service, _ = _gateway(secrets)

    resolved = await service.resolve_agent_connection(
        scope=_scope(), model=MODEL, provider_key="openai", connection_slug=None
    )

    assert resolved.namespace == GatewayEndpointNamespace.CUSTOM
    assert resolved.name == "proxy"


@pytest.mark.asyncio
async def test_a_project_with_no_key_keeps_the_provider_route():
    # No row serves the provider: the resolve answers the provider route as before, and the
    # needs-setup check and the call report the missing key.
    service, _ = _gateway([])

    resolved = await service.resolve_agent_connection(
        scope=_scope(), model=MODEL, provider_key="openai", connection_slug=None
    )

    assert resolved.namespace == GatewayEndpointNamespace.STANDARD
    assert resolved.name == "openai"


@pytest.mark.asyncio
async def test_a_named_connection_skips_the_rule():
    # Two keys and no list would be ambiguous, but the agent named one.
    secrets = [_key("a", slug="a-1"), _key("b", slug="b-1")]
    service, _ = _gateway(secrets)

    resolved = await service.resolve_agent_connection(
        scope=_scope(), model=MODEL, provider_key="openai", connection_slug="b-1"
    )

    assert resolved.namespace == GatewayEndpointNamespace.STANDARD
    assert resolved.name == "b-1"


@pytest.mark.asyncio
async def test_the_provider_scan_reads_the_key_with_no_slug_first():
    secrets = [_key("b", slug="b-1"), _key("legacy", slug=None)]
    _, resolver = _gateway(secrets)

    resolved = await resolver.resolve(
        scope=_scope(), ref=ProviderKeyRef(provider_key="openai")
    )

    assert resolved.secret.header.name == "legacy"


@pytest.mark.asyncio
async def test_the_rule_never_reads_a_credential(monkeypatch):
    seen = []

    def _spy(*, secrets, model):
        seen.extend(secrets)
        return sdk_connections.unnamed_connection_id(secrets=secrets, model=model)

    monkeypatch.setattr(
        "oss.src.core.gateways.policy.resolution.unnamed_connection_id", _spy
    )
    _, resolver = _gateway(
        [_key("a", slug="a-1"), _custom("p", kind="custom", models=[])]
    )

    await resolver.unnamed_connection(
        scope=_scope(), provider_key="openai", model=MODEL
    )

    assert seen
    assert all("provider" not in record["data"] for record in seen)


@pytest.mark.asyncio
async def test_the_ambiguous_refusal_carries_the_code_the_sdk_reads():
    @handle_gateway_exceptions()
    async def _resolve():
        raise LLMAmbiguousConnectionError(
            provider="openai",
            candidates=["a-1", "b-1"],
        )

    with pytest.raises(HTTPException) as refused:
        await _resolve()

    assert refused.value.status_code == 422
    assert refused.value.detail["message"] == (
        "multiple connections for provider 'openai' (a-1, b-1); name one in the config"
    )
    assert refused.value.detail["code"] == sdk_connections.AMBIGUOUS_CONNECTION_CODE
    assert refused.value.detail["details"] == {
        "provider": "openai",
        "candidates": ["a-1", "b-1"],
    }


@pytest.mark.asyncio
async def test_needs_setup_reports_an_ambiguous_choice_as_no_account_chosen():
    service, _ = _gateway([_key("a", slug="a-1"), _key("b", slug="b-1")])

    outcome, resolution = await service.agent_connection_requirement(
        scope=_scope(), model=MODEL, provider_key="openai", connection_slug=None
    )

    assert outcome == ("model_key", "not_chosen", None)
    assert resolution is None


def _custom_without_slug(name: str, *, models: List[str]) -> SecretResponseDTO:
    secret = _custom(name, kind="custom", models=models)
    return secret.model_copy(update={"slug": None})


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "secrets",
    [
        # Two keys saved before slugs: the provider route reads the other one first.
        [_key("first", slug=None), _key("second", slug=None, models=[MODEL])],
        # A slug that is another provider's name routes to that provider.
        [_key("b", slug="b-1"), _key("odd", slug="anthropic", models=[MODEL])],
        # A custom provider saved before slugs has no endpoint row.
        [_key("a", slug="a-1"), _custom_without_slug("old-proxy", models=[MODEL])],
    ],
    ids=["two keys without slugs", "slug is a provider name", "custom without slug"],
)
async def test_a_choice_no_route_reaches_is_refused(secrets):
    service, _ = _gateway(secrets)

    with pytest.raises(LLMConnectionNotRoutableError):
        await service.resolve_agent_connection(
            scope=_scope(), model=MODEL, provider_key="openai", connection_slug=None
        )

    outcome, _ = await service.agent_connection_requirement(
        scope=_scope(), model=MODEL, provider_key="openai", connection_slug=None
    )
    assert outcome == ("model_key", "not_chosen", None)
