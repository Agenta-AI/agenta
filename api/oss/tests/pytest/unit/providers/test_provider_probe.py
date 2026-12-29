"""Provider credential-test and model-discovery probes.

The rules under test come from docs/design/provider-connections-models/provider-discovery.md:
a probe never sends a paid generation request, a public catalog never proves a key, and a
provider with no free credential test answers `unknown` rather than guessing.

Outbound calls are served by `httpx.MockTransport`, so no test reaches a real provider.
"""

import asyncio
from typing import List
from uuid import uuid4

import httpx
import pytest
from agenta.sdk.utils.net import insecure_egress_allowed, tenant_egress
from fastapi import FastAPI
from fastapi.testclient import TestClient
from oss.src.apis.fastapi.providers import router as router_module
from oss.src.apis.fastapi.providers.models import ProbeProviderRequest
from oss.src.apis.fastapi.providers.router import ProvidersRouter
from oss.src.core.providers.dtos import ProviderCredentials
from oss.src.core.providers.exceptions import (
    ProviderEndpointNotAllowed,
    ProviderEndpointRequired,
    UnsupportedProviderKind,
)
from oss.src.core.providers.service import ProviderProbeService
from oss.src.core.secrets.dtos import SecretResponseDTO
from oss.src.core.secrets.enums import SecretKind
from oss.src.core.secrets.managed import SecretManagementDTO, SecretManager
from oss.src.core.secrets.redaction import (
    CREDENTIAL_FIELD_KINDS,
    DATA_CREDENTIAL_FIELDS,
    PRIMARY_CREDENTIAL_FIELDS,
)

CANARY = "sk-CANARY-DO-NOT-LEAK-abc123"
PUBLIC_IP = "93.184.216.34"


class Recorder:
    """A MockTransport handler that answers canned responses and remembers the requests."""

    def __init__(self, responder):
        self.responder = responder
        self.requests: List[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responder(request)


def probe_service(responder) -> tuple[ProviderProbeService, Recorder]:
    recorder = Recorder(responder)
    return ProviderProbeService(transport=httpx.MockTransport(recorder)), recorder


def json_response(payload, status_code: int = 200):
    return lambda request: httpx.Response(status_code, json=payload)


def bedrock_lists(foundation=(), profiles=()):
    """Bedrock's two list calls: foundation models, then inference profiles."""

    def respond(request):
        if request.url.path == "/inference-profiles":
            return httpx.Response(
                200,
                json={
                    "inferenceProfileSummaries": [
                        {"inferenceProfileId": profile} for profile in profiles
                    ]
                },
            )
        return httpx.Response(
            200, json={"modelSummaries": [{"modelId": model} for model in foundation]}
        )

    return respond


def status_response(status_code: int):
    return lambda request: httpx.Response(status_code, json={"error": "nope"})


def transport_error(request):
    raise httpx.ConnectError("connection refused", request=request)


async def run_probe(responder, *, kind: str, credentials: ProviderCredentials):
    service, recorder = probe_service(responder)
    result = await service.probe(kind=kind, credentials=credentials)
    return result, recorder


@pytest.fixture
def public_dns(monkeypatch):
    """Resolve every hostname to a public address so the egress guard admits it."""

    import socket

    def _getaddrinfo(host, *args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (PUBLIC_IP, 443))]

    monkeypatch.setattr(socket, "getaddrinfo", _getaddrinfo)


# --- per-adapter behavior --------------------------------------------------- #

# kind, expected host, catalog payload, expected model identifiers
CATALOG_PROVIDERS = [
    (
        "openai",
        "api.openai.com",
        {"data": [{"id": "gpt-5.6-luna"}, {"id": "gpt-5.6-terra"}]},
        ["gpt-5.6-luna", "gpt-5.6-terra"],
    ),
    (
        "anthropic",
        "api.anthropic.com",
        {"data": [{"id": "claude-fable-5"}]},
        ["claude-fable-5"],
    ),
    (
        "gemini",
        "generativelanguage.googleapis.com",
        {
            "models": [
                {
                    "name": "models/gemini-3.5-flash",
                    "supportedGenerationMethods": ["generateContent"],
                },
                {
                    "name": "models/text-embedding-004",
                    "supportedGenerationMethods": ["embedContent"],
                },
            ]
        },
        ["gemini-3.5-flash"],
    ),
    (
        "mistral",
        "api.mistral.ai",
        {"data": [{"id": "mistral-medium-latest"}]},
        ["mistral-medium-latest"],
    ),
    (
        "groq",
        "api.groq.com",
        {"data": [{"id": "llama-3.1-8b-instant"}]},
        ["llama-3.1-8b-instant"],
    ),
    (
        "cohere",
        "api.cohere.com",
        {"models": [{"name": "command-r"}]},
        ["command-r"],
    ),
    (
        "together_ai",
        "api.together.xyz",
        [{"id": "zai-org/GLM-5.2"}],
        ["zai-org/GLM-5.2"],
    ),
]


@pytest.mark.parametrize("kind,host,payload,models", CATALOG_PROVIDERS)
async def test_accepted_key_is_valid_and_fetches_models(kind, host, payload, models):
    result, recorder = await run_probe(
        json_response(payload),
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "valid"
    assert result.discovery.status.value == "fetched"
    assert result.discovery.models == models

    sent = recorder.requests[0]
    assert sent.url.host == host
    assert sent.method == "GET"
    # The read must actually carry the credential, or a `valid` proves nothing.
    assert CANARY in str(sent.url) or CANARY in " ".join(sent.headers.values())


@pytest.mark.parametrize("kind,host,payload,models", CATALOG_PROVIDERS)
async def test_rejected_key_is_invalid_and_names_the_status(
    kind, host, payload, models
):
    result, _ = await run_probe(
        status_response(401),
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "invalid"
    assert "401" in result.credential.message
    assert result.discovery.status.value == "failed"
    assert result.discovery.models == []


@pytest.mark.parametrize("kind,host,payload,models", CATALOG_PROVIDERS)
async def test_network_failure_is_unknown_not_invalid(kind, host, payload, models):
    result, _ = await run_probe(
        transport_error,
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "failed"


@pytest.mark.parametrize("kind,host,payload,models", CATALOG_PROVIDERS)
async def test_server_error_is_unknown_not_invalid(kind, host, payload, models):
    result, _ = await run_probe(
        status_response(503),
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "unknown"
    assert "503" in result.credential.message
    assert result.discovery.status.value == "failed"


async def test_missing_key_never_reaches_the_provider():
    result, recorder = await run_probe(
        json_response({"data": []}),
        kind="openai",
        credentials=ProviderCredentials(),
    )

    assert result.credential.status.value == "invalid"
    assert result.discovery.status.value == "failed"
    assert recorder.requests == []


async def test_legacy_provider_slugs_resolve_to_their_canonical_adapter():
    for alias, host in (
        ("mistralai", "api.mistral.ai"),
        ("togetherai", "api.together.xyz"),
    ):
        _, recorder = await run_probe(
            json_response({"data": [{"id": "x"}]}),
            kind=alias,
            credentials=ProviderCredentials(key=CANARY),
        )
        assert recorder.requests[0].url.host == host


async def test_unsupported_kind_is_a_request_error():
    service, _ = probe_service(json_response({}))

    with pytest.raises(UnsupportedProviderKind):
        await service.probe(kind="not-a-provider", credentials=ProviderCredentials())


# --- the public-catalog rule ------------------------------------------------ #


async def test_openrouter_public_catalog_does_not_make_a_bad_key_valid():
    """`/models` is public. A 200 from it must not outrank the 401 from `/key`."""

    def responder(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/key"):
            return httpx.Response(401, json={"error": "invalid api key"})
        return httpx.Response(200, json={"data": [{"id": "z-ai/glm-5.2"}]})

    result, _ = await run_probe(
        responder,
        kind="openrouter",
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "invalid"
    assert "401" in result.credential.message


async def test_openrouter_valid_key_fetches_the_catalog():
    def responder(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/key"):
            return httpx.Response(200, json={"data": {"limit": None}})
        return httpx.Response(
            200,
            json={"data": [{"id": "z-ai/glm-5.2", "name": "Z.ai: GLM 5.2"}]},
        )

    result, recorder = await run_probe(
        responder,
        kind="openrouter",
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "valid"
    assert result.discovery.status.value == "fetched"
    assert result.discovery.models == ["z-ai/glm-5.2"]
    assert result.discovery.model_names == {"z-ai/glm-5.2": "Z.ai: GLM 5.2"}
    assert [request.url.path for request in recorder.requests] == [
        "/api/v1/key",
        "/api/v1/models",
    ]


async def test_the_timeout_budget_covers_the_whole_probe_not_each_request():
    """OpenRouter issues two requests, so a per-request budget would double the wait."""

    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(10)
        return httpx.Response(200, json={"data": {"limit": None}})

    service = ProviderProbeService(timeout=0.05, transport=httpx.MockTransport(slow))

    loop = asyncio.get_running_loop()
    started = loop.time()
    result = await service.probe(
        kind="openrouter",
        credentials=ProviderCredentials(key=CANARY),
    )
    elapsed = loop.time() - started

    # One budget for the call, not one per request.
    assert elapsed < 1.0
    # A probe that ran out of time proved nothing; it does not claim the key is bad.
    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "failed"
    assert CANARY not in result.credential.message


@pytest.mark.parametrize(
    "kind,payload,models",
    [
        (
            "deepinfra",
            [{"model_name": "meta-llama/Llama-3.1-8B"}],
            ["meta-llama/Llama-3.1-8B"],
        ),
        ("perplexityai", {"data": [{"id": "sonar-pro"}]}, ["sonar-pro"]),
    ],
)
async def test_public_catalog_refreshes_models_without_claiming_the_key_is_valid(
    kind, payload, models
):
    result, _ = await run_probe(
        json_response(payload),
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "fetched"
    assert result.discovery.models == models


@pytest.mark.parametrize("kind", ["minimax", "anyscale", "alephalpha", "vertex_ai"])
async def test_providers_without_a_free_test_answer_unknown_and_send_nothing(kind):
    result, recorder = await run_probe(
        json_response({"data": []}),
        kind=kind,
        credentials=ProviderCredentials(key=CANARY, extras={"vertex_ai_project": "p"}),
    )

    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "unsupported"
    assert recorder.requests == []


async def test_bedrock_without_a_bedrock_api_key_is_unknown_not_a_failed_test():
    result, recorder = await run_probe(
        json_response({}),
        kind="bedrock",
        credentials=ProviderCredentials(extras={"aws_region_name": "us-east-1"}),
    )

    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "unsupported"
    assert recorder.requests == []


async def test_bedrock_api_key_lists_foundation_models_then_claude_profiles():
    """Classic prompts call the foundation models through LiteLLM; agents run the Claude
    inference profiles, the ids bedrock-runtime accepts on demand, through the gateway."""
    result, recorder = await run_probe(
        bedrock_lists(
            foundation=[
                "anthropic.claude-3-haiku-20240307-v1:0",
                "meta.llama3-70b-instruct-v1:0",
            ],
            profiles=[
                "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
                "eu.amazon.nova-lite-v1:0",
                "global.anthropic.claude-haiku-4-5-20251001-v1:0",
            ],
        ),
        kind="bedrock",
        credentials=ProviderCredentials(
            extras={
                "aws_region_name": "eu-central-1",
                "aws_bearer_token_bedrock": CANARY,
            }
        ),
    )

    assert result.credential.status.value == "valid"
    assert result.discovery.models == [
        "anthropic.claude-3-haiku-20240307-v1:0",
        "meta.llama3-70b-instruct-v1:0",
        "eu.anthropic.claude-haiku-4-5-20251001-v1:0",
        "global.anthropic.claude-haiku-4-5-20251001-v1:0",
    ]
    foundation, profiles = recorder.requests
    assert (
        foundation.url.host == profiles.url.host == "bedrock.eu-central-1.amazonaws.com"
    )
    assert foundation.url.path == "/foundation-models"
    assert profiles.url.path == "/inference-profiles"
    assert profiles.url.params["maxResults"] == "1000"
    assert profiles.headers["authorization"] == f"Bearer {CANARY}"


async def test_bedrock_reports_a_refused_key_without_listing_profiles():
    result, recorder = await run_probe(
        status_response(403),
        kind="bedrock",
        credentials=ProviderCredentials(
            extras={"aws_region_name": "us-east-1", "aws_bearer_token_bedrock": CANARY}
        ),
    )

    assert result.credential.status.value == "invalid"
    assert [request.url.path for request in recorder.requests] == ["/foundation-models"]


async def test_bedrock_keeps_the_foundation_list_when_profiles_cannot_be_listed():
    def respond(request):
        if request.url.path == "/inference-profiles":
            return httpx.Response(403, json={"message": "not allowed"})
        return httpx.Response(
            200,
            json={
                "modelSummaries": [
                    {"modelId": "anthropic.claude-3-haiku-20240307-v1:0"}
                ]
            },
        )

    result, _ = await run_probe(
        respond,
        kind="bedrock",
        credentials=ProviderCredentials(
            extras={"aws_region_name": "us-east-1", "aws_bearer_token_bedrock": CANARY}
        ),
    )

    assert result.credential.status.value == "valid"
    assert result.discovery.models == ["anthropic.claude-3-haiku-20240307-v1:0"]


async def test_bedrock_rejects_a_region_that_could_forge_a_host():
    result, recorder = await run_probe(
        json_response({}),
        kind="bedrock",
        credentials=ProviderCredentials(
            extras={
                "aws_region_name": "us-east-1.attacker.example.com",
                "aws_bearer_token_bedrock": CANARY,
            }
        ),
    )

    assert result.credential.status.value == "unknown"
    assert recorder.requests == []


# --- paged model lists ------------------------------------------------------ #

PAGED_PROVIDERS = [
    # kind, first-page query, page cursor, next-page query, first page, last page, models
    (
        "anthropic",
        {"limit": "1000"},
        {"after_id": "claude-a"},
        {"data": [{"id": "claude-a"}], "has_more": True, "last_id": "claude-a"},
        {"data": [{"id": "claude-b"}], "has_more": False, "last_id": "claude-b"},
        ["claude-a", "claude-b"],
    ),
    (
        "gemini",
        {"pageSize": "1000"},
        {"pageToken": "tok-2"},
        {
            "models": [
                {
                    "name": "models/g-a",
                    "supportedGenerationMethods": ["generateContent"],
                }
            ],
            "nextPageToken": "tok-2",
        },
        {
            "models": [
                {
                    "name": "models/g-b",
                    "supportedGenerationMethods": ["generateContent"],
                }
            ]
        },
        ["g-a", "g-b"],
    ),
    (
        "cohere",
        {"page_size": "1000"},
        {"page_token": "tok-2"},
        {"models": [{"name": "c-a"}], "next_page_token": "tok-2"},
        {"models": [{"name": "c-b"}]},
        ["c-a", "c-b"],
    ),
]


@pytest.mark.parametrize("kind,size,cursor,first,last,models", PAGED_PROVIDERS)
async def test_a_paged_provider_is_asked_for_its_largest_page(
    kind, size, cursor, first, last, models
):
    result, recorder = await run_probe(
        json_response(last),
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert len(recorder.requests) == 1
    query = dict(recorder.requests[0].url.params)
    assert size.items() <= query.items()


@pytest.mark.parametrize("kind,size,cursor,first,last,models", PAGED_PROVIDERS)
async def test_a_paged_provider_is_followed_to_its_last_page(
    kind, size, cursor, first, last, models
):
    def respond(request):
        has_cursor = cursor.items() <= dict(request.url.params).items()
        return httpx.Response(200, json=last if has_cursor else first)

    result, recorder = await run_probe(
        respond,
        kind=kind,
        credentials=ProviderCredentials(key=CANARY),
    )

    assert result.discovery.models == models
    assert len(recorder.requests) == 2
    assert size.items() <= dict(recorder.requests[1].url.params).items()


async def test_paging_stops_at_the_page_cap():
    endless = {"models": [{"name": "c-a"}], "next_page_token": "again"}

    result, recorder = await run_probe(
        json_response(endless),
        kind="cohere",
        credentials=ProviderCredentials(key=CANARY),
    )

    assert len(recorder.requests) == 5
    assert result.discovery.status.value == "fetched"


@pytest.mark.parametrize("later", ["error-status", "network-error"])
async def test_a_failed_later_page_keeps_the_key_valid_and_the_pages_read(later):
    first = {"models": [{"name": "c-a"}], "next_page_token": "tok-2"}

    def respond(request):
        if "page_token" not in request.url.params:
            return httpx.Response(200, json=first)
        if later == "network-error":
            raise httpx.ConnectError("connection reset", request=request)
        return httpx.Response(500, json={"message": "boom"})

    result, recorder = await run_probe(
        respond,
        kind="cohere",
        credentials=ProviderCredentials(key=CANARY),
    )

    assert len(recorder.requests) == 2
    assert result.credential.status.value == "valid"
    assert result.discovery.status.value == "fetched"
    assert result.discovery.models == ["c-a"]


# --- caller-supplied endpoints ---------------------------------------------- #


async def test_custom_endpoint_404_is_unsupported_not_invalid(public_dns):
    """OpenAI compatibility promises a generation route, not the management API."""

    result, _ = await run_probe(
        status_response(404),
        kind="custom",
        credentials=ProviderCredentials(key=CANARY, url="https://llm.example.com/v1"),
    )

    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "unsupported"


async def test_custom_endpoint_405_is_unsupported_not_invalid(public_dns):
    result, _ = await run_probe(
        status_response(405),
        kind="custom",
        credentials=ProviderCredentials(key=CANARY, url="https://llm.example.com/v1"),
    )

    assert result.discovery.status.value == "unsupported"
    assert result.credential.status.value != "invalid"


async def test_custom_endpoint_401_is_invalid(public_dns):
    result, _ = await run_probe(
        status_response(401),
        kind="custom",
        credentials=ProviderCredentials(key=CANARY, url="https://llm.example.com/v1"),
    )

    assert result.credential.status.value == "invalid"


async def test_custom_endpoint_authenticated_200_proves_the_key_there(public_dns):
    result, recorder = await run_probe(
        json_response({"data": [{"id": "local-model"}]}),
        kind="custom",
        credentials=ProviderCredentials(key=CANARY, url="https://llm.example.com/v1/"),
    )

    assert result.credential.status.value == "valid"
    assert result.discovery.models == ["local-model"]

    sent = recorder.requests[0]
    assert sent.url.host == "llm.example.com"
    assert sent.url.path == "/v1/models"
    assert sent.headers["Host"] == "llm.example.com"
    assert sent.headers["Authorization"] == f"Bearer {CANARY}"


async def test_custom_endpoint_200_without_a_key_does_not_prove_anything(public_dns):
    result, _ = await run_probe(
        json_response({"data": [{"id": "local-model"}]}),
        kind="custom",
        credentials=ProviderCredentials(url="https://llm.example.com/v1"),
    )

    assert result.credential.status.value == "unknown"
    assert result.discovery.status.value == "fetched"


async def test_azure_reads_the_accounts_own_models(public_dns):
    result, recorder = await run_probe(
        json_response({"data": [{"id": "gpt-5.6-luna"}]}),
        kind="azure",
        credentials=ProviderCredentials(
            key=CANARY,
            url="https://contoso.openai.azure.com",
            version="2024-06-01",
        ),
    )

    assert result.credential.status.value == "valid"
    assert result.discovery.models == ["gpt-5.6-luna"]

    sent = recorder.requests[0]
    assert sent.url.path == "/openai/models"
    assert sent.url.params["api-version"] == "2024-06-01"
    assert sent.headers["api-key"] == CANARY
    assert sent.headers["Host"] == "contoso.openai.azure.com"


async def test_a_custom_endpoint_needs_a_url():
    service, _ = probe_service(json_response({}))

    with pytest.raises(ProviderEndpointRequired):
        await service.probe(
            kind="custom", credentials=ProviderCredentials(key=CANARY, url="")
        )


@pytest.mark.parametrize(
    "url",
    [
        "https://127.0.0.1:8443/v1",
        "https://169.254.169.254/latest",
        "https://[::1]/v1",
        "http://llm.example.com/v1",
        "file:///etc/passwd",
    ],
)
async def test_ssrf_targets_are_rejected_before_any_request(url):
    service, recorder = probe_service(json_response({"data": []}))

    with pytest.raises(ProviderEndpointNotAllowed):
        await service.probe(
            kind="custom",
            credentials=ProviderCredentials(key=CANARY, url=url),
        )

    assert recorder.requests == []


async def test_custom_probe_honors_provider_alias(monkeypatch):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "")
    monkeypatch.setenv("AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE", "true")
    monkeypatch.setenv("AGENTA_WEBHOOKS_ALLOW_INSECURE", "false")
    service, recorder = probe_service(json_response({"data": []}))
    await service.probe(
        kind="custom",
        credentials=ProviderCredentials(key=CANARY, url="http://127.0.0.1/v1"),
    )
    assert len(recorder.requests) == 1


@pytest.mark.parametrize(
    "kind, allowed", [("custom", True), ("azure", True), ("openai", False)]
)
async def test_only_probes_of_a_named_url_honor_the_alias(
    monkeypatch, public_dns, kind, allowed
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "")
    monkeypatch.setenv("AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE", "true")
    monkeypatch.setenv("AGENTA_WEBHOOKS_ALLOW_INSECURE", "false")
    seen = []

    async def handle(self, request):
        seen.append(insecure_egress_allowed())
        return httpx.Response(200, json={"data": []}, request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", handle)
    with tenant_egress(policy=lambda: not allowed):
        await ProviderProbeService().probe(
            kind=kind,
            credentials=ProviderCredentials(
                key=CANARY, url="http://llm.example.com", version="2024-10-21"
            ),
        )
    assert seen and set(seen) == {allowed}


async def test_a_hostname_resolving_to_a_private_address_is_rejected(monkeypatch):
    """The literal-IP check is not enough: the guard resolves before it connects."""

    import socket

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, *a, **kw: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.5", 443))
        ],
    )

    service, recorder = probe_service(json_response({"data": []}))

    with pytest.raises(ProviderEndpointNotAllowed):
        await service.probe(
            kind="custom",
            credentials=ProviderCredentials(
                key=CANARY, url="https://rebind.example.com/v1"
            ),
        )

    assert recorder.requests == []


async def test_the_probe_checks_the_connected_address(monkeypatch):
    import socket

    answers = [PUBLIC_IP, "127.0.0.1"]
    lookups = []

    def _getaddrinfo(host, *args, **kwargs):
        lookups.append(host)
        address = answers.pop(0) if len(answers) > 1 else answers[0]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443))]

    monkeypatch.setattr(socket, "getaddrinfo", _getaddrinfo)

    result = await ProviderProbeService().probe(
        kind="custom",
        credentials=ProviderCredentials(
            key=CANARY, url="https://pinned.example.com/v1"
        ),
    )
    assert result.discovery.status.value == "failed"
    assert lookups == ["pinned.example.com"] * 2


@pytest.mark.parametrize(
    "location", ["https://other.example.net/models", "http://10.0.0.5/models"]
)
async def test_the_probe_does_not_follow_a_redirect(public_dns, location):
    result, recorder = await run_probe(
        lambda request: httpx.Response(307, headers={"location": location}),
        kind="custom",
        credentials=ProviderCredentials(key=CANARY, url="https://llm.example.com/v1"),
    )

    assert len(recorder.requests) == 1
    assert result.credential.status.value == "unknown"


@pytest.mark.parametrize(
    "address",
    ["::ffff:169.254.169.254", "::ffff:10.0.0.5", "64:ff9b::a9fe:a9fe", "fd00::5"],
)
async def test_an_ipv6_form_of_a_blocked_address_is_rejected(monkeypatch, address):
    import socket

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, *a, **kw: [
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", (address, 443, 0, 0))
        ],
    )
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    service, recorder = probe_service(json_response({"data": []}))

    with pytest.raises(ProviderEndpointNotAllowed):
        await service.probe(
            kind="custom",
            credentials=ProviderCredentials(
                key=CANARY, url="https://v6.example.com/v1"
            ),
        )

    assert recorder.requests == []


# --- credentials never leak ------------------------------------------------- #


@pytest.mark.parametrize(
    "render",
    [repr, str, lambda c: str(c.model_dump()), lambda c: c.model_dump_json()],
    ids=["repr", "str", "model_dump", "model_dump_json"],
)
def test_rendering_the_credentials_object_never_shows_the_key(render):
    """A stray log line or traceback carrying the object must not print the secret."""

    credentials = ProviderCredentials(key=CANARY, url="https://llm.example.com/v1")

    assert CANARY not in render(credentials)


@pytest.mark.parametrize("render", [repr, str], ids=["repr", "str"])
def test_printing_the_credentials_object_never_shows_the_extras(render):
    """Bedrock's token and AWS secret ride in `extras`, which is kept out of `repr`."""

    credentials = ProviderCredentials(
        extras={"aws_region_name": "us-east-1", "aws_bearer_token_bedrock": CANARY}
    )

    assert CANARY not in render(credentials)
    assert "us-east-1" not in render(credentials)


def test_the_masked_key_renders_as_asterisks_in_json():
    credentials = ProviderCredentials(key=CANARY)

    assert "**********" in credentials.model_dump_json()


def test_the_key_is_still_readable_where_the_request_is_built():
    """Masking is for printing only: the probe must still be able to send the key."""

    credentials = ProviderCredentials(key=f"  {CANARY}  ")

    assert credentials.key.get_secret_value().strip() == CANARY


def test_a_plain_string_key_is_accepted_at_the_model_boundary():
    """The router takes the vault's field vocabulary: `key` arrives as JSON string."""

    body = ProbeProviderRequest.model_validate(
        {"kind": "openai", "provider": {"key": CANARY}}
    )

    assert body.provider.key.get_secret_value() == CANARY
    assert CANARY not in repr(body)


async def test_no_probe_result_ever_carries_the_credential(public_dns):
    cases = [
        ("openai", ProviderCredentials(key=CANARY)),
        ("openrouter", ProviderCredentials(key=CANARY)),
        ("gemini", ProviderCredentials(key=CANARY)),
        ("deepinfra", ProviderCredentials(key=CANARY)),
        ("minimax", ProviderCredentials(key=CANARY)),
        ("custom", ProviderCredentials(key=CANARY, url="https://llm.example.com/v1")),
        (
            "azure",
            ProviderCredentials(
                key=CANARY, url="https://contoso.openai.azure.com", version="2024-06-01"
            ),
        ),
        (
            "bedrock",
            ProviderCredentials(
                extras={
                    "aws_region_name": "us-east-1",
                    "aws_bearer_token_bedrock": CANARY,
                }
            ),
        ),
    ]

    for status_code in (200, 401, 500):
        for kind, credentials in cases:
            result, _ = await run_probe(
                status_response(status_code),
                kind=kind,
                credentials=credentials,
            )
            assert CANARY not in result.model_dump_json(), f"{kind} at {status_code}"


async def test_probing_logs_the_outcome_and_never_the_credential(monkeypatch, caplog):
    from oss.src.core.providers import service as service_module

    recorded = []

    class SpyLog:
        def __getattr__(self, _name):
            def capture(*args, **kwargs):
                recorded.append(repr((args, kwargs)))

            return capture

    monkeypatch.setattr(service_module, "log", SpyLog())

    with caplog.at_level("DEBUG"):
        await run_probe(
            json_response({"data": [{"id": "gpt-5.6-luna"}]}),
            kind="openai",
            credentials=ProviderCredentials(key=CANARY),
        )

    assert recorded, "the probe should record its outcome"
    assert all(CANARY not in line for line in recorded)
    assert CANARY not in caplog.text


# --- route wiring ----------------------------------------------------------- #


PROJECT_ID = uuid4()
STORED_KEY = "sk-STORED-DO-NOT-LEAK-abc123"


class _StubVault:
    """Holds one secret per (project, id), like the scoped vault read does."""

    def __init__(self):
        self.records: dict = {}

    def store(self, secret_id, project_id, secret):
        self.records[(str(project_id), str(secret_id))] = secret

    async def get_secret_by_id(
        self, *, secret_id, project_id=None, organization_id=None
    ):
        return self.records.get((str(project_id), str(secret_id)))


def _stored_provider_key(key: str = STORED_KEY, kind: str = "openai"):
    """A stored provider_key row as the vault hands it to an in-process reader."""
    return SecretResponseDTO(
        id=uuid4(),
        slug=f"{kind}-stored",
        kind="provider_key",
        data={"kind": kind, "provider": {"key": key}},
        header={"name": "Stored"},
        write_only=True,
    )


def _stored_custom_provider(url: str, key: str = STORED_KEY):
    return SecretResponseDTO(
        id=uuid4(),
        slug="gateway-stored",
        kind="custom_provider",
        data={
            "kind": "custom",
            "provider": {"key": key, "url": url},
            "models": [{"slug": "gpt-5.6-luna"}],
        },
        header={"name": "Gateway"},
        write_only=True,
    )


def build_client(
    monkeypatch, responder, *, permitted: bool = True, vault=None
) -> TestClient:
    async def _check_action_access(**_kwargs) -> bool:
        return permitted

    monkeypatch.setattr(router_module, "check_action_access", _check_action_access)

    service, _ = probe_service(responder)
    vault = vault if vault is not None else _StubVault()
    app = FastAPI()

    @app.middleware("http")
    async def _scope(request, call_next):
        request.state.user_id = str(uuid4())
        request.state.project_id = str(PROJECT_ID)
        return await call_next(request)

    app.include_router(
        ProvidersRouter(provider_probe_service=service, vault_service=vault).router
    )
    app.include_router(
        ProvidersRouter(provider_probe_service=service, vault_service=vault).router,
        prefix="/vault/v1",
    )
    return TestClient(app)


def probe_payload(kind: str = "openai", **provider) -> dict:
    return {"kind": kind, "provider": {"key": CANARY, **provider}}


@pytest.mark.parametrize("path", ["/providers/probe", "/vault/v1/providers/probe"])
def test_probe_route_returns_both_statuses_and_a_timestamp(monkeypatch, path):
    client = build_client(
        monkeypatch, json_response({"data": [{"id": "gpt-5.6-luna"}]})
    )

    response = client.post(path, json=probe_payload())

    assert response.status_code == 200
    body = response.json()
    assert body["credential"]["status"] == "valid"
    assert body["discovery"] == {
        "status": "fetched",
        "models": ["gpt-5.6-luna"],
        "model_names": {},
    }
    assert body["fetched_at"].endswith("Z")
    assert CANARY not in response.text


def test_probe_route_answers_200_for_a_rejected_key(monkeypatch):
    client = build_client(monkeypatch, status_response(401))

    response = client.post("/providers/probe", json=probe_payload())

    assert response.status_code == 200
    assert response.json()["credential"]["status"] == "invalid"
    assert CANARY not in response.text


def test_probe_route_rejects_a_blocked_endpoint_without_echoing_the_key(monkeypatch):
    client = build_client(monkeypatch, json_response({"data": []}))

    response = client.post(
        "/providers/probe",
        json=probe_payload("custom", url="https://127.0.0.1:8443/v1"),
    )

    assert response.status_code == 422
    assert CANARY not in response.text


def test_probe_route_rejects_an_unknown_kind(monkeypatch):
    client = build_client(monkeypatch, json_response({"data": []}))

    response = client.post("/providers/probe", json=probe_payload("not-a-provider"))

    assert response.status_code == 422
    assert CANARY not in response.text


def test_probe_route_requires_edit_secret(monkeypatch):
    client = build_client(monkeypatch, json_response({"data": []}), permitted=False)

    response = client.post("/providers/probe", json=probe_payload())

    assert response.status_code == 403
    assert CANARY not in response.text


def test_a_malformed_probe_body_does_not_echo_the_credential(monkeypatch):
    """The route carries the vault router's SecretSafeRoute; the body IS a credential."""

    client = build_client(monkeypatch, json_response({"data": []}))

    response = client.post(
        "/providers/probe",
        json={"kind": "openai", "provider": {"key": CANARY, "extras": "not-an-object"}},
    )

    assert response.status_code == 422
    assert CANARY not in response.text


# --- probing a stored connection --------------------------------------------- #


def test_a_stored_key_probes_without_the_caller_sending_one(monkeypatch):
    # The case this exists for: once a connection is write-only its value never comes
    # back to the browser, so "Test" had nothing to send and stayed disabled.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_provider_key())
    client = build_client(
        monkeypatch, json_response({"data": [{"id": "gpt-5.6-luna"}]}), vault=vault
    )

    response = client.post(
        "/providers/probe", json={"secret_id": str(secret_id), "provider": {}}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["credential"]["status"] == "valid"
    assert body["discovery"]["models"] == ["gpt-5.6-luna"]
    assert STORED_KEY not in response.text


def test_the_stored_key_is_what_reaches_the_provider(monkeypatch):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_provider_key())
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    client.post("/providers/probe", json={"secret_id": str(secret_id)})

    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"


def test_the_stored_key_is_not_sent_to_a_typed_url(monkeypatch, public_dns):
    # The stored key is used only with the stored URL.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"url": "https://new.example.com/v1"},
        },
    )

    assert response.status_code == 422
    assert (
        response.json()["detail"] == router_module.PROBE_CHANGED_URL_NEEDS_KEY_MESSAGE
    )
    assert recorder.requests == []
    assert STORED_KEY not in response.text


def test_a_typed_url_is_tested_with_the_key_the_caller_brings(monkeypatch, public_dns):
    # Testing an edit before saving it: the caller types the key with the new URL.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"url": "https://new.example.com/v1", "key": CANARY},
        },
    )

    assert response.status_code == 200
    (sent,) = recorder.requests
    # The egress guard pins the connection to the resolved address and carries the
    # hostname in the Host header, so that is where the typed URL shows up.
    assert sent.headers["host"] == "new.example.com"
    assert sent.headers["authorization"] == f"Bearer {CANARY}"


@pytest.mark.parametrize(
    "typed_url",
    [None, "", "https://old.example.com/v1", " https://old.example.com/v1/ "],
)
def test_the_stored_key_is_used_with_the_stored_url(monkeypatch, public_dns, typed_url):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    client = build_client(monkeypatch, recorder, vault=vault)
    provider = {} if typed_url is None else {"url": typed_url}

    response = client.post(
        "/providers/probe",
        json={"secret_id": str(secret_id), "provider": provider},
    )

    assert response.status_code == 200
    (sent,) = recorder.requests
    assert sent.headers["host"] == "old.example.com"
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"


def test_an_azure_key_is_not_sent_to_a_typed_url(monkeypatch, public_dns):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id,
        PROJECT_ID,
        SecretResponseDTO(
            id=uuid4(),
            slug="azure-stored",
            kind="custom_provider",
            data={
                "kind": "azure",
                "provider": {
                    "key": STORED_KEY,
                    "url": "https://resource.openai.azure.com",
                    "version": "2024-06-01",
                },
                "models": [{"slug": "gpt-4o"}],
            },
            header={"name": "Azure"},
            write_only=True,
        ),
    )
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"url": "https://other.example.net"},
        },
    )

    assert response.status_code == 422
    assert recorder.requests == []


async def test_a_typed_url_does_not_take_the_stored_credential_extras():
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id,
        PROJECT_ID,
        SecretResponseDTO(
            id=uuid4(),
            slug="gateway-stored",
            kind="custom_provider",
            data={
                "kind": "custom",
                "provider": {
                    "key": STORED_KEY,
                    "url": "https://old.example.com/v1",
                    "extras": {"api_key": STORED_KEY, "aws_region_name": "eu-west-1"},
                },
                "models": [{"slug": "gpt-5.6-luna"}],
            },
            header={"name": "Gateway"},
            write_only=True,
        ),
    )
    router = ProvidersRouter(
        provider_probe_service=probe_service(json_response({}))[0], vault_service=vault
    )

    _, merged = await router._merge_stored_secret(
        project_id=PROJECT_ID,
        secret_id=secret_id,
        kind=None,
        typed=ProviderCredentials(key=CANARY, url="https://new.example.com/v1"),
    )

    assert merged.key.get_secret_value() == CANARY
    assert merged.extras == {"aws_region_name": "eu-west-1"}


async def test_typed_credential_extras_with_a_typed_url_never_take_the_stored_key():
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    router = ProvidersRouter(
        provider_probe_service=probe_service(json_response({}))[0], vault_service=vault
    )

    _, merged = await router._merge_stored_secret(
        project_id=PROJECT_ID,
        secret_id=secret_id,
        kind=None,
        typed=ProviderCredentials(
            url="https://new.example.com/v1", extras={"api_key": CANARY}
        ),
    )

    assert merged.key.get_secret_value() == CANARY
    assert merged.extras == {"api_key": CANARY}


async def test_other_typed_credential_extras_with_a_typed_url_leave_the_key_empty():
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    router = ProvidersRouter(
        provider_probe_service=probe_service(json_response({}))[0], vault_service=vault
    )

    _, merged = await router._merge_stored_secret(
        project_id=PROJECT_ID,
        secret_id=secret_id,
        kind=None,
        typed=ProviderCredentials(
            url="https://new.example.com/v1",
            extras={"aws_bearer_token_bedrock": CANARY},
        ),
    )

    assert merged.key is None


def test_a_typed_url_with_a_typed_extras_key_sends_that_key(monkeypatch, public_dns):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {
                "url": "https://new.example.com/v1",
                "extras": {"api_key": CANARY},
            },
        },
    )

    assert response.status_code == 200
    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {CANARY}"
    assert STORED_KEY not in repr(sent.headers)


def test_a_refused_probe_names_the_caller_and_the_secret(monkeypatch, public_dns):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    lines = []
    monkeypatch.setattr(
        router_module.log,
        "warning",
        lambda message, **fields: lines.append((message, fields)),
    )
    client = build_client(monkeypatch, json_response({}), vault=vault)

    client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"url": "https://new.example.com/v1"},
        },
    )

    ((message, fields),) = lines
    assert fields["rule"] == "url_change_needs_key"
    assert fields["secret_id"] == str(secret_id)
    assert fields["project_id"] == str(PROJECT_ID)
    assert STORED_KEY not in repr(lines)


def test_a_typed_key_overrides_the_stored_one(monkeypatch):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_provider_key())
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    client.post(
        "/providers/probe",
        json={"secret_id": str(secret_id), "provider": {"key": CANARY}},
    )

    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {CANARY}"


def test_a_secret_from_another_project_is_not_found(monkeypatch):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, uuid4(), _stored_provider_key())  # someone else's project
    client = build_client(monkeypatch, json_response({"data": []}), vault=vault)

    response = client.post("/providers/probe", json={"secret_id": str(secret_id)})

    assert response.status_code == 404
    assert STORED_KEY not in response.text


def test_an_unknown_secret_is_not_found(monkeypatch):
    client = build_client(monkeypatch, json_response({"data": []}))

    response = client.post("/providers/probe", json={"secret_id": str(uuid4())})

    assert response.status_code == 404


def test_the_stored_key_is_not_lent_to_another_provider(monkeypatch):
    # A stored credential belongs to the provider it was saved for. Changing the kind
    # while using it would send one provider's key to another's endpoint.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_provider_key(kind="openai"))
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe", json={"secret_id": str(secret_id), "kind": "anthropic"}
    )

    assert response.status_code == 422
    assert recorder.requests == []
    assert STORED_KEY not in response.text


def test_a_blank_key_does_not_lend_the_stored_key_to_another_provider(monkeypatch):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_provider_key(kind="openai"))
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "kind": "anthropic",
            "provider": {"key": ""},
        },
    )

    assert response.status_code == 422
    assert recorder.requests == []
    assert STORED_KEY not in response.text


def test_a_kind_change_is_allowed_when_the_caller_brings_the_credential(monkeypatch):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_provider_key(kind="openai"))
    client = build_client(monkeypatch, json_response({"data": []}), vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "kind": "anthropic",
            "provider": {"key": CANARY},
        },
    )

    assert response.status_code == 200


def test_a_probe_must_name_a_kind_or_a_secret(monkeypatch):
    client = build_client(monkeypatch, json_response({"data": []}))

    response = client.post("/providers/probe", json={"provider": {"key": CANARY}})

    assert response.status_code == 422
    assert CANARY not in response.text


def test_blank_typed_fields_fall_back_to_the_stored_ones(monkeypatch, public_dns):
    # The card drops blanks, but a form that submits "" must not be read as "probe with
    # no URL and no key" — that fails a connection which is actually fine.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"url": "", "key": "", "version": "", "extras": {}},
        },
    )

    assert response.status_code == 200
    (sent,) = recorder.requests
    assert sent.headers["host"] == "old.example.com"
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"


def test_an_omitted_provider_object_probes_exactly_what_is_stored(
    monkeypatch, public_dns
):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id, PROJECT_ID, _stored_custom_provider(url="https://old.example.com/v1")
    )
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post("/providers/probe", json={"secret_id": str(secret_id)})

    assert response.status_code == 200
    (sent,) = recorder.requests
    assert sent.headers["host"] == "old.example.com"
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"


def _stored_bedrock(token: str = STORED_KEY, region: str = "us-east-1"):
    return SecretResponseDTO(
        id=uuid4(),
        slug="bedrock-stored",
        kind="custom_provider",
        data={
            "kind": "bedrock",
            "provider": {
                "extras": {
                    "aws_bearer_token_bedrock": token,
                    "aws_region_name": region,
                }
            },
            "models": [{"slug": "claude-opus-5"}],
        },
        header={"name": "Bedrock"},
        write_only=True,
    )


def test_typing_one_extra_keeps_the_stored_credential(monkeypatch, public_dns):
    # The card sends only what the user touched. If extras replaced the stored dict
    # wholesale, typing the region again would drop the credential beside it and the
    # probe would report a working connection as broken.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_bedrock())
    recorder = Recorder(bedrock_lists())
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"extras": {"aws_region_name": "us-east-1"}},
        },
    )

    assert response.status_code == 200
    assert response.json()["credential"]["status"] == "valid"
    sent = recorder.requests[0]
    assert "us-east-1" in str(sent.url)
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"


def test_a_new_region_needs_a_typed_credential(monkeypatch, public_dns):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_bedrock())
    recorder = Recorder(bedrock_lists())
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"extras": {"aws_region_name": "eu-central-1"}},
        },
    )

    assert response.status_code == 422
    assert recorder.requests == []


def test_a_typed_extra_overrides_the_stored_one_of_the_same_name(
    monkeypatch, public_dns
):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_bedrock())
    recorder = Recorder(bedrock_lists())
    client = build_client(monkeypatch, recorder, vault=vault)

    client.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "provider": {"extras": {"aws_bearer_token_bedrock": CANARY}},
        },
    )

    sent = recorder.requests[0]
    assert sent.headers["authorization"] == f"Bearer {CANARY}"
    # The stored region survived: only the named key was replaced.
    assert "us-east-1" in str(sent.url)


def _stored_custom_with_key_in_extras(url: str, key: str = STORED_KEY):
    """How the connection form actually saves a custom provider: key inside extras."""
    return SecretResponseDTO(
        id=uuid4(),
        slug="gateway-extras",
        kind="custom_provider",
        data={
            "kind": "custom",
            "provider": {"url": url, "extras": {"api_key": key}},
            "models": [{"slug": "gpt-5.6-luna"}],
        },
        header={"name": "Gateway"},
        write_only=True,
    )


def test_a_custom_connection_authenticates_with_the_key_stored_in_extras(
    monkeypatch, public_dns
):
    # The connection form writes a custom provider's key to provider.extras.api_key, not
    # to provider.key. Reading only the latter sent the probe out with no Authorization
    # header, and against a provider whose catalog is public that reads as a pass.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id,
        PROJECT_ID,
        _stored_custom_with_key_in_extras(url="https://gateway.example.com/v1"),
    )
    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post("/providers/probe", json={"secret_id": str(secret_id)})

    assert response.status_code == 200
    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"
    # A key that reaches the provider is a key that was tested.
    assert response.json()["credential"]["status"] == "valid"
    assert STORED_KEY not in response.text


def test_provider_key_still_wins_over_an_extras_key(monkeypatch, public_dns):
    vault = _StubVault()
    secret_id = uuid4()
    secret = _stored_custom_with_key_in_extras(url="https://gateway.example.com/v1")
    secret.data.provider.key = "sk-STORED-PRIMARY-abc123"
    vault.store(secret_id, PROJECT_ID, secret)
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    client.post("/providers/probe", json={"secret_id": str(secret_id)})

    (sent,) = recorder.requests
    assert sent.headers["authorization"] == "Bearer sk-STORED-PRIMARY-abc123"


def test_a_bedrock_connection_probes_with_its_stored_extras_credential(
    monkeypatch, public_dns
):
    # Bedrock keeps its credential in extras and the adapter reads it from there, so
    # nothing is typed at all: the whole credential has to survive the merge.
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(secret_id, PROJECT_ID, _stored_bedrock())
    recorder = Recorder(bedrock_lists())
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post("/providers/probe", json={"secret_id": str(secret_id)})

    assert response.status_code == 200
    assert response.json()["credential"]["status"] == "valid"
    sent = recorder.requests[0]
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"
    assert "us-east-1" in str(sent.url)
    assert STORED_KEY not in response.text


def test_every_secret_kind_has_a_credential_location():
    # A kind names its credential in the container map or in the data map, never in both
    # and never in neither: a kind in neither is a kind nothing redacts.
    assert CREDENTIAL_FIELD_KINDS == {kind.value for kind in SecretKind}
    assert not set(PRIMARY_CREDENTIAL_FIELDS) & set(DATA_CREDENTIAL_FIELDS)


@pytest.mark.parametrize("path", ["/providers/probe", "/vault/v1/providers/probe"])
def test_a_managed_secret_cannot_be_probed_even_with_caller_overrides(
    monkeypatch, path
):
    vault = _StubVault()
    secret_id = uuid4()
    vault.store(
        secret_id,
        PROJECT_ID,
        _stored_provider_key(),
    )
    secret = vault.records[(str(PROJECT_ID), str(secret_id))]
    secret.management = SecretManagementDTO(
        manager=SecretManager.STARTER_CREDITS_BRIDGE,
    )
    recorder = Recorder(json_response({"data": []}))
    client = build_client(monkeypatch, recorder, vault=vault)

    response = client.post(
        path,
        json={
            "secret_id": str(secret_id),
            "kind": "custom",
            "provider": {
                "key": CANARY,
                "url": "https://override.example.com/v1",
                "extras": {"api_key": CANARY, "region": "override"},
            },
        },
    )

    assert response.status_code == 409
    assert response.json() == {"detail": "Managed secrets cannot be probed."}
    assert recorder.requests == []
    assert STORED_KEY not in response.text
    assert CANARY not in response.text


# -- organization connections (M5) --------------------------------------------------


ORGANIZATION_ID = uuid4()


class _OrganizationVault(_StubVault):
    """The organization rows by id: `organization` are available to the project,
    `unavailable` are not. The available-only read misses the second kind; the
    organization read (a manager's) finds both."""

    def __init__(self):
        super().__init__()
        self.organization: dict = {}
        self.unavailable: dict = {}
        self.permissions: list = []

    async def get_available_organization_secret_by_id(
        self, *, organization_id, project_id, secret_id
    ):
        if str(organization_id) != str(ORGANIZATION_ID):
            return None
        return self.organization.get(str(secret_id))

    async def fetch_organization_secret(self, *, organization_id, secret_id):
        if str(organization_id) != str(ORGANIZATION_ID):
            return None
        return self.organization.get(str(secret_id)) or self.unavailable.get(
            str(secret_id)
        )


def _organization_client(monkeypatch, responder, vault, *, manage: bool):
    seen: list = []

    async def _check_action_access(**kwargs) -> bool:
        seen.append(kwargs["permission"])
        return True

    class _Decision:
        allowed = manage

    async def _decide(**_kwargs):
        return _Decision()

    monkeypatch.setattr(router_module, "check_action_access", _check_action_access)
    monkeypatch.setattr(router_module, "decide_organization", _decide)
    monkeypatch.setattr(router_module, "get_request_access", lambda: None)
    service, _ = probe_service(responder)
    app = FastAPI()

    @app.middleware("http")
    async def _scope(request, call_next):
        request.state.user_id = str(uuid4())
        request.state.project_id = str(PROJECT_ID)
        request.state.organization_id = str(ORGANIZATION_ID)
        return await call_next(request)

    app.include_router(
        ProvidersRouter(provider_probe_service=service, vault_service=vault).router
    )
    return TestClient(app), seen


def test_a_member_tests_an_organization_connection_as_saved(monkeypatch):
    from oss.src.core.access.permissions.types import Permission

    vault = _OrganizationVault()
    secret_id = uuid4()
    vault.organization[str(secret_id)] = _stored_provider_key()
    # A project row with the same id never answers an organization probe.
    vault.store(secret_id, PROJECT_ID, _stored_provider_key(key="sk-project-0123"))
    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    client, seen = _organization_client(monkeypatch, recorder, vault, manage=False)

    response = client.post(
        "/providers/probe",
        json={"secret_id": str(secret_id), "secret_scope": "organization"},
    )

    assert response.status_code == 200, response.text
    assert seen == [Permission.VIEW_SECRET]
    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"
    assert STORED_KEY not in response.text


def test_testing_an_organization_connection_with_changes_needs_an_admin(monkeypatch):
    vault = _OrganizationVault()
    secret_id = uuid4()
    vault.organization[str(secret_id)] = _stored_provider_key()
    body = {
        "secret_id": str(secret_id),
        "secret_scope": "organization",
        # Not the URL: the stored key never goes to a changed URL, for anyone.
        "provider": {"version": "2024-06-01"},
    }
    member, _ = _organization_client(
        monkeypatch, json_response({"data": []}), vault, manage=False
    )
    assert member.post("/providers/probe", json=body).status_code == 403
    recorder = Recorder(json_response({"data": []}))
    admin, _ = _organization_client(monkeypatch, recorder, vault, manage=True)
    response = admin.post("/providers/probe", json=body)
    assert response.status_code == 200, response.text
    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"


def test_an_admin_cannot_send_an_organization_key_to_a_changed_url(monkeypatch):
    vault = _OrganizationVault()
    secret_id = uuid4()
    vault.organization[str(secret_id)] = _stored_custom_provider(
        url="https://gateway.example.com/v1"
    )
    recorder = Recorder(json_response({"data": []}))
    admin, _ = _organization_client(monkeypatch, recorder, vault, manage=True)

    response = admin.post(
        "/providers/probe",
        json={
            "secret_id": str(secret_id),
            "secret_scope": "organization",
            "provider": {"url": "https://other.example.net/v1"},
        },
    )

    assert response.status_code == 422
    assert recorder.requests == []


def test_an_unavailable_organization_connection_is_not_found(monkeypatch):
    vault = _OrganizationVault()
    client, _ = _organization_client(
        monkeypatch, json_response({"data": []}), vault, manage=False
    )
    response = client.post(
        "/providers/probe",
        json={"secret_id": str(uuid4()), "secret_scope": "organization"},
    )
    assert response.status_code == 404


def test_an_organization_probe_answer_that_echoes_the_key_is_refused(monkeypatch):
    """A provider that puts the organization key in its model list (or anywhere in the
    answer) gets the gateway's refusal: the member never sees the key (M5)."""
    vault = _OrganizationVault()
    secret_id = uuid4()
    vault.organization[str(secret_id)] = _stored_provider_key()
    recorder = Recorder(json_response({"data": [{"id": STORED_KEY}]}))
    client, _ = _organization_client(monkeypatch, recorder, vault, manage=False)

    response = client.post(
        "/providers/probe",
        json={"secret_id": str(secret_id), "secret_scope": "organization"},
    )

    assert response.status_code == 502, response.text
    assert STORED_KEY not in response.text
    assert response.json() == {"detail": router_module.PROBE_CREDENTIAL_ECHO_MESSAGE}


def test_an_admin_tests_an_organization_connection_this_project_may_not_use(
    monkeypatch,
):
    vault = _OrganizationVault()
    secret_id = uuid4()
    vault.unavailable[str(secret_id)] = _stored_provider_key()
    body = {"secret_id": str(secret_id), "secret_scope": "organization"}

    recorder = Recorder(json_response({"data": [{"id": "gpt-5.6-luna"}]}))
    admin, _ = _organization_client(monkeypatch, recorder, vault, manage=True)
    response = admin.post("/providers/probe", json=body)
    assert response.status_code == 200, response.text
    (sent,) = recorder.requests
    assert sent.headers["authorization"] == f"Bearer {STORED_KEY}"
    assert STORED_KEY not in response.text

    member, _ = _organization_client(
        monkeypatch, json_response({"data": []}), vault, manage=False
    )
    assert member.post("/providers/probe", json=body).status_code == 404
