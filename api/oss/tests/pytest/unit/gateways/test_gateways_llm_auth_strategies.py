"""Unit tests for per-deployment LLM authentication headers.

`_vertex_auth` mints a token via `_VertexTokenMinter` — patched here so this
stays a unit test (no real Google call, no real LLM call, per the wave's hard rule).
"""

from uuid import uuid4

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from oss.src.core.gateways.llms.dtos import LLMDeploymentKind, LLMResolvedRoute
from oss.src.core.gateways.llms.providers.passthrough.auth import build_auth_headers
from oss.src.core.gateways.llms.types import LLMUpstreamError
from oss.src.core.gateways.policy.types import SecretInvalidError
from oss.src.core.gateways.policy.dtos import (
    ResolvedSecret,
    SecretOrigin,
    SecretOwner,
    SecretOwnerKind,
)
from oss.src.core.secrets.dtos import (
    CustomProviderDTO,
    CustomProviderSettingsDTO,
    SecretResponseDTO,
    StandardProviderDTO,
    StandardProviderSettingsDTO,
)
from oss.src.core.secrets.enums import (
    CustomProviderKind,
    SecretKind,
    StandardProviderKind,
)
from oss.src.core.shared.dtos import Header


def _route(**overrides) -> LLMResolvedRoute:
    base = dict(
        provider_key="openai", deployment_kind=LLMDeploymentKind.DIRECT, model="gpt-4o"
    )
    base.update(overrides)
    return LLMResolvedRoute(**base)


def _standard_secret(key: str = "sk-standard") -> ResolvedSecret:
    return ResolvedSecret(
        secret=SecretResponseDTO(
            kind=SecretKind.PROVIDER_KEY,
            data=StandardProviderDTO(
                kind=StandardProviderKind.OPENAI,
                provider=StandardProviderSettingsDTO(key=key),
            ),
            header=Header(name="openai"),
        ),
        owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=uuid4()),
        origin=SecretOrigin.VAULT,
    )


def _custom_secret(key: str = "sk-custom", extras: dict = None) -> ResolvedSecret:
    data = CustomProviderDTO(
        kind=CustomProviderKind.CUSTOM,
        provider=CustomProviderSettingsDTO(key=key, extras=extras),
        models=[],
    ).model_dump()
    return ResolvedSecret(
        secret=SecretResponseDTO(
            kind=SecretKind.CUSTOM_PROVIDER, data=data, header=Header(name="c")
        ),
        owner=SecretOwner(kind=SecretOwnerKind.PROJECT, id=uuid4()),
        origin=SecretOrigin.VAULT,
    )


@pytest.mark.asyncio
async def test_direct_default_is_bearer_authorization():
    headers = await build_auth_headers(
        _route(provider_key="openai"), _standard_secret("sk-1")
    )
    assert headers == {"Authorization": "Bearer sk-1"}


@pytest.mark.asyncio
async def test_direct_anthropic_uses_x_api_key_no_prefix():
    headers = await build_auth_headers(
        _route(provider_key="anthropic"), _standard_secret("sk-ant")
    )
    assert headers == {"x-api-key": "sk-ant"}


@pytest.mark.asyncio
async def test_direct_no_secret_returns_no_headers():
    headers = await build_auth_headers(_route(provider_key="openai"), None)
    assert headers == {}


@pytest.mark.asyncio
async def test_custom_authenticates_with_its_key_and_sends_no_extras_as_headers():
    """`extras` are configuration, and the gateway states so in one place only if it also
    behaves that way: an entry named like a credential header used to be sent as one while
    the vault returned the same value in plaintext from a write-only record."""
    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.CUSTOM),
        _custom_secret("sk-c", extras={"x-org-id": "org-1"}),
    )
    assert headers == {"Authorization": "Bearer sk-c"}


@pytest.mark.asyncio
async def test_custom_authenticates_with_the_key_the_ui_saves_in_extras():
    """The UI saves a custom provider's key as `extras["api_key"]`. Read only from
    `provider.key`, the call went out with no key and Fireworks answered 401."""
    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.CUSTOM),
        _custom_secret(key=None, extras={"api_key": "fw-key"}),
    )
    assert headers == {"Authorization": "Bearer fw-key"}


@pytest.mark.asyncio
async def test_custom_prefers_the_stored_key_over_the_extras_one():
    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.CUSTOM),
        _custom_secret("sk-c", extras={"api_key": "fw-key"}),
    )
    assert headers == {"Authorization": "Bearer sk-c"}


@pytest.mark.asyncio
async def test_azure_takes_the_key_the_ui_saves_in_extras():
    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.AZURE),
        _custom_secret(key=None, extras={"api_key": "az-key"}),
    )
    assert headers == {"api-key": "az-key"}


@pytest.mark.asyncio
async def test_azure_uses_api_key_header_not_authorization():
    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.AZURE), _custom_secret("sk-azure")
    )
    assert headers == {"api-key": "sk-azure"}


@pytest.mark.asyncio
async def test_azure_with_no_secret_raises():
    with pytest.raises(LLMUpstreamError):
        await build_auth_headers(_route(deployment_kind=LLMDeploymentKind.AZURE), None)


@pytest.mark.asyncio
async def test_bedrock_uses_bearer_key_from_extras():
    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.BEDROCK),
        _custom_secret(extras={"aws_bearer_token_bedrock": "bedrock-key"}),
    )
    assert headers == {"Authorization": "Bearer bedrock-key"}


@pytest.mark.asyncio
async def test_bedrock_with_no_bearer_key_is_a_secret_the_caller_can_fix():
    with pytest.raises(SecretInvalidError, match="has no Bedrock API key"):
        await build_auth_headers(
            _route(deployment_kind=LLMDeploymentKind.BEDROCK),
            _custom_secret(key=None, extras=None),
        )


@pytest.mark.asyncio
async def test_bedrock_with_an_access_key_pair_says_the_gateway_needs_an_api_key():
    """The card accepts an access key pair instead of a Bedrock API key. Raised as an
    upstream failure, the person read "upstream request failed" for a connection the UI
    had accepted."""
    with pytest.raises(SecretInvalidError, match="AWS access key") as raised:
        await build_auth_headers(
            _route(deployment_kind=LLMDeploymentKind.BEDROCK),
            _custom_secret(
                key=None,
                extras={
                    "aws_region_name": "us-east-1",
                    "aws_access_key_id": "AKIAEXAMPLE",
                    "aws_secret_access_key": "secret-value",
                },
            ),
        )
    assert "secret-value" not in raised.value.message
    assert "AKIAEXAMPLE" not in raised.value.message


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["vertex_ai_credentials", "vertex_credentials"])
async def test_vertex_mints_a_token_via_the_token_minter(name):
    route = _route(
        deployment_kind=LLMDeploymentKind.VERTEX, extras={"vertex_project": "acme"}
    )
    secret = _custom_secret(extras={name: '{"type": "service_account"}'})

    with patch(
        "oss.src.core.gateways.llms.providers.passthrough.auth._VertexTokenMinter.get_access_token_async",
        new_callable=AsyncMock,
        return_value=("minted-token", "acme"),
    ) as mocked:
        headers = await build_auth_headers(route, secret)

    assert headers == {"Authorization": "Bearer minted-token"}
    # The parsed document is handed over, not the stored string: it has been walked and
    # every URL in it checked.
    mocked.assert_awaited_once_with(
        credentials={"type": "service_account"},
        project_id="acme",
        provider_key="openai",
    )


@pytest.mark.asyncio
async def test_vertex_dev_mock_credential_uses_only_the_opt_in_mock_token(monkeypatch):
    route = _route(
        deployment_kind=LLMDeploymentKind.VERTEX, extras={"vertex_project": "acme"}
    )
    monkeypatch.setattr(
        "oss.src.core.gateways.llms.providers.passthrough.auth.env",
        SimpleNamespace(
            mock_gateways=SimpleNamespace(
                enabled=True, upstream_token="local-mock-token"
            )
        ),
    )

    headers = await build_auth_headers(
        route, _custom_secret(extras={"vertex_ai_credentials": "agenta-gateway-mock"})
    )

    assert headers == {"Authorization": "Bearer local-mock-token"}


@pytest.mark.asyncio
async def test_vertex_with_no_credentials_raises_without_minting():
    route = _route(
        deployment_kind=LLMDeploymentKind.VERTEX, extras={"vertex_project": "acme"}
    )
    with pytest.raises(LLMUpstreamError):
        await build_auth_headers(route, _custom_secret(extras=None))


@pytest.mark.asyncio
async def test_sagemaker_always_raises():
    with pytest.raises(LLMUpstreamError):
        await build_auth_headers(
            _route(deployment_kind=LLMDeploymentKind.SAGEMAKER), _custom_secret()
        )


@pytest.mark.asyncio
async def test_a_credential_shaped_extras_entry_is_neither_sent_nor_returned():
    """The two definitions of "credential" had to agree, and now do.

    `_custom_auth` used to send every `extras` entry as a header, so a write-only record
    holding `extras = {"X-Api-Key": ...}` authenticated with that value — while the public
    projection, which strips a fixed vocabulary of SDK configuration keys, returned the same
    value in plaintext from the vault read. The gateway is the side that changed: extras are
    configuration and no longer travel as headers, which is the direction no later extras key
    can reopen, because there is no longer any mapping from an extras name to a header.
    """
    from oss.src.core.secrets.redaction import redact_secret_response

    header_shaped = {"X-Api-Key": "synthetic-extras-000000000000001"}
    resolved = _custom_secret("sk-custom-000000000001", extras=header_shaped)
    resolved.secret.write_only = True

    headers = await build_auth_headers(
        _route(deployment_kind=LLMDeploymentKind.CUSTOM), resolved
    )
    projected = redact_secret_response(resolved.secret)
    readable = projected.model_dump_json()

    # Nothing the gateway sends as authentication survives the public projection.
    assert header_shaped["X-Api-Key"] not in "".join(headers.values())
    assert "sk-custom-000000000001" not in readable
    assert headers == {"Authorization": "Bearer sk-custom-000000000001"}
