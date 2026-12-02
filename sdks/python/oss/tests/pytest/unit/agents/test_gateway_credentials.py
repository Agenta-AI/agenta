"""The gateway-credentials field, from the producer side (wave 2's seed, D36 and D37).

The specific failure the shape invites is a silent drop: a field that validates in the SDK,
serializes, and never arrives. So the assertion that matters is against the shared golden
`model_connection.gateway.json`, which the runner asserts too
(`services/runner/tests/unit/gateway-credentials.test.ts`) — one anchor, both legs.
"""

import pytest

from agenta.sdk.agents.connections.endpoints import (
    build_gateway_resolved_connection,
)
from agenta.sdk.agents.connections.errors import GatewayInsecureEndpointError
from agenta.sdk.agents.connections.models import (
    Endpoint,
    EnvironmentCredentialBinding,
    GatewayCredentials,
    ResolvedConnection,
    ResolvedCredential,
    _own_api_origin,
    is_effective_https_endpoint,
)

_GATEWAY_URL = "https://gateway.example.com/gateways/llms/standard/openai"


def _connection(**overrides) -> ResolvedConnection:
    fields = {
        "provider": "openai",
        "model": "gpt-5.5",
        "deployment": "custom",
        "credential_mode": "none",
        "endpoint": Endpoint(base_url=_GATEWAY_URL),
        "gateway_credentials": GatewayCredentials(
            value="ApiKey mock-gateway-credentials"
        ),
    }
    fields.update(overrides)
    return ResolvedConnection(**fields)


def test_wire_matches_the_shared_golden(golden):
    assert _connection().to_wire() == golden("model_connection.gateway.json")


def test_the_header_is_materialized_and_the_environment_is_not():
    connection = _connection()

    assert connection.plaintext_headers() == {
        "X-AG-Credentials": "ApiKey mock-gateway-credentials"
    }
    assert connection.plaintext_environment() == {}


def test_a_dump_never_carries_the_value():
    dumped = _connection().model_dump()

    assert dumped["gateway_credentials"]["value"] == "**********"
    assert "mock-gateway-credentials" not in repr(_connection())


def test_the_provider_secret_stays_its_own_field():
    """D36: our credentials and a provider's secret are not interchangeable."""
    connection = _connection(
        credential_mode="env",
        credentials=[
            ResolvedCredential(
                binding=EnvironmentCredentialBinding(name="OPENAI_API_KEY"),
                value="sk-provider",
                usage="opaque_http",
            )
        ],
    )

    assert connection.plaintext_environment() == {"OPENAI_API_KEY": "sk-provider"}
    assert connection.plaintext_headers() == {
        "X-AG-Credentials": "ApiKey mock-gateway-credentials"
    }


@pytest.mark.parametrize("value", ["", "   "])
def test_an_empty_header_name_is_refused(value):
    with pytest.raises(ValueError):
        GatewayCredentials(header=value, value="ApiKey something")


def test_an_empty_value_is_refused():
    with pytest.raises(ValueError):
        GatewayCredentials(value="")


def test_plain_http_to_a_remote_host_is_refused():
    with pytest.raises(ValueError):
        _connection(endpoint=Endpoint(base_url="http://gateway.example.com/gateways"))


@pytest.mark.parametrize(
    "base_url",
    [
        "http://localhost:8000/gateways",
        "http://127.0.0.1:8000/gateways",
        "http://host.docker.internal:8000/gateways",
    ],
)
def test_local_development_host_is_exempt_from_https(base_url):
    """D37: a bearer never crosses plaintext to a remote host."""
    assert _connection(endpoint=Endpoint(base_url=base_url)).plaintext_headers()


def test_the_loopback_exemption_covers_the_provider_secret_too():
    """The runner re-validates; an SDK that accepted more than the runner would strand a run."""
    connection = _connection(
        endpoint=Endpoint(base_url="http://localhost:8000/gateways"),
        credential_mode="env",
        credentials=[
            ResolvedCredential(
                binding=EnvironmentCredentialBinding(name="OPENAI_API_KEY"),
                value="sk-provider",
                usage="opaque_http",
            )
        ],
    )

    assert connection.plaintext_environment() == {"OPENAI_API_KEY": "sk-provider"}


# --------------------------------------------------------------------------------------- #
# Plain http to the install's own API address. Every case sets `AGENTA_API_URL` and
# `DOCKER_NETWORK_MODE` explicitly: the ambient values are whatever env file the shell loaded.
# --------------------------------------------------------------------------------------- #

_LAN_API = "http://10.0.0.5/api"
_LAN_ROUTE = "http://10.0.0.5/api/gateways/llms/standard/openai/v1"


@pytest.fixture
def api_url(monkeypatch):
    monkeypatch.delenv("DOCKER_NETWORK_MODE", raising=False)

    def _set(value):
        if value is None:
            monkeypatch.delenv("AGENTA_API_URL", raising=False)
        else:
            monkeypatch.setenv("AGENTA_API_URL", value)

    return _set


def test_plain_http_to_the_own_api_address_is_accepted(api_url):
    api_url(_LAN_API)

    connection = _connection(endpoint=Endpoint(base_url=_LAN_ROUTE))

    assert connection.plaintext_headers() == {
        "X-AG-Credentials": "ApiKey mock-gateway-credentials"
    }


def test_an_explicit_default_port_is_the_same_origin(api_url):
    api_url("http://10.0.0.5:80/api")

    assert is_effective_https_endpoint(_LAN_ROUTE, allow_own_api_http=True)


@pytest.mark.parametrize(
    "route",
    [
        # Another host.
        "http://203.0.113.10/api/gateways/llms/standard/openai/v1",
        # The same host on another port.
        "http://10.0.0.5:8080/api/gateways/llms/standard/openai/v1",
        # A host that only shares a prefix or a suffix with the API host.
        "http://10.0.0.50/api/gateways/llms/standard/openai/v1",
        "http://10.0.0.5.example.com/api/gateways/llms/standard/openai/v1",
        # User info: the request goes to the host after `@`.
        "http://10.0.0.5@evil.example.com/api/gateways/llms/standard/openai/v1",
        "http://user:pass@10.0.0.5/api/gateways/llms/standard/openai/v1",
    ],
)
def test_plain_http_to_a_near_miss_host_is_refused(api_url, route):
    api_url(_LAN_API)

    assert not is_effective_https_endpoint(route, allow_own_api_http=True)
    with pytest.raises(ValueError):
        _connection(endpoint=Endpoint(base_url=route))


def test_only_the_exact_api_host_name_matches(api_url):
    api_url("http://agenta.lan/api")

    assert is_effective_https_endpoint(
        "http://agenta.lan/api/gateways/llms/standard/openai/v1",
        allow_own_api_http=True,
    )
    assert not is_effective_https_endpoint(
        "http://evil-agenta.lan/api/gateways/llms/standard/openai/v1",
        allow_own_api_http=True,
    )
    assert not is_effective_https_endpoint(
        "http://agenta.lan.evil.example.com/api/gateways/llms/standard/openai/v1",
        allow_own_api_http=True,
    )


def test_plain_http_is_refused_when_the_api_address_is_https(api_url):
    """The scheme is part of the origin: an https install never sends a credential over http."""
    api_url("https://10.0.0.5/api")

    with pytest.raises(ValueError):
        _connection(endpoint=Endpoint(base_url=_LAN_ROUTE))


def test_plain_http_is_refused_without_an_api_address(api_url):
    api_url(None)

    with pytest.raises(ValueError):
        _connection(endpoint=Endpoint(base_url=_LAN_ROUTE))


def test_the_api_origin_is_read_as_the_sdk_composes_routes(api_url, monkeypatch):
    """Compose: `parse_url` rewrites `localhost` to `host.docker.internal`, as the route has it."""
    api_url("http://localhost:8080/api")
    monkeypatch.setenv("DOCKER_NETWORK_MODE", "bridge")

    assert _own_api_origin() == ("http", "host.docker.internal", 8080)


def test_a_0_0_0_0_api_address_is_its_own_origin(api_url):
    api_url("http://0.0.0.0:8080/api")

    connection = _build_gateway(gateway_base_url="http://0.0.0.0:8080/api")

    assert connection.endpoint.base_url.startswith("http://0.0.0.0:8080/api/")


def test_an_env_file_that_still_sets_the_removed_setting_changes_nothing(
    api_url, monkeypatch
):
    """Mixed versions: an env file written for an older release may still carry
    `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED=true`. This SDK reads no such setting."""
    api_url(_LAN_API)
    monkeypatch.setenv("AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED", "true")

    assert is_effective_https_endpoint(_LAN_ROUTE, allow_own_api_http=True)
    with pytest.raises(GatewayInsecureEndpointError):
        _build_gateway(gateway_base_url="http://203.0.113.10/api")


def test_the_own_address_never_covers_a_provider_secret(api_url):
    """Only OUR credentials into OUR gateway. A provider's own secret keeps https or loopback."""
    api_url(_LAN_API)

    with pytest.raises(ValueError):
        _connection(
            endpoint=Endpoint(base_url=_LAN_ROUTE),
            credential_mode="env",
            gateway_credentials=None,
            credentials=[
                ResolvedCredential(
                    binding=EnvironmentCredentialBinding(name="OPENAI_API_KEY"),
                    value="sk-provider",
                    usage="opaque_http",
                )
            ],
        )


def test_the_own_address_does_not_widen_https_or_loopback(api_url):
    api_url(_LAN_API)

    assert is_effective_https_endpoint("https://gateway.example.com/gateways")
    assert is_effective_https_endpoint("http://localhost:8000/gateways")
    assert not is_effective_https_endpoint("http://", allow_own_api_http=True)
    assert not is_effective_https_endpoint("", allow_own_api_http=True)
    assert not is_effective_https_endpoint(
        "ftp://10.0.0.5/api", allow_own_api_http=True
    )


# --------------------------------------------------------------------------------------- #
# The typed refusal (OR25). The construction seam must answer with the actionable envelope,
# not with the pydantic ValidationError the model invariant raises underneath it.
# --------------------------------------------------------------------------------------- #


def _build_gateway(**overrides):
    fields = {
        "provider": "openai",
        "model": "mock/echo",
        "deployment": "direct",
        "namespace": "builtin",
        "name": "mock",
        "gateway_base_url": "http://203.0.113.10:8680/api",
        "gateway_credentials_value": "ApiKey mock-gateway-credentials",
    }
    fields.update(overrides)
    return build_gateway_resolved_connection(**fields)


def test_the_refusal_is_typed_and_says_what_to_do(api_url):
    api_url(_LAN_API)

    with pytest.raises(GatewayInsecureEndpointError) as raised:
        _build_gateway()

    error = raised.value
    # A configuration situation, not a server fault: the caller must see a client error rather
    # than the 500 a bare ValidationError produced.
    assert error.status_code == 422
    assert error.failure_code == "gateway_insecure_endpoint"

    detail = error.error_detail
    assert detail["code"] == "gateway_insecure_endpoint"
    assert detail["retryable"] is False
    assert detail["message"] and "HTTPS" in detail["message"]
    assert detail["next_step"] == "Serve the deployment over HTTPS."
    assert "flag" not in detail["details"]
    # The address the refusal is about, so an operator can tell which URL to fix. Non-secret.
    assert detail["details"]["base_url"].startswith("http://203.0.113.10:8680/api")
    # The credential value must never travel in an error body.
    assert "mock-gateway-credentials" not in str(detail)


def test_an_explicit_base_url_other_than_the_api_address_is_refused(api_url):
    """The rule reads the route, not how it was composed: an explicit base must still match."""
    api_url(_LAN_API)

    with pytest.raises(GatewayInsecureEndpointError):
        _build_gateway(gateway_base_url="http://10.0.0.9/api")


def test_the_own_address_lets_the_construction_succeed(api_url):
    api_url("http://203.0.113.10:8680/api")

    connection = _build_gateway()

    assert connection.endpoint.base_url == (
        "http://203.0.113.10:8680/api/gateways/llms/builtin/mock/v1"
    )
    assert connection.plaintext_headers() == {
        "X-AG-Credentials": "ApiKey mock-gateway-credentials"
    }


def test_an_https_gateway_needs_no_api_address(api_url):
    api_url(None)

    connection = _build_gateway(gateway_base_url="https://cloud.example.com/api")

    assert connection.endpoint.base_url.startswith("https://cloud.example.com/api")


def test_a_native_gemini_route_matches_its_shared_golden(golden):
    """The built-in Gemini route also served natively: the hint is one more field, and the
    base URL stays the OpenAI-compatible route (`docs/design/gemini-native-door`)."""
    connection = build_gateway_resolved_connection(
        provider="openai",
        model="google/gemini-3.8-flash",
        deployment="custom",
        namespace="builtin",
        name="agenta",
        gateway_base_url="https://gateway.example.com",
        gateway_credentials_value="ApiKey mock-gateway-credentials",
        protocol="gemini",
    )

    assert connection.to_wire() == golden("model_connection.gateway_gemini.json")


@pytest.mark.parametrize(
    "namespace, name",
    [("standard", "gemini"), ("organization", "google-company")],
)
def test_a_gemini_key_route_carries_the_version_googles_sdk_expects(namespace, name):
    """Pi's Google client appends `/models/<id>:streamGenerateContent` to a base that
    already carries its version, as the direct Gemini base does."""
    connection = build_gateway_resolved_connection(
        provider="gemini",
        model="gemini/gemini-3.5-flash",
        deployment="direct",
        namespace=namespace,
        name=name,
        gateway_base_url="https://gateway.example.com/api",
        gateway_credentials_value="ApiKey mock-gateway-credentials",
    )

    assert connection.endpoint.base_url == (
        f"https://gateway.example.com/api/gateways/llms/{namespace}/{name}/v1beta"
    )
    assert connection.provider == "gemini"
    assert connection.deployment == "direct"
    assert connection.protocol is None


def test_an_older_api_answer_for_a_gemini_key_keeps_the_openai_compatible_route():
    """An API older than the native own-key route resolves a Gemini key as `openai` +
    `custom` with the bare model; the route stays the OpenAI-compatible `/v1` one."""
    connection = build_gateway_resolved_connection(
        provider="openai",
        model="gemini-3.5-flash",
        deployment="custom",
        namespace="standard",
        name="gemini",
        gateway_base_url="https://gateway.example.com/api",
        gateway_credentials_value="ApiKey mock-gateway-credentials",
    )

    assert connection.endpoint.base_url == (
        "https://gateway.example.com/api/gateways/llms/standard/gemini/v1"
    )
    assert connection.provider == "openai"
    assert connection.protocol is None
