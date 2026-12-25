"""``VaultConnectionResolver`` over the existing ``GET /secrets/`` response."""

from __future__ import annotations

import pytest

from agenta.sdk.agents.connections import (
    AmbiguousConnectionError,
    ConnectionNotFoundError,
    ConnectionResolutionError,
    GatewayConnectionRefusedError,
    InvalidConnectionConfigurationError,
    MissingCredentialError,
    MissingProviderError,
    ModelRef,
    ProviderMismatchError,
    RuntimeAuthContext,
    SubscriptionConnectionMissingError,
    SubscriptionLoginRequiredError,
    SubscriptionNotSupportedError,
)
from agenta.sdk.agents.platform import PlatformConnection, VaultConnectionResolver
from agenta.sdk.agents.platform import connections

from .conftest import GATEWAY_CREDENTIALS_VALUE

# The `connection` fixture pins base_url to this host; the gateways mount under it, so every
# routed resolution composes its gateway route against it.
_GATEWAY_BASE = "https://api.x/api"


# The login shape Pi writes, carried verbatim through the vault.
_READY_LOGIN = {
    "type": "oauth",
    "access": "access-token",
    "refresh": "refresh-token",
    "expires": 1789000000000,
    "accountId": "acct-1",
}
# Distinguishes "the test passed no login" from "the test passed None on purpose".
_SENTINEL_LOGIN: dict = {"sentinel": True}


def _credential_environment(resolved) -> dict[str, str]:
    return {item.binding.name: item.value for item in resolved.credentials}


def _gateway_route(namespace: str, name: str, provider: str) -> str:
    route = f"{_GATEWAY_BASE}/gateways/llms/{namespace}/{name}"
    # The Anthropic SDK owns its `/v1` prefix and appends `/v1/messages` itself.
    # OpenAI-compatible SDKs expect the versioned base URL from their transport.
    return route if provider == "anthropic" else f"{route}/v1"


def _assert_routed_through_gateway(resolved, *, namespace: str, name: str) -> None:
    """D36/D30: the connected path injects no provider secret; the gateway holds it.

    A vault record no longer distinguishes itself in the resolved output once two records
    share a (namespace, name) pair (e.g. two `openai` provider keys both route through
    `standard/openai`) — the gateway, not the SDK, picks the secret server-side. So this
    only asserts the route and the absence of a provider secret, never which literal vault
    row was selected.
    """
    assert resolved.credential_mode == "none"
    assert resolved.credentials == []
    assert resolved.endpoint is not None
    assert resolved.endpoint.base_url == _gateway_route(
        namespace, name, resolved.provider
    )
    assert resolved.gateway_credentials is not None
    # The caller's own credential ("Access tok") reads the vault; what crosses into the
    # sandbox is the gateway-audience value the backend issued in exchange for it.
    assert resolved.gateway_credentials.value == GATEWAY_CREDENTIALS_VALUE


def _model(
    slug: str | None = "openai", provider: str = "openai", model: str = "gpt-5.5"
) -> ModelRef:
    connection = {"mode": "agenta"}
    if slug is not None:
        connection["slug"] = slug
    return ModelRef(provider=provider, model=model, connection=connection)


def _context() -> RuntimeAuthContext:
    return RuntimeAuthContext(harness="pi_core", backend="local")


def _provider_key(
    name: str,
    provider: str,
    key: str,
    *,
    slug: str | None = None,
    models: list[str] | None = None,
    harnesses: list[str] | None = None,
) -> dict:
    data: dict = {"kind": provider, "provider": {"key": key}}
    if models is not None:
        data["models"] = [{"slug": model} for model in models]
    if harnesses is not None:
        data["harnesses"] = harnesses
    secret = {"kind": "provider_key", "header": {"name": name}, "data": data}
    # Records created before named connections have no slug at all.
    if slug is not None:
        secret["slug"] = slug
    return secret


def _custom_provider(
    name: str,
    kind: str,
    *,
    key: str | None = None,
    url: str | None = None,
    version: str | None = None,
    extras: dict | None = None,
    models: list[str] | None = None,
    slug: str | None = None,
    model_keys: list[str] | None = None,
) -> dict:
    secret = {
        "kind": "custom_provider",
        "header": {"name": name},
        "data": {
            "kind": kind,
            "provider_slug": name,
            "provider": {
                "url": url,
                "version": version,
                "key": key,
                "extras": extras or {},
            },
            "models": [{"slug": m} for m in (models or ["my-model"])],
            "model_keys": model_keys
            if model_keys is not None
            else [f"{name}/{kind}/{m}" for m in (models or ["my-model"])],
        },
    }
    # Records created before named connections have no slug and are addressed by their name.
    if slug is not None:
        secret["slug"] = slug
    return secret


async def test_resolve_uses_the_core_gateway_resolver(fake_http, connection):
    # The API core owns vault selection. The SDK receives route metadata only, never a key.
    capture = fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "standard",
                "name": "openai",
                "provider_key": "openai",
                "deployment_kind": "direct",
                "model": "gpt-5.5",
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("openai"), context=_context()
    )

    assert resolved.provider == "openai"
    assert resolved.model == "gpt-5.5"
    assert resolved.deployment == "direct"
    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")
    assert resolved.input_modalities == ["text", "image"]
    assert capture["method"] == "POST"
    assert capture["url"] == "https://api.x/api/gateways/llms/resolve"
    assert capture["headers"]["Authorization"] == "Access tok"
    assert capture["json"] == {
        "model": "gpt-5.5",
        "provider_key": "openai",
        "connection_slug": "openai",
        "connection_namespace": None,
    }


async def test_a_builtin_pick_sends_its_namespace_with_the_slug(fake_http, connection):
    # A custom endpoint may share the builtin's slug; only the namespace says which was picked.
    capture = fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "builtin",
                "name": "agenta",
                "provider_key": "openai",
                "deployment_kind": "mock",
                "model": "gpt-5.5",
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model="gpt-5.5",
            connection={"mode": "agenta", "slug": "agenta", "namespace": "builtin"},
        ),
        context=_context(),
    )

    assert capture["json"]["connection_slug"] == "agenta"
    assert capture["json"]["connection_namespace"] == "builtin"
    _assert_routed_through_gateway(resolved, namespace="builtin", name="agenta")


async def test_a_builtin_gemini_pick_routes_as_an_openai_compatible_custom_route(
    fake_http, connection
):
    # `builtin/agenta` serves Gemini from the platform's Vertex account. The gateway answers
    # it as an OpenAI-compatible custom route, which is the shape a Pi harness drives with
    # `openai-completions`; no provider secret reaches the sandbox.
    fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "builtin",
                "name": "agenta",
                "provider_key": "openai",
                "deployment_kind": "custom",
                "model": "google/gemini-3.8-flash",
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model="google/gemini-3.8-flash",
            connection={"mode": "agenta", "slug": "agenta", "namespace": "builtin"},
        ),
        context=_context(),
    )

    _assert_routed_through_gateway(resolved, namespace="builtin", name="agenta")
    assert (resolved.provider, resolved.deployment, resolved.model) == (
        "openai",
        "custom",
        "google/gemini-3.8-flash",
    )
    assert not resolved.custom_connection


async def test_a_claude_model_on_a_bedrock_connection_routes_as_anthropic_through_the_gateway(
    fake_http, connection
):
    # The gateway relays Claude to Bedrock's Anthropic Messages route and holds the Bedrock
    # API key, so Pi drives the route with its Anthropic client and no AWS key reaches it.
    model = "us.anthropic.claude-haiku-4-5-20251001-v1:0"
    fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "custom",
                "name": "my-bedrock",
                "provider_key": "anthropic",
                "deployment_kind": "bedrock",
                "model": model,
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="anthropic",
            model=f"my-bedrock/bedrock/{model}",
            connection={"mode": "agenta", "slug": "my-bedrock"},
        ),
        context=_context(),
    )

    _assert_routed_through_gateway(resolved, namespace="custom", name="my-bedrock")
    assert resolved.endpoint.base_url.endswith("/gateways/llms/custom/my-bedrock")
    assert (resolved.provider, resolved.deployment, resolved.model) == (
        "anthropic",
        "bedrock",
        model,
    )
    assert not any(name.startswith("AWS_") for name in resolved.environment)


@pytest.mark.parametrize(
    "connection",
    [
        {"mode": "agenta", "namespace": "builtin"},
        {"mode": "self_managed", "slug": "agenta", "namespace": "builtin"},
    ],
    ids=["no-slug", "self-managed"],
)
def test_a_connection_namespace_only_qualifies_an_agenta_slug(connection):
    with pytest.raises(ValueError):
        ModelRef(provider="openai", model="gpt-5.5", connection=connection)


async def test_an_organization_pick_sends_its_scope_and_routes_in_its_namespace(
    fake_http, connection
):
    capture = fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "organization",
                "name": "azure-company",
                "provider_key": "openai",
                "deployment_kind": "azure",
                "model": "gpt-5.5",
                "custom_provider": True,
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model="gpt-5.5",
            connection={
                "mode": "agenta",
                "slug": "azure-company",
                "scope": "organization",
            },
        ),
        context=_context(),
    )

    assert capture["json"]["connection_scope"] == "organization"
    # The namespace is filled in, so an older runtime refuses the connection.
    assert capture["json"]["connection_namespace"] == "organization"
    _assert_routed_through_gateway(
        resolved, namespace="organization", name="azure-company"
    )
    assert resolved.custom_connection is True


@pytest.mark.parametrize(
    "connection",
    [
        {"mode": "agenta", "scope": "organization"},
        {"mode": "self_managed", "scope": "organization"},
        {"mode": "agenta", "slug": "x", "namespace": "organization"},
        {
            "mode": "agenta",
            "slug": "x",
            "scope": "organization",
            "namespace": "custom",
        },
    ],
    ids=[
        "no-slug",
        "self-managed-no-slug",
        "namespace-without-scope",
        "other-namespace",
    ],
)
def test_an_organization_connection_needs_scope_slug_and_its_namespace(connection):
    with pytest.raises(ValueError):
        ModelRef(provider="openai", model="gpt-5.5", connection=connection)


def test_an_organization_connection_never_resolves_from_plaintext_rows():
    """The vault path holds the project's rows in plaintext; a project row with the same
    slug never stands in for the organization connection."""
    from agenta.sdk.agents.connections import OrganizationConnectionUnavailableError

    rows = [_provider_key("OpenAI", "openai", "sk-project-0123", slug="openai-company")]
    with pytest.raises(OrganizationConnectionUnavailableError):
        connections._resolve_from_secrets(
            secrets=rows,
            model=ModelRef(
                provider="openai",
                model="gpt-5.5",
                connection={
                    "mode": "agenta",
                    "slug": "openai-company",
                    "scope": "organization",
                },
            ),
        )


async def test_gateway_credentials_carry_the_session_and_agent_labels(
    fake_http, connection
):
    # The gateway stamps a platform-funded call's measurement with the session and agent
    # the credential names, so the exchange must carry them from the run context.
    capture = fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "builtin",
                "name": "agenta",
                "provider_key": "openai",
                "deployment_kind": "mock",
                "model": "gpt-5.5",
            }
        },
    )

    await VaultConnectionResolver(connection).resolve(
        model=_model("openai"),
        context=RuntimeAuthContext(
            harness="pi_core", session_id="session-1", agent_id="agent-1"
        ),
    )

    assert [call["json"] for call in capture["gateway_credentials_requests"]] == [
        {"plane": "llm", "session_id": "session-1", "agent_id": "agent-1"}
    ]


async def test_self_managed_short_circuits_without_api_base(fake_http):
    resolved = await VaultConnectionResolver(PlatformConnection()).resolve(
        model=ModelRef(
            provider="openai", model="gpt-5.5", connection={"mode": "self_managed"}
        ),
        context=_context(),
    )
    assert resolved.credential_mode == "runtime_provided"
    assert _credential_environment(resolved) == {}
    assert resolved.input_modalities == ["text", "image"]


async def test_default_connection_requires_unique_provider_match(fake_http, connection):
    fake_http(connections, payload=[_provider_key("default", "openai", "sk-default")])
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(slug=None), context=_context()
    )
    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_managed_connection_with_empty_key_fails_closed(fake_http, connection):
    fake_http(connections, payload=[_provider_key("default", "openai", "")])
    with pytest.raises(MissingCredentialError, match="self_managed"):
        await VaultConnectionResolver(connection).resolve(
            model=_model(slug=None), context=_context()
        )


async def test_empty_vault_reports_missing_not_ambiguous(fake_http, connection):
    fake_http(connections, payload=[])
    with pytest.raises(MissingCredentialError):
        await VaultConnectionResolver(connection).resolve(
            model=_model(slug=None), context=_context()
        )


async def test_default_connection_ambiguous(fake_http, connection):
    fake_http(
        connections,
        payload=[
            _provider_key("openai-a", "openai", "sk-a"),
            _provider_key("openai-b", "openai", "sk-b"),
        ],
    )
    with pytest.raises(AmbiguousConnectionError):
        await VaultConnectionResolver(connection).resolve(
            model=_model(slug=None), context=_context()
        )


async def test_default_connection_picks_the_one_declaring_the_model(
    fake_http, connection
):
    # A project may hold two keys for one provider, and a new app's config is slug-less. When
    # exactly one of those connections saved the requested model, that is the connection the
    # picker offered it from — resolve it instead of failing ambiguous.
    fake_http(
        connections,
        payload=[
            _provider_key("openai-a", "openai", "sk-a", slug="a", models=["gpt-4o"]),
            _provider_key("openai-b", "openai", "sk-b", slug="b", models=["gpt-5.5"]),
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(slug=None), context=_context()
    )
    # Both candidates route through the same `standard/openai` gateway target — the vault
    # row picked no longer distinguishes itself in the output (the gateway resolves the
    # secret server-side). The declaration logic is exercised for its real effect: resolving
    # at all instead of raising `AmbiguousConnectionError`.
    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_an_explicit_model_declaration_beats_a_connection_with_no_list(
    fake_http, connection
):
    # A connection that saved no list only implies the model (it means "use Agenta's defaults");
    # one that saved it claims it outright. The explicit claim wins the tie.
    fake_http(
        connections,
        payload=[
            _provider_key("openai-a", "openai", "sk-a", slug="a"),
            _provider_key("openai-b", "openai", "sk-b", slug="b", models=["gpt-5.5"]),
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(slug=None), context=_context()
    )
    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_two_connections_declaring_the_same_model_stay_ambiguous(
    fake_http, connection
):
    # Narrowing resolves only unambiguous models; duplicate claims remain an error.
    fake_http(
        connections,
        payload=[
            _provider_key("openai-a", "openai", "sk-a", slug="a", models=["gpt-5.5"]),
            _provider_key("openai-b", "openai", "sk-b", slug="b", models=["gpt-5.5"]),
        ],
    )
    with pytest.raises(AmbiguousConnectionError):
        await VaultConnectionResolver(connection).resolve(
            model=_model(slug=None), context=_context()
        )


async def test_ambiguous_default_is_a_client_error_naming_the_candidates(
    fake_http, connection
):
    # The invoke remap reads `status_code` off the exception; without one this surfaced as a 500
    # server fault. It is a config problem, and "name one in the config" is only actionable when
    # the message says which names exist.
    fake_http(
        connections,
        payload=[
            _provider_key("openai-a", "openai", "sk-a", slug="openai-a"),
            _provider_key("openai-b", "openai", "sk-b", slug="openai-b"),
        ],
    )
    with pytest.raises(AmbiguousConnectionError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=_model(slug=None), context=_context()
        )
    assert exc.value.status_code == 422
    assert "openai-a" in str(exc.value) and "openai-b" in str(exc.value)


async def test_bare_model_without_provider_fails_loud(fake_http, connection):
    # F-017: a bare model id (no `provider/` prefix) that matches no vault candidate by model
    # id AND is absent from the supported-models catalog has no provider to look a credential
    # up against. It must fail loud with an actionable message, not degrade silently to
    # no-credential. On a Pi harness the hint suggests an openai/ prefix.
    fake_http(connections, payload=[_provider_key("openai-prod", "openai", "sk-prod")])
    with pytest.raises(MissingProviderError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=ModelRef.coerce("unknown-model-x"), context=_context()
        )
    assert "provider prefix" in str(exc.value)
    assert "openai/unknown-model-x" in str(exc.value)


async def test_bare_catalog_model_infers_provider(fake_http, connection):
    # A bare id listed under exactly one provider in the supported-models catalog is
    # unambiguous: the provider is inferred instead of failing loud on the missing prefix.
    fake_http(connections, payload=[_provider_key("openai-prod", "openai", "sk-prod")])
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef.coerce("gpt-4o-mini"), context=_context()
    )
    assert resolved.provider == "openai"
    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_missing_provider_hint_is_harness_correct_for_claude(
    fake_http, connection
):
    # F-031: the missing-provider hint must name a harness-REACHABLE provider. On a Claude
    # harness (Anthropic only) an unrecognized bare id must read "anthropic/<m>", never
    # "openai/<m>" (which Claude cannot reach). Use a non-alias bare id so it still fails loud.
    fake_http(
        connections, payload=[_provider_key("anthropic-prod", "anthropic", "sk-ant")]
    )
    with pytest.raises(MissingProviderError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=ModelRef.coerce("some-unknown-model"),
            context=RuntimeAuthContext(harness="claude"),
        )
    message = str(exc.value)
    assert "anthropic/some-unknown-model" in message
    assert "openai/" not in message


async def test_bare_claude_alias_infers_anthropic_and_routes_through_the_gateway(
    fake_http, connection
):
    # F-031: a bare Claude alias from the curated Claude alias list is unambiguously Anthropic,
    # so the F-017 prefix rule must NOT reject it — provider inference still happens. The
    # gateway, not the SDK, decides whether the protocol is servable, so resolution routes.
    fake_http(
        connections, payload=[_provider_key("anthropic-prod", "anthropic", "sk-ant")]
    )
    # `opus[1m]` is no longer listed, but agents saved with it still infer Anthropic.
    for alias in ("haiku", "sonnet", "opus", "fable", "opus[1m]"):
        resolved = await VaultConnectionResolver(connection).resolve(
            model=ModelRef.coerce(alias),
            context=RuntimeAuthContext(harness="claude"),
        )
        assert resolved.provider == "anthropic", alias
        _assert_routed_through_gateway(resolved, namespace="standard", name="anthropic")


def test_saved_context_hint_alias_infers_anthropic_without_the_gateway():
    # Provider inference runs before any gateway routing, so an agent saved with `opus[1m]`
    # must still infer Anthropic when the deployment turns the gateway off.
    for alias in ("opus[1m]", "sonnet[1m]", "fable[1m]"):
        assert connections.infer_provider_from(ModelRef.coerce(alias)) == "anthropic", (
            alias
        )
    assert connections.infer_provider_from(ModelRef.coerce("nope[1m]")) is None


async def test_bare_claude_dated_id_infers_anthropic_and_routes_through_the_gateway(
    fake_http, connection
):
    # F-031: a bare dated Anthropic id (claude-opus-4-8) is also unambiguously Anthropic via the
    # claude-* naming convention, so provider inference still fires and the route resolves.
    fake_http(
        connections, payload=[_provider_key("anthropic-prod", "anthropic", "sk-ant")]
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef.coerce("claude-opus-4-8"),
        context=RuntimeAuthContext(harness="claude"),
    )
    assert resolved.provider == "anthropic"
    _assert_routed_through_gateway(resolved, namespace="standard", name="anthropic")


async def test_bare_model_matching_a_candidate_infers_the_provider(
    fake_http, connection
):
    # F-017: a bare model id still resolves when a vault candidate matches it by model id; the
    # provider is then inferred from the matched candidate. Only the no-match case fails loud.
    fake_http(
        connections,
        payload=[
            _custom_provider("my-gw", "openai", key="sk-gw", models=["gpt-4o-mini"])
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef.coerce("gpt-4o-mini"), context=_context()
    )
    _assert_routed_through_gateway(resolved, namespace="custom", name="my-gw")


@pytest.mark.parametrize("provider", ["openai", "openrouter"])
async def test_known_direct_custom_provider_uses_direct_deployment(
    fake_http, connection, provider
):
    # A named custom record for an OpenAI-shaped family still normalizes to `deployment
    # "direct"`, but the connected path now routes it through `custom/{slug}` on the
    # gateway rather than injecting the vault's provider-family env var.
    endpoint = "https://93.184.216.34/v1"
    model_id = "vendor/model-v1"
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "custom-direct",
                provider,
                key="provider-key",
                url=endpoint,
                models=[model_id],
            )
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("custom-direct", provider=provider, model=model_id),
        context=_context(),
    )

    assert resolved.provider == provider
    assert resolved.deployment == "direct"
    assert resolved.model == model_id
    assert resolved.input_modalities is None
    _assert_routed_through_gateway(resolved, namespace="custom", name="custom-direct")


async def test_known_direct_custom_provider_for_anthropic_routes_through_the_gateway(
    fake_http, connection
):
    # A named Anthropic custom record routes through the gateway's custom namespace like any
    # other custom connection; the gateway, not the SDK, decides the protocol.
    endpoint = "https://93.184.216.34/v1"
    model_id = "vendor/model-v1"
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "custom-direct",
                "anthropic",
                key="provider-key",
                url=endpoint,
                models=[model_id],
            )
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("custom-direct", provider="anthropic", model=model_id),
        context=_context(),
    )
    assert resolved.provider == "anthropic"
    _assert_routed_through_gateway(resolved, namespace="custom", name="custom-direct")


async def test_default_standard_key_outranks_custom_provider_model_list(
    fake_http, connection
):
    # #5117 bug 1: a custom provider advertising a model the standard key also serves must not
    # shadow that standard key on a slug-less default connection. A provider_key candidate holds
    # no model list, so matches_model() is always False for it — without ranking, the custom
    # provider's model-name match is the only pool and the standard key never gets considered.
    fake_http(
        connections,
        payload=[
            _provider_key("My OpenAI key", "openai", "sk-standard"),
            _custom_provider("my-gw", "openai", key="sk-gw", models=["gpt-4o-mini"]),
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef.coerce("gpt-4o-mini"), context=_context()
    )
    assert resolved.provider == "openai"
    assert resolved.env == {"OPENAI_API_KEY": "sk-standard"}


async def test_default_standard_key_outranks_custom_provider_with_explicit_prefix(
    fake_http, connection
):
    # Same ranking with the provider stated explicitly rather than inferred from the catalog.
    fake_http(
        connections,
        payload=[
            _provider_key("My OpenAI key", "openai", "sk-standard"),
            _custom_provider("my-gw", "openai", key="sk-gw", models=["gpt-4o-mini"]),
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(slug=None, provider="openai", model="gpt-4o-mini"),
        context=_context(),
    )
    assert resolved.env == {"OPENAI_API_KEY": "sk-standard"}


async def test_default_custom_provider_still_wins_without_a_matching_standard_key(
    fake_http, connection
):
    # Guards against over-narrowing: the ranking only applies when a standard key exists for the
    # model's OWN provider family. An unrelated family's key must not suppress the custom
    # provider that genuinely serves this model.
    fake_http(
        connections,
        payload=[
            _provider_key("My Anthropic key", "anthropic", "sk-ant"),
            _custom_provider("my-gw", "openai", key="sk-gw", models=["gpt-4o-mini"]),
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef.coerce("gpt-4o-mini"), context=_context()
    )
    assert resolved.env == {"OPENAI_API_KEY": "sk-gw"}


async def test_named_connection_still_narrows_by_model_id(fake_http, connection):
    # The named path is deliberately unchanged: naming a connection by slug must still select it
    # even when a standard key for the same provider family is present.
    fake_http(
        connections,
        payload=[
            _provider_key("My OpenAI key", "openai", "sk-standard"),
            _custom_provider("my-gw", "openai", key="sk-gw", models=["gpt-4o-mini"]),
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("my-gw", provider="openai", model="gpt-4o-mini"),
        context=_context(),
    )
    assert resolved.env == {"OPENAI_API_KEY": "sk-gw"}


async def test_default_two_standard_keys_with_a_custom_model_match_is_ambiguous(
    fake_http, connection
):
    # Consequence of the ranking, pinned deliberately: with two standard keys for the family the
    # ranked pool is genuinely ambiguous, so resolution fails loud instead of silently falling
    # through to the custom provider. Consistent with test_default_connection_ambiguous.
    fake_http(
        connections,
        payload=[
            _provider_key("openai-a", "openai", "sk-a"),
            _provider_key("openai-b", "openai", "sk-b"),
            _custom_provider("my-gw", "openai", key="sk-gw", models=["gpt-4o-mini"]),
        ],
    )
    with pytest.raises(AmbiguousConnectionError):
        await VaultConnectionResolver(connection).resolve(
            model=ModelRef.coerce("gpt-4o-mini"), context=_context()
        )


async def test_missing_named_connection_fails_loud(fake_http, connection):
    fake_http(connections, payload=[_provider_key("openai-prod", "openai", "sk-prod")])
    with pytest.raises(ConnectionNotFoundError):
        await VaultConnectionResolver(connection).resolve(
            model=_model("missing"), context=_context()
        )


async def test_provider_mismatch_fails_loud(fake_http, connection):
    fake_http(
        connections, payload=[_provider_key("anthropic-prod", "anthropic", "sk-ant")]
    )
    with pytest.raises(ProviderMismatchError):
        await VaultConnectionResolver(connection).resolve(
            model=_model("anthropic", provider="openai"), context=_context()
        )


async def test_custom_provider_snake_case_extras_normalize_for_bedrock(
    fake_http, connection
):
    # Bedrock extras normalize the same as any custom connection; the SDK routes it through
    # the gateway's custom namespace and leaves servability to the gateway.
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-bedrock",
                "bedrock",
                extras={
                    "aws_region_name": "us-east-1",
                    "aws_access_key_id": "AKIA",
                    "aws_secret_access_key": "secret",
                    "aws_session_token": "token",
                },
                models=["anthropic.claude-3-5-sonnet"],
            )
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(
            "my-bedrock", provider="anthropic", model="anthropic.claude-3-5-sonnet"
        ),
        context=RuntimeAuthContext(harness="claude"),
    )
    assert resolved.deployment == "bedrock"
    _assert_routed_through_gateway(resolved, namespace="custom", name="my-bedrock")


async def test_bedrock_bearer_token_routes_through_the_gateway(fake_http, connection):
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-bedrock",
                "bedrock",
                extras={
                    "aws_region_name": "eu-west-1",
                    "aws_bearer_token_bedrock": "bearer-token",
                },
                models=["anthropic.claude-3-5-sonnet"],
            )
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(
            "my-bedrock", provider="anthropic", model="anthropic.claude-3-5-sonnet"
        ),
        context=RuntimeAuthContext(harness="claude"),
    )
    assert resolved.deployment == "bedrock"
    _assert_routed_through_gateway(resolved, namespace="custom", name="my-bedrock")


async def test_custom_provider_vertex_snake_case_extras(fake_http, connection):
    # Vertex extras normalize the same as any custom connection and route through the
    # gateway's custom namespace.
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-vertex",
                "vertex_ai",
                extras={
                    "vertex_ai_project": "proj",
                    "vertex_ai_location": "us-central1",
                    "vertex_ai_credentials": "/adc.json",
                },
                models=["claude-sonnet-4"],
            )
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("my-vertex", provider="anthropic", model="claude-sonnet-4"),
        context=RuntimeAuthContext(harness="claude"),
    )
    assert resolved.deployment == "vertex_ai"
    _assert_routed_through_gateway(resolved, namespace="custom", name="my-vertex")


async def test_vertex_api_key_mode_is_rejected_as_out_of_scope(fake_http, connection):
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "vertex-key",
                "vertex_ai",
                extras={
                    "vertex_ai_location": "us-central1",
                    "GOOGLE_CLOUD_API_KEY": "vertex-key-value",
                },
                models=["gemini-model"],
            )
        ],
    )
    with pytest.raises(
        InvalidConnectionConfigurationError, match="Vertex API-key authentication"
    ):
        await VaultConnectionResolver(connection).resolve(
            model=_model("vertex-key", provider="gemini", model="gemini-model"),
            context=RuntimeAuthContext(harness="pi_core"),
        )


async def test_custom_gateway_api_key_from_extras_and_endpoint(fake_http, connection):
    # An explicit `provider="anthropic"` on the model makes this an Anthropic-shaped custom
    # gateway regardless of the vault row's own `data.kind`; it routes through the gateway's
    # custom namespace instead of injecting `ANTHROPIC_API_KEY`.
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "anthropic-gw",
                "custom",
                # Literal public IP so the SSRF guard's range check runs with no live DNS.
                url="https://93.184.216.34/v1",
                extras={"api_key": "sk-gw"},
                models=["gpt-5.5"],
            )
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("anthropic-gw", provider="anthropic", model="gpt-5.5"),
        context=RuntimeAuthContext(harness="claude"),
    )
    assert resolved.provider == "anthropic"
    _assert_routed_through_gateway(resolved, namespace="custom", name="anthropic-gw")


async def test_custom_provider_private_url_fails_loud_not_dropped(
    fake_http, connection
):
    # Decision 4: a chosen named custom connection whose endpoint is blocked must fail loud, not
    # silently continue endpoint-less onto a provider default. The error names the slug, points
    # at AGENTA_INSECURE_EGRESS_ALLOWED, and never carries the API key.
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "internal-gw",
                "custom",
                url="http://169.254.169.254/v1",
                extras={"api_key": "sk-gw"},
                models=["gpt-5.5"],
            )
        ],
    )
    with pytest.raises(ConnectionResolutionError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=_model("internal-gw", provider="anthropic", model="gpt-5.5"),
            context=RuntimeAuthContext(harness="claude"),
        )
    message = str(exc.value)
    assert "internal-gw" in message
    assert "AGENTA_INSECURE_EGRESS_ALLOWED" in message
    assert "sk-gw" not in message


async def test_custom_provider_loopback_url_fails_loud_not_dropped(
    fake_http, connection
):
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "loopback-gw",
                "custom",
                url="https://127.0.0.1/v1",
                extras={"api_key": "sk-gw"},
                models=["gpt-5.5"],
            )
        ],
    )
    with pytest.raises(ConnectionResolutionError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=_model("loopback-gw", provider="anthropic", model="gpt-5.5"),
            context=RuntimeAuthContext(harness="claude"),
        )
    assert "loopback-gw" in str(exc.value)


async def test_custom_provider_ssrf_guard_defaults_secure(fake_http, connection):
    from agenta.sdk.agents.platform import connections as connections_module

    assert connections_module.assert_endpoint_url_allowed.__module__.endswith(
        "utils.net"
    )

    fake_http(
        connections,
        payload=[
            _custom_provider(
                "private-gw",
                "custom",
                url="http://10.0.0.5/v1",
                extras={"api_key": "sk-gw"},
                models=["gpt-5.5"],
            )
        ],
    )
    # Blocked by default (secure) — and a chosen custom connection fails loud rather than
    # continuing endpoint-less.
    with pytest.raises(ConnectionResolutionError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=_model("private-gw", provider="anthropic", model="gpt-5.5"),
            context=RuntimeAuthContext(harness="claude"),
        )
    assert "AGENTA_INSECURE_EGRESS_ALLOWED" in str(exc.value)


async def test_openai_compatible_custom_normalizes_to_openai(fake_http, connection):
    # Decision 2: a provider-less named custom connection resolves to the openai provider family,
    # keeps deployment=custom and the exact model id + endpoint, and routes its key through
    # OPENAI_API_KEY only (the family's canonical env var). The connection slug stays identity,
    # never the provider family.
    endpoint = "https://93.184.216.34/v1"
    model_id = "qwen2.5-coder:7b"
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-ollama",
                "custom",
                key="sk-oai-compatible",
                url=endpoint,
                models=[model_id],
            )
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            model=model_id, connection={"mode": "agenta", "slug": "my-ollama"}
        ),
        context=_context(),
    )
    assert resolved.provider == "openai"
    assert resolved.deployment == "custom"
    assert resolved.model == model_id
    _assert_routed_through_gateway(resolved, namespace="custom", name="my-ollama")


async def test_openai_compatible_custom_missing_url_fails_loud(fake_http, connection):
    # Decision 4: an explicit named custom connection with no base URL fails loud (naming the
    # slug), rather than resolving with endpoint=None and letting the harness pick a default.
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-ollama",
                "custom",
                key="sk-oai-compatible",
                url=None,
                models=["qwen2.5-coder:7b"],
            )
        ],
    )
    with pytest.raises(ConnectionResolutionError) as exc:
        await VaultConnectionResolver(connection).resolve(
            model=ModelRef(
                model="qwen2.5-coder:7b",
                connection={"mode": "agenta", "slug": "my-ollama"},
            ),
            context=_context(),
        )
    message = str(exc.value)
    assert "my-ollama" in message
    assert "sk-oai-compatible" not in message


async def test_full_custom_model_key_selects_and_strips_to_backend_model(
    fake_http, connection
):
    # The full `slug/deployment/model` key still selects the right candidate and strips down
    # to the backend model id before it routes through the gateway's custom namespace.
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-bedrock",
                "bedrock",
                extras={
                    "aws_access_key_id": "AKIA",
                    "aws_secret_access_key": "secret",
                    "aws_region_name": "us-east-1",
                },
                models=["anthropic.claude-x"],
            )
        ],
    )
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef.coerce("my-bedrock/bedrock/anthropic.claude-x"),
        context=RuntimeAuthContext(harness="claude"),
    )
    assert resolved.deployment == "bedrock"
    assert resolved.model == "anthropic.claude-x"
    _assert_routed_through_gateway(resolved, namespace="custom", name="my-bedrock")


# ------------------------------------------ namespaced custom model keys (with a provider)

_GATEWAY_URL = "https://93.184.216.34/v1"
_BACKEND_MODEL = "vertex_ai/gemini-3.6-flash"


def _starter_credits(*, name: str = "Starter credits", model_keys=None) -> dict:
    """The seeded OpenAI-compatible gateway connection, addressed by its stable slug.

    Its stored ``model_keys`` are namespaced ``<name>/custom/<backend model>`` and carry no
    provider prefix, which is what the playground writes into the committed config.
    """
    return _custom_provider(
        name,
        "custom",
        key="sk-gateway",
        url=_GATEWAY_URL,
        models=[_BACKEND_MODEL],
        slug="starter-credits",
        model_keys=model_keys,
    )


async def test_namespaced_custom_model_key_strips_when_a_provider_is_set(
    fake_http, connection
):
    # The playground commits provider="openai" alongside the namespaced model id. The stored key
    # has no provider prefix, so matching and stripping must both compare the unprefixed
    # spelling; otherwise the connection matches but the upstream is asked for a model literally
    # named "Starter credits/custom/vertex_ai/gemini-3.6-flash".
    fake_http(connections, payload=[_starter_credits()])

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model=f"Starter credits/custom/{_BACKEND_MODEL}",
            connection={"mode": "agenta", "slug": "starter-credits"},
        ),
        context=_context(),
    )

    assert resolved.model == _BACKEND_MODEL
    assert resolved.provider == "openai"
    assert resolved.deployment == "custom"
    _assert_routed_through_gateway(resolved, namespace="custom", name="starter-credits")


async def test_namespaced_custom_model_key_strips_without_a_provider(
    fake_http, connection
):
    # The same config with no provider set already worked; pin it so the fix keeps both
    # spellings resolving to the same backend model id.
    fake_http(connections, payload=[_starter_credits()])

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            model=f"Starter credits/custom/{_BACKEND_MODEL}",
            connection={"mode": "agenta", "slug": "starter-credits"},
        ),
        context=_context(),
    )

    assert resolved.model == _BACKEND_MODEL
    assert resolved.provider == "openai"


async def test_namespaced_custom_model_key_strips_when_name_contains_slash(
    fake_http, connection
):
    name = "Starter/credits"
    model_key = f"{name}/custom/{_BACKEND_MODEL}"
    fake_http(
        connections,
        payload=[_starter_credits(name=name, model_keys=[model_key])],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model=model_key,
            connection={"mode": "agenta", "slug": "starter-credits"},
        ),
        context=_context(),
    )

    assert resolved.model == _BACKEND_MODEL


async def test_legacy_none_namespaced_custom_model_key_strips(fake_http, connection):
    # Rows written before the connection carried a name are namespaced with the literal
    # "None"; they must strip the same way.
    legacy_key = f"None/custom/{_BACKEND_MODEL}"
    fake_http(connections, payload=[_starter_credits(model_keys=[legacy_key])])

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model=legacy_key,
            connection={"mode": "agenta", "slug": "starter-credits"},
        ),
        context=_context(),
    )

    assert resolved.model == _BACKEND_MODEL


async def test_bare_backend_model_id_is_left_untouched(fake_http, connection):
    # A request that already names the backend model (slashes and all) must pass through
    # unchanged: there is no namespace to strip, and nothing may be cut off the front.
    fake_http(connections, payload=[_starter_credits()])

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model=_BACKEND_MODEL,
            connection={"mode": "agenta", "slug": "starter-credits"},
        ),
        context=_context(),
    )

    assert resolved.model == _BACKEND_MODEL


async def test_provider_key_model_id_is_unaffected(fake_http, connection):
    # A plain provider key stores no namespaced model keys; its model id must survive verbatim.
    fake_http(
        connections, payload=[_provider_key("My OpenAI key", "openai", "sk-prod")]
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("openai", provider="openai", model="gpt-5.5"),
        context=_context(),
    )

    assert resolved.model == "gpt-5.5"
    assert resolved.deployment == "direct"


def test_exact_namespaced_model_key_wins_over_an_alias():
    # A model id can also be a valid deployment-stripped alias. The exact committed key must win
    # so selection does not depend on set iteration order.
    exact_key = "bedrock/bedrock/bedrock/foo"
    alias_key = "bedrock/bedrock/foo"

    class _AliasFirstSet(set):
        def __iter__(self):
            return iter((alias_key, exact_key))

    candidate = connections._catalog(
        [
            _custom_provider(
                "bedrock",
                "bedrock",
                key="bedrock-token",
                extras={"aws_region_name": "us-east-1"},
                models=["foo", "bedrock/foo"],
                slug="bedrock",
                model_keys=[exact_key, alias_key],
            )
        ]
    )[0]
    candidate.model_keys = _AliasFirstSet({exact_key, alias_key})

    assert candidate.selected_model_id(ModelRef(model=exact_key)) == "bedrock/foo"


async def test_resolve_fails_loud_on_http_error(fake_http, connection):
    fake_http(connections, status=404)
    with pytest.raises(ConnectionResolutionError):
        await VaultConnectionResolver(connection).resolve(
            model=_model("missing"), context=_context()
        )


# The control-plane refusal envelope, end to end through the resolver. The resolver used to
# read only `response.status_code`, so an endpoint that simply did not exist reached the person
# running the agent as an unknown-invoke-error 500 carrying neither a code nor a message they
# could act on.
_NOT_FOUND_ENVELOPE = {
    "code": "endpoint_not_found",
    "message": "LLM endpoint not found: custom/absent-gw",
    "retryable": False,
    "next_step": "Register the endpoint, or name one that already exists.",
    "details": {"target": "custom/absent-gw"},
}


async def test_a_404_envelope_survives_into_the_typed_refusal(fake_http, connection):
    fake_http(connections, status=404, payload={"detail": _NOT_FOUND_ENVELOPE})

    with pytest.raises(GatewayConnectionRefusedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model("absent-gw"), context=_context()
        )

    error = raised.value
    # `failure_code` becomes the gateway's own code, so a client branches on the real cause.
    assert error.failure_code == "endpoint_not_found"
    assert str(error) == _NOT_FOUND_ENVELOPE["message"]
    # A refusal from our own control plane reads as a client error, like every other
    # resolution failure, while the gateway's own status stays available for diagnosis.
    assert error.status_code == 422
    assert error.gateway_status == 404
    assert error.error_detail == _NOT_FOUND_ENVELOPE


async def test_a_422_envelope_survives_into_the_typed_refusal(fake_http, connection):
    envelope = {
        "code": "gateway_provider_required",
        "message": (
            "A gateway connection needs a provider or a connection name; "
            "the request carried only a model."
        ),
        "retryable": False,
        "next_step": "Send a provider_key, or name the connection to resolve.",
    }
    fake_http(connections, status=422, payload={"detail": envelope})

    with pytest.raises(GatewayConnectionRefusedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model("absent-gw"), context=_context()
        )

    error = raised.value
    assert error.failure_code == "gateway_provider_required"
    assert str(error) == envelope["message"]
    assert error.status_code == 422
    assert error.error_detail == envelope


async def test_a_bare_string_detail_still_carries_a_code_and_the_message(
    fake_http, connection
):
    """A route that has not adopted the envelope must still beat a status number.

    There is no code to recover here, so the class's own slug stands in — but the gateway's
    sentence reaches the user, which is the half that tells them what to fix.
    """
    fake_http(
        connections,
        status=404,
        payload={"detail": "LLM endpoint not found: custom/absent-gw"},
    )

    with pytest.raises(GatewayConnectionRefusedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model("absent-gw"), context=_context()
        )

    error = raised.value
    assert error.failure_code == "gateway_connection_refused"
    assert str(error) == "LLM endpoint not found: custom/absent-gw"
    assert error.error_detail == {
        "code": "gateway_connection_refused",
        "message": "LLM endpoint not found: custom/absent-gw",
        "retryable": False,
    }


async def test_a_control_plane_fault_keeps_a_server_status(fake_http, connection):
    """A 5xx is the one case that IS a server fault, so it must not be reported as a 422."""
    fake_http(
        connections,
        status=500,
        payload={
            "detail": {
                "message": "An unexpected error occurred. Please try again later.",
                "operation_id": "resolve_agent_connection",
            }
        },
    )

    with pytest.raises(GatewayConnectionRefusedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model("absent-gw"), context=_context()
        )

    error = raised.value
    assert error.status_code == 502
    assert error.gateway_status == 500
    assert str(error) == "An unexpected error occurred. Please try again later."
    assert error.failure_code == "gateway_connection_refused"


async def test_an_unreadable_refusal_body_still_names_the_status(fake_http, connection):
    """No JSON, no detail: the old message is the floor, never a traceback."""
    fake_http(connections, status=403, payload={})

    with pytest.raises(GatewayConnectionRefusedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model("absent-gw"), context=_context()
        )

    assert str(raised.value) == "connection resolution failed (HTTP 403)"
    assert raised.value.error_detail["code"] == "gateway_connection_refused"


async def test_resolve_fails_loud_on_network_exception(fake_http, connection):
    fake_http(connections, raises=RuntimeError("network down"))
    with pytest.raises(ConnectionResolutionError):
        await VaultConnectionResolver(connection).resolve(
            model=_model(), context=_context()
        )


async def test_resolve_without_api_base_fails_loud(fake_http):
    with pytest.raises(ConnectionResolutionError):
        await VaultConnectionResolver(PlatformConnection()).resolve(
            model=_model(), context=_context()
        )


async def test_saved_slug_selects_one_of_two_keys_for_one_provider(
    fake_http, connection
):
    fake_http(
        connections,
        payload=[
            _provider_key("OpenAI", "openai", "sk-first", slug="openai-aaaaaaaaaaaa"),
            _provider_key(
                "OpenAI 2", "openai", "sk-second", slug="openai-2-bbbbbbbbbbbb"
            ),
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("openai-2-bbbbbbbbbbbb"), context=_context()
    )

    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_a_slugged_record_still_resolves_provider_only_when_unique(
    fake_http, connection
):
    fake_http(
        connections,
        payload=[
            _provider_key("OpenAI", "openai", "sk-one", slug="openai-aaaaaaaaaaaa")
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model(slug=None), context=_context()
    )

    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_legacy_record_without_a_slug_stays_addressable_by_provider(
    fake_http, connection
):
    fake_http(connections, payload=[_provider_key("My key", "openai", "sk-legacy")])

    # Both the provider-only default and the provider-as-slug form existing agent
    # configurations committed still reach the record.
    for model in (_model(slug=None), _model("openai")):
        resolved = await VaultConnectionResolver(connection).resolve(
            model=model, context=_context()
        )
        _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


def test_saved_models_and_harnesses_are_carried_on_the_candidate():
    catalog = connections._catalog(
        [
            _provider_key(
                "OpenAI",
                "openai",
                "sk-one",
                slug="openai-aaaaaaaaaaaa",
                models=["gpt-5.6-luna", "gpt-5.6-sol"],
                harnesses=["pi_core", "codex"],
            ),
            _provider_key("Legacy", "anthropic", "sk-ant"),
        ]
    )

    saved, legacy = catalog
    assert saved.slug == "openai-aaaaaaaaaaaa"
    assert saved.models == ["gpt-5.6-luna", "gpt-5.6-sol"]
    assert saved.harnesses == ["pi_core", "codex"]
    # A record that saved nothing must stay distinguishable from one that saved an empty
    # list: the first uses Agenta's defaults, the second offers no models at all.
    assert legacy.slug == "anthropic"
    assert legacy.models is None
    assert legacy.harnesses is None
    assert (
        connections._catalog([_provider_key("None", "groq", "k", models=[])])[0].models
        == []
    )


async def test_saved_models_do_not_filter_resolution_yet(fake_http, connection):
    fake_http(
        connections,
        payload=[
            _provider_key(
                "OpenAI",
                "openai",
                "sk-one",
                slug="openai-aaaaaaaaaaaa",
                models=["gpt-5.6-luna"],
                harnesses=["codex"],
            )
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_model("openai-aaaaaaaaaaaa"), context=_context()
    )

    # The request asks for a model outside the saved list on a harness outside the saved
    # set; enforcement belongs to a later slice, so resolution must not start filtering here.
    assert resolved.model == "gpt-5.5"
    _assert_routed_through_gateway(resolved, namespace="standard", name="openai")


async def test_custom_connection_resolves_by_its_stored_slug(fake_http, connection):
    # The slug is identity, so renaming the connection must not move it: the record answers to
    # its stored slug even though the display name now says something else.
    endpoint = "https://93.184.216.34/v1"
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "Renamed gateway",
                "custom",
                key="sk-gw",
                url=endpoint,
                models=["qwen2.5-coder:7b"],
                slug="my-gateway-abcdef123456",
            )
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            model="qwen2.5-coder:7b",
            connection={"mode": "agenta", "slug": "my-gateway-abcdef123456"},
        ),
        context=_context(),
    )

    assert resolved.deployment == "custom"
    # The gateway route is composed from the connection's stable slug, not its display name
    # (which the endpoint's own stored URL — dropped from the resolved output now that the
    # gateway holds the secret and dials the upstream — used to carry).
    _assert_routed_through_gateway(
        resolved, namespace="custom", name="my-gateway-abcdef123456"
    )


async def test_legacy_custom_connection_without_a_slug_resolves_by_name(
    fake_http, connection
):
    endpoint = "https://93.184.216.34/v1"
    fake_http(
        connections,
        payload=[
            _custom_provider(
                "my-gateway",
                "custom",
                key="sk-legacy",
                url=endpoint,
                models=["qwen2.5-coder:7b"],
            )
        ],
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            model="qwen2.5-coder:7b",
            connection={"mode": "agenta", "slug": "my-gateway"},
        ),
        context=_context(),
    )

    _assert_routed_through_gateway(resolved, namespace="custom", name="my-gateway")


def test_a_slugged_custom_record_keeps_its_model_key_namespace():
    # Stored model keys are namespaced by the display name, so a committed model selector must
    # keep matching after the record gained a slug.
    candidate = connections._catalog(
        [
            _custom_provider(
                "my-bedrock",
                "bedrock",
                models=["anthropic.claude-3"],
                slug="my-bedrock-abcdef123456",
            )
        ]
    )[0]

    assert candidate.slug == "my-bedrock-abcdef123456"
    assert candidate.model_keys == {"my-bedrock/bedrock/anthropic.claude-3"}


# ------------------------------------------------ hosted subscription (self_managed + slug)


def _subscription_secret(
    *,
    slug: str = "chatgpt",
    state: str = "ready",
    login: dict | None = _SENTINEL_LOGIN,
) -> dict:
    """A `subscription_provider` record as the vault returns it WITH the resolve grant."""
    return {
        "id": "0199-secret-id",
        "slug": slug,
        "kind": "subscription_provider",
        "header": {"name": "ChatGPT"},
        "data": {
            "provider": "chatgpt",
            "harnesses": ["pi_core"],
            "models": ["gpt-5.5"],
            "login": _READY_LOGIN if login is _SENTINEL_LOGIN else login,
            "login_version": 3,
            "login_generation": 1,
            "login_state": state,
        },
    }


def _subscription_model(slug: str | None = "chatgpt") -> ModelRef:
    connection: dict = {"mode": "self_managed"}
    if slug is not None:
        connection["slug"] = slug
    return ModelRef(provider="openai-codex", model="gpt-5.5", connection=connection)


async def test_subscription_resolves_to_runtime_provided_with_the_login(
    fake_http, connection
):
    capture = fake_http(connections, payload=[_subscription_secret()])

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_subscription_model(), context=_context()
    )

    # The harness still owns authentication, so nothing is bound to an env var.
    assert resolved.credential_mode == "runtime_provided"
    assert resolved.credentials == []
    assert resolved.environment == {}
    # Pi reaches the ChatGPT subscription under its own provider family.
    assert resolved.provider == "openai-codex"
    assert resolved.model == "gpt-5.5"
    assert resolved.subscription is not None
    assert resolved.subscription.id == "0199-secret-id"
    assert resolved.subscription.slug == "chatgpt"
    assert resolved.subscription.provider == "chatgpt"
    assert resolved.subscription.version == 3
    assert resolved.subscription.generation == 1
    assert resolved.subscription.login == _READY_LOGIN
    # A named self-managed connection reads the VAULT. It must not go to
    # `POST /gateways/llms/resolve`: that endpoint answers with a gateway route, and a
    # subscription has none — the harness authenticates itself.
    assert capture["method"] == "GET"
    assert capture["url"] == "https://api.x/api/secrets/"


@pytest.mark.parametrize("harness", ["codex", "claude_code", None])
async def test_a_subscription_on_another_harness_fails_loud(
    fake_http, connection, harness
):
    """Only Pi can consume the ChatGPT login.

    Codex refuses a login file without an `id_token`, which this credential never carries.
    Handing it over anyway would start a run that authenticates with nothing and reports a
    provider auth error the person cannot act on.
    """
    fake_http(connections, payload=[_subscription_secret()])

    with pytest.raises(SubscriptionNotSupportedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=ModelRef(
                provider="openai",
                model="gpt-5.5",
                connection={"mode": "self_managed", "slug": "chatgpt"},
            ),
            context=RuntimeAuthContext(harness=harness, backend="local"),
        )

    assert raised.value.status_code == 422
    assert "Pi harness" in str(raised.value)
    assert _READY_LOGIN["access"] not in str(raised.value)


@pytest.mark.parametrize(
    "payload_kwargs",
    [
        {"state": "pending_login"},
        {"state": "needs_login"},
        {"login": None},
    ],
    ids=["pending", "needs_login", "no_login"],
)
async def test_subscription_without_a_ready_login_fails_loud(
    fake_http, connection, payload_kwargs
):
    fake_http(connections, payload=[_subscription_secret(**payload_kwargs)])

    with pytest.raises(SubscriptionLoginRequiredError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_subscription_model(), context=_context()
        )

    assert raised.value.failure_code == "subscription_login_required"
    assert raised.value.status_code == 422
    assert str(raised.value) == (
        "The ChatGPT sign-in is not ready. Sign in from AI providers."
    )


async def test_subscription_with_an_unknown_slug_names_the_connection(
    fake_http, connection
):
    """A name the project does not hold is a config problem, not a sign-in problem.

    It used to raise the sign-in error, which sent a user with a typo to the AI providers
    page to sign in again. No sign-in can fix a name.
    """
    fake_http(connections, payload=[_subscription_secret(slug="other")])

    with pytest.raises(SubscriptionConnectionMissingError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_subscription_model(), context=_context()
        )

    assert raised.value.failure_code == "subscription_connection_missing"
    assert raised.value.status_code == 422
    # Neutral: a row that does not exist has no provider to name.
    assert str(raised.value) == (
        "No subscription connection named 'chatgpt'. "
        "Check the agent's model connection."
    )
    # Not the sign-in error: a client keys its "Sign in again" verb on that one.
    assert not isinstance(raised.value, SubscriptionLoginRequiredError)


# Shaped like a `claude setup-token` value. Not a real credential.
_CLAUDE_TOKEN = "sk-ant-oat01-test-token"


def _claude_secret(*, state: str = "ready", provider: str = "claude") -> dict:
    return {
        "id": "0199-claude-id",
        "slug": provider,
        "kind": "subscription_provider",
        "header": {"name": "Claude"},
        "data": {
            "provider": provider,
            "harnesses": ["claude"],
            "models": ["sonnet"],
            "login": {"type": "oauth_token", "access": _CLAUDE_TOKEN},
            "login_version": 1,
            "login_generation": 1,
            "login_state": state,
        },
    }


def _claude_model(slug: str = "claude") -> ModelRef:
    return ModelRef(
        provider="anthropic",
        model="sonnet",
        connection={"mode": "self_managed", "slug": slug},
    )


async def test_a_claude_subscription_resolves_to_the_claude_code_token(
    fake_http, connection
):
    fake_http(connections, payload=[_claude_secret()])

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_claude_model(),
        context=RuntimeAuthContext(harness="claude", backend="local"),
    )

    # The token never refreshes, so it rides as an ordinary credential, not a login block.
    assert resolved.credential_mode == "env"
    assert resolved.subscription is None
    assert resolved.provider == "anthropic"
    assert resolved.model == "sonnet"
    assert _credential_environment(resolved) == {
        "CLAUDE_CODE_OAUTH_TOKEN": _CLAUDE_TOKEN
    }
    [credential] = resolved.credentials
    assert credential.usage == "opaque_http"


@pytest.mark.parametrize("harness", ["pi_core", "codex", None])
async def test_a_claude_subscription_on_another_harness_names_claude_code(
    fake_http, connection, harness
):
    fake_http(connections, payload=[_claude_secret()])

    with pytest.raises(SubscriptionNotSupportedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_claude_model(),
            context=RuntimeAuthContext(harness=harness, backend="local"),
        )

    assert raised.value.status_code == 422
    assert "A Claude subscription runs on the Claude Code harness only" in str(
        raised.value
    )
    assert _CLAUDE_TOKEN not in str(raised.value)


async def test_a_chatgpt_subscription_on_claude_code_names_pi(fake_http, connection):
    fake_http(connections, payload=[_subscription_secret()])

    with pytest.raises(SubscriptionNotSupportedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_subscription_model(),
            context=RuntimeAuthContext(harness="claude", backend="local"),
        )

    assert "A ChatGPT subscription runs on the Pi harness only" in str(raised.value)


async def test_a_claude_subscription_without_a_token_names_claude(
    fake_http, connection
):
    fake_http(connections, payload=[_claude_secret(state="pending_login")])

    with pytest.raises(SubscriptionLoginRequiredError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_claude_model(),
            context=RuntimeAuthContext(harness="claude", backend="local"),
        )

    assert str(raised.value) == (
        "The Claude subscription is not connected. "
        "Paste a token from `claude setup-token` in AI providers."
    )


async def test_a_subscription_provider_this_sdk_does_not_know_fails_loud(
    fake_http, connection
):
    fake_http(connections, payload=[_claude_secret(provider="gemini")])

    with pytest.raises(SubscriptionNotSupportedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_claude_model(slug="gemini"),
            context=RuntimeAuthContext(harness="claude", backend="local"),
        )

    assert "cannot run a gemini subscription" in str(raised.value)


async def test_subscription_error_never_names_the_login(fake_http, connection):
    fake_http(connections, payload=[_subscription_secret(state="needs_login")])

    with pytest.raises(SubscriptionLoginRequiredError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_subscription_model(), context=_context()
        )

    message = str(raised.value)
    assert "access-token" not in message
    assert "refresh-token" not in message


async def test_self_managed_without_a_slug_still_skips_the_vault(fake_http):
    # The mounted-login path is unchanged: no slug, no fetch, no subscription block.
    resolved = await VaultConnectionResolver(PlatformConnection()).resolve(
        model=_subscription_model(slug=None), context=_context()
    )

    assert resolved.credential_mode == "runtime_provided"
    assert resolved.subscription is None
    assert resolved.provider == "openai-codex"


async def test_a_hosted_subscription_never_takes_the_gateway_route(
    fake_http, connection
):
    """The regression: a named self-managed connection went to `POST /gateways/llms/resolve`.

    That endpoint answers with the dict shape below, which the SDK turns into a gateway route.
    A subscription has no route — the harness signs itself in — so taking it either discarded
    the login and handed the harness a connection it cannot use, or the API refused outright
    because no endpoint row exists for a subscription slug. The tests that covered hosted
    subscriptions all fed the LIST shape, which only the vault read and the plane-disabled
    fallback return, so nothing caught it.

    The payload here is what a live API actually answers, and the assertion is that the SDK
    never asks for it in the first place.
    """
    capture = fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "standard",
                "name": "openai",
                "provider_key": "openai",
                "deployment_kind": "direct",
                "model": "gpt-5.5",
            }
        },
    )

    with pytest.raises(ConnectionResolutionError):
        # The vault read is what this connection makes, and this fake answers it with a dict.
        # Failing loudly here is the point: it proves the request went to the vault, because a
        # gateway resolve would have parsed this payload happily and returned a route.
        await VaultConnectionResolver(connection).resolve(
            model=_subscription_model(), context=_context()
        )

    assert capture["method"] == "GET"
    assert capture["url"] == "https://api.x/api/secrets/"


@pytest.mark.parametrize("gateway_response", [True, False])
@pytest.mark.parametrize("slug", ["starter-credits", "my-vision-proxy"])
@pytest.mark.parametrize(
    "upstream_model,expected",
    [
        ("vertex_ai/gemini-3.7-flash", ["text", "image"]),
        ("vertex_ai/gemini-3.6-flash", ["text", "image"]),
        ("anthropic/claude-sonnet-5-5", ["text", "image"]),
        ("mistral/codestral-latest", ["text"]),
        ("vertex_ai/unknown-model", None),
    ],
)
async def test_custom_connection_preserves_catalog_capabilities(
    fake_http, connection, gateway_response, slug, upstream_model, expected
):
    payload = (
        {
            "connection": {
                "namespace": "custom",
                "name": slug,
                "provider_key": "openai",
                "deployment_kind": "custom",
                "model": upstream_model,
            }
        }
        if gateway_response
        else [
            _custom_provider(
                "Agenta",
                "custom",
                key="sk-proxy",
                url=_GATEWAY_URL,
                models=[upstream_model],
                slug=slug,
            )
        ]
    )
    fake_http(connections, payload=payload)
    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            model=f"Agenta/custom/{upstream_model}",
            connection={"mode": "agenta", "slug": slug},
        ),
        context=_context(),
    )
    assert resolved.provider == "openai"
    assert resolved.model == upstream_model
    assert resolved.input_modalities == expected
    _assert_routed_through_gateway(resolved, namespace="custom", name=slug)


# -- M2: a refused run credential is one clear 403 access_denied (QA D7) ----------

_DENIAL = {
    "detail": {
        "code": "access_denied",
        "message": "Access denied: the user this runs as is not a member of the project.",
        "retryable": False,
        "next_step": "Ask a project admin for access.",
        "details": {"reason": "not_member", "principal_kind": "human"},
    }
}


async def test_a_refused_gateway_mint_is_access_denied(fake_http, connection):
    from agenta.sdk.agents.connections import ConnectionAccessDeniedError

    fake_http(connections, status=403, payload=_DENIAL)
    with pytest.raises(ConnectionAccessDeniedError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model(), context=_context()
        )
    error = raised.value
    assert error.status_code == 403
    assert error.failure_code == "access_denied"
    assert error.error_detail["details"]["reason"] == "not_member"
    assert "not a member" in str(error)


@pytest.mark.parametrize("status", [403])
async def test_a_refused_vault_read_is_access_denied_not_500(
    fake_http, connection, status
):
    from agenta.sdk.agents.connections import ConnectionAccessDeniedError

    fake_http(connections, status=status, payload={"detail": "Forbidden"})
    with pytest.raises(ConnectionAccessDeniedError) as raised:
        await VaultConnectionResolver(connection)._resolve_from_vault(
            api_base="https://api.x/api",
            authorization="Secret tok",
            model=_model(),
            context=_context(),
        )
    assert raised.value.status_code == 403
    assert raised.value.error_detail["code"] == "access_denied"


async def test_a_refused_run_reaches_the_caller_as_403():
    """The normalizer keeps a refused run credential a 403 `access_denied` (other
    downstream 401/403 become 424)."""

    from agenta.sdk.agents.connections import ConnectionAccessDeniedError
    from agenta.sdk.middlewares.running.normalizer import NormalizerMiddleware

    normalizer = NormalizerMiddleware.__new__(NormalizerMiddleware)
    normalizer._correlation_ids = lambda: (None, None, None)
    response = await normalizer._normalize_exception(
        ConnectionAccessDeniedError.from_response(status_code=403, body=_DENIAL)
    )
    assert response.status.code == 403
    assert response.status.failure_code == "access_denied"
    assert "not a member" in response.status.message

    class _Other(Exception):
        status_code = 403

    other = await normalizer._normalize_exception(_Other("downstream"))
    assert other.status.code == 424


@pytest.mark.parametrize(
    "body",
    [
        {"detail": {"code": "missing_principal", "message": "no principal"}},
        {"detail": {"message": "Unauthorized"}},
    ],
)
async def test_a_401_is_not_an_access_refusal(fake_http, connection, body):
    """An expired or principal-less credential keeps its own failure, not a 403."""

    from agenta.sdk.agents.connections import (
        ConnectionAccessDeniedError,
        ConnectionResolutionError,
    )

    fake_http(connections, status=401, payload=body)
    with pytest.raises(ConnectionResolutionError) as raised:
        await VaultConnectionResolver(connection)._resolve_from_vault(
            api_base="https://api.x/api",
            authorization="Secret tok",
            model=_model(),
            context=_context(),
        )
    assert not isinstance(raised.value, ConnectionAccessDeniedError)


async def test_a_builtin_gemini_route_carries_the_native_protocol_to_the_runner(
    fake_http, connection
):
    # The gateway also serves the built-in Gemini route natively. The hint rides to the runner,
    # while the base URL stays the OpenAI-compatible route for a runner that ignores it.
    fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "builtin",
                "name": "agenta",
                "provider_key": "openai",
                "deployment_kind": "custom",
                "model": "google/gemini-3.8-flash",
                "protocol": "gemini",
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model="google/gemini-3.8-flash",
            connection={"mode": "agenta", "slug": "agenta", "namespace": "builtin"},
        ),
        context=_context(),
    )

    assert resolved.protocol == "gemini"
    assert resolved.endpoint.base_url.endswith("/gateways/llms/builtin/agenta/v1")
    assert resolved.to_wire()["protocol"] == "gemini"


async def test_a_route_without_a_protocol_puts_none_on_the_wire(fake_http, connection):
    fake_http(
        connections,
        payload={
            "connection": {
                "namespace": "builtin",
                "name": "agenta",
                "provider_key": "openai",
                "deployment_kind": "custom",
                "model": "google/gemini-3.8-flash",
                "protocol": None,
            }
        },
    )

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="openai",
            model="google/gemini-3.8-flash",
            connection={"mode": "agenta", "slug": "agenta", "namespace": "builtin"},
        ),
        context=_context(),
    )

    assert resolved.protocol is None
    assert "protocol" not in resolved.to_wire()


# ------------------------------------- organization subscription login (M5)


def _organization_subscription_model(slug: str = "chatgpt", provider="openai-codex"):
    return ModelRef(
        provider=provider,
        model="gpt-5.5",
        connection={"mode": "self_managed", "slug": slug, "scope": "organization"},
    )


async def test_an_organization_subscription_reads_its_own_route_and_rides_its_own_wire_key(
    fake_http, connection
):
    secret = _subscription_secret()
    secret["owner"] = {"kind": "organization", "id": "org-1"}
    capture = fake_http(connections, payload=secret)

    resolved = await VaultConnectionResolver(connection).resolve(
        model=_organization_subscription_model(), context=_context()
    )

    # Never the plaintext vault list: the API releases the login to the run's credential
    # on the organization scope of the secret read.
    assert capture["method"] == "GET"
    assert capture["url"] == "https://api.x/api/secrets/chatgpt?scope=organization"
    assert resolved.credential_mode == "runtime_provided"
    assert resolved.subscription is not None
    assert resolved.subscription.owner == "organization"
    assert resolved.subscription.login == _READY_LOGIN
    wire = resolved.to_wire()
    # A runner older than M5 does not read this key; it sees only the fence in
    # `subscription`, an unusable subscription, and refuses the run.
    assert wire["subscription"] == {"fence": "organization"}
    assert wire["organizationSubscription"]["slug"] == "chatgpt"


async def test_a_project_subscription_keeps_the_subscription_wire_key(
    fake_http, connection
):
    fake_http(connections, payload=[_subscription_secret()])
    resolved = await VaultConnectionResolver(connection).resolve(
        model=_subscription_model(), context=_context()
    )
    wire = resolved.to_wire()
    assert "organizationSubscription" not in wire
    assert wire["subscription"]["slug"] == "chatgpt"


async def test_a_missing_organization_subscription_is_typed(fake_http, connection):
    fake_http(connections, status=404, payload={"detail": "Secret not found"})
    with pytest.raises(SubscriptionConnectionMissingError):
        await VaultConnectionResolver(connection).resolve(
            model=_organization_subscription_model(), context=_context()
        )


async def test_an_organization_claude_login_resolves_like_a_project_one(
    fake_http, connection
):
    """An organization Claude login resolves exactly like a project Claude login: the
    setup-token travels as an ordinary credential, on every engine. Only the route that
    released it differs."""
    secret = _claude_secret()
    secret["owner"] = {"kind": "organization", "id": "org-1"}
    capture = fake_http(connections, payload=secret)

    resolved = await VaultConnectionResolver(connection).resolve(
        model=ModelRef(
            provider="anthropic",
            model="sonnet",
            connection={
                "mode": "self_managed",
                "slug": "claude",
                "scope": "organization",
            },
        ),
        context=RuntimeAuthContext(harness="claude", backend="daytona"),
    )

    assert capture["url"] == "https://api.x/api/secrets/claude?scope=organization"
    assert resolved.credential_mode == "env"
    assert resolved.subscription is None
    assert _credential_environment(resolved) == {
        "CLAUDE_CODE_OAUTH_TOKEN": _CLAUDE_TOKEN
    }
    wire = resolved.to_wire()
    assert "organizationSubscription" not in wire
    assert "subscription" not in wire


async def test_an_ambiguous_gateway_resolve_is_the_direct_routes_error(
    fake_http, connection
):
    # The gateway applies the direct route's rule (`unnamed_connection_id`). When it cannot
    # pick, the agent fails with the same error type and text as on the direct route.
    direct = AmbiguousConnectionError(provider="openai", candidates=["b-1", "a-1"])
    fake_http(
        connections,
        status=422,
        payload={
            "detail": {
                "code": "ambiguous_connection",
                "message": str(direct),
                "retryable": False,
                "details": {"provider": "openai", "candidates": ["a-1", "b-1"]},
            }
        },
    )
    with pytest.raises(AmbiguousConnectionError) as raised:
        await VaultConnectionResolver(connection).resolve(
            model=_model(slug=None), context=_context()
        )
    assert str(raised.value) == str(direct)
    assert raised.value.status_code == 422
    assert raised.value.candidates == ["a-1", "b-1"]


def test_unnamed_connection_id_names_the_record_the_direct_route_uses():
    first = _provider_key("a", "openai", "sk-a", slug="a-1")
    second = _provider_key("b", "openai", "sk-b", slug="b-1", models=["gpt-5.5"])
    first["id"], second["id"] = "id-a", "id-b"

    assert (
        connections.unnamed_connection_id(
            secrets=[first, second], model=ModelRef(provider="openai", model="gpt-5.5")
        )
        == "id-b"
    )
