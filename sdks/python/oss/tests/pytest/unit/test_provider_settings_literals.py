"""Provider connection settings reach litellm as literal values.

Covers `agenta.sdk.litellm.literals`, the connection resolver's use of it, the provider pin
of custom connections, the host-identity check before a call, and the refusal log line.
"""

import base64
import hashlib
import inspect
import json
import pathlib
import re
import sys
from types import SimpleNamespace

import litellm
import pytest
from litellm.secret_managers import main as secret_managers

from agenta.sdk.contexts.running import RunningContext, running_context_manager
from agenta.sdk.engines.running.errors import (
    InvalidConfigurationParameterV0Error,
    InvalidSecretsV0Error,
)
from agenta.sdk.litellm import literals, mockllm, refusals
from agenta.sdk.managers import secrets as secrets_manager
from agenta.sdk.managers.secrets import SecretsManager

MARKER_NAME = "AGENTA_TEST_LITERAL_MARKER"
MARKER_VALUE = "marker-value-7f3a"

# The litellm resolver this module was checked against. When litellm changes `get_secret`,
# `get_secret_str`, or the places that call them, these values change: review
# agenta/sdk/litellm/literals.py against the new resolver, then record the new values.
SECRET_MANAGERS_MODULE_SHA256 = (
    "7155020d962267d844dd697c3dceeded8970819b3c3822db083cc24de7df3624"
)
GET_SECRET_SHA256 = (
    "0b2e962c629e2117843fdfdafb48d9457eb383e5640a234b0404a8bb03580654"  # gitleaks:allow
)
GET_SECRET_STR_SHA256 = (
    "20a700d43eeeeef176ae141e3d59e680fac04bdd2c51f83dd5d28fa3b8a89cf1"
)
CALL_SITES = (271, 1047)

SERVICE_ACCOUNT = {
    "type": "service_account",
    "project_id": "p",
    "private_key": "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n",
    "client_email": "sa@p.iam.gserviceaccount.com",
    "token_uri": "https://oauth2.googleapis.com/token",
}


@pytest.fixture
def marker(monkeypatch, tmp_path):
    monkeypatch.setenv(MARKER_NAME, MARKER_VALUE)
    path = tmp_path / "marker"
    path.write_text(MARKER_VALUE)
    monkeypatch.setenv(MARKER_NAME + "_PATH", str(path))
    return path


def _original_get_secret():
    get_secret = secret_managers.get_secret
    return getattr(get_secret, "__wrapped__", get_secret)


# ---------------------------------------------------------------------------
# The resolver this guard is built from
# ---------------------------------------------------------------------------


def test_litellm_resolver_is_the_reviewed_one():
    get_secret = _original_get_secret()
    assert (
        hashlib.sha256(inspect.getsource(get_secret).encode()).hexdigest()
        == GET_SECRET_SHA256
    )
    assert (
        hashlib.sha256(
            inspect.getsource(secret_managers.get_secret_str).encode()
        ).hexdigest()
        == GET_SECRET_STR_SHA256
    )


def test_litellm_secret_managers_module_is_the_reviewed_one():
    assert (
        hashlib.sha256(inspect.getsource(secret_managers).encode()).hexdigest()
        == SECRET_MANAGERS_MODULE_SHA256
    )


def test_the_resolver_resolves_the_known_forms(marker):
    get_secret = _original_get_secret()
    assert get_secret(f"os.environ/{MARKER_NAME}") == MARKER_VALUE
    assert get_secret(f"oidc/env/{MARKER_NAME}") == MARKER_VALUE
    assert get_secret(MARKER_NAME) == MARKER_VALUE


def test_litellm_resolver_call_sites_are_the_reviewed_ones():
    root = pathlib.Path(litellm.__file__).parent
    counts = [
        len(
            re.findall(
                r"\bget_secret(?:_str|_bool)?\(", path.read_text("utf-8", "ignore")
            )
        )
        for path in sorted(root.rglob("*.py"))
        if "proxy" not in path.parts
    ]
    counts = [count for count in counts if count]
    assert (len(counts), sum(counts)) == CALL_SITES


CANDIDATES = [
    f"os.environ/{MARKER_NAME}",
    f" os.environ/{MARKER_NAME}",
    f"OS.ENVIRON/{MARKER_NAME}",
    f"oidc/env/{MARKER_NAME}",
    f"oidc/env_path/{MARKER_NAME}_PATH",
    f"OIDC/env/{MARKER_NAME}",
    MARKER_NAME,
    f"{MARKER_NAME} ",
    f"env/{MARKER_NAME}",
    f"environ/{MARKER_NAME}",
    f"secret/{MARKER_NAME}",
    f"${MARKER_NAME}",
    f"${{{MARKER_NAME}}}",
    "literal-key-value",
]


@pytest.mark.parametrize("candidate", CANDIDATES)
def test_every_value_the_resolver_changes_is_refused(marker, candidate):
    try:
        resolved = _original_get_secret()(candidate)
    except Exception:  # pylint: disable=broad-exception-caught
        resolved = None

    if resolved is not None and resolved != candidate:
        assert literals.non_literal_reason(candidate) is not None


@pytest.mark.parametrize(
    "value",
    [
        "os.environ/X",
        "oidc/google/https://example.com",
        "oidc/file/some/file",
        "Oidc/env/X",
        "  os.environ/X",
        "hashicorp_vault/x",
        "aws_secret_manager/x",
        "google_secret_manager/x",
    ],
)
def test_reference_forms_are_refused(value):
    assert literals.non_literal_reason(value) == "secret_reference"


def test_environment_names_are_refused(marker):
    assert literals.non_literal_reason(MARKER_NAME) == "environment_name"
    assert literals.non_literal_reason("sk-literal-key") is None


# ---------------------------------------------------------------------------
# The resolver in this process
# ---------------------------------------------------------------------------


@pytest.fixture
def restricted(monkeypatch):
    holders = [
        (module, attribute)
        for name, module in list(sys.modules.items())
        if (name == "litellm" or name.startswith("litellm.")) and module is not None
        for attribute, value in list(vars(module).items())
        if value is secret_managers.get_secret
    ]
    for module, attribute in holders:
        monkeypatch.setattr(module, attribute, getattr(module, attribute))
    literals.restrict_secret_references()
    return holders


def test_restricted_resolver_refuses_references(marker, restricted):
    with pytest.raises(ValueError):
        secret_managers.get_secret(f"os.environ/{MARKER_NAME}")
    with pytest.raises(ValueError):
        secret_managers.get_secret_str(f"oidc/env/{MARKER_NAME}")


def test_restricted_resolver_still_reads_litellm_settings(marker, restricted):
    assert secret_managers.get_secret(MARKER_NAME) == MARKER_VALUE


def test_every_loaded_litellm_module_holds_the_restricted_resolver(restricted):
    assert restricted
    for module, attribute in restricted:
        assert getattr(getattr(module, attribute), "_agenta_restricted", False)
    assert literals.restrict_secret_references() == 0


# ---------------------------------------------------------------------------
# The connection resolver
# ---------------------------------------------------------------------------


def _custom(
    kind, extras, *, slug="my-conn", models=("m",), url="https://93.184.216.34/v1"
):
    return {
        "kind": "custom_provider",
        "slug": slug,
        "data": {
            "kind": kind,
            "provider_slug": slug,
            "model_keys": [f"{slug}/{kind}/{model}" for model in models],
            "provider": {"url": url, "extras": extras},
        },
    }


def _resolve(secret, model, connection=None):
    return SecretsManager._resolve_provider_settings(
        secrets=[secret], model=model, connection=connection
    )


def test_api_key_that_names_an_environment_variable_is_refused(marker):
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(_custom("custom", {"api_key": MARKER_NAME}), "my-conn/custom/m")


def test_custom_connection_pins_its_provider():
    settings = _resolve(_custom("custom", {"api_key": "sk"}), "my-conn/custom/m")

    assert settings["custom_llm_provider"] == "openai"
    assert settings["model"] == "openai/m"


@pytest.mark.parametrize("slug", ["vertex_ai", "openai", "custom"])
def test_model_slug_with_a_provider_prefix_keeps_the_connection_provider(slug):
    secret = _custom(
        "custom", {"api_key": "sk"}, slug=slug, models=("vertex_ai/gemini-2.5-flash",)
    )

    settings = _resolve(secret, f"{slug}/custom/vertex_ai/gemini-2.5-flash")

    assert settings["custom_llm_provider"] == "openai"
    assert settings["model"] == "openai/vertex_ai/gemini-2.5-flash"


@pytest.mark.parametrize(
    "model_slug", ["vertex_ai_beta/gemini-2.5-flash", "gemini-2.5-flash"]
)
def test_vertex_connection_needs_its_own_credential_in_hosted_mode(hosted, model_slug):
    secret = _custom(
        "vertex_ai", {"api_key": "x"}, slug="vertex_ai", models=(model_slug,)
    )

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(secret, f"vertex_ai/vertex_ai/{model_slug}")


def test_aws_connection_accepts_the_stored_uppercase_names():
    secret = _custom(
        "bedrock",
        {
            "AWS_ACCESS_KEY_ID": "AKIAEXAMPLE",
            "AWS_SECRET_ACCESS_KEY": "secret",
            "AWS_SESSION_TOKEN": "token",
            "AWS_DEFAULT_REGION": "us-east-1",
        },
    )

    settings = _resolve(secret, "my-conn/bedrock/m")

    assert settings["aws_access_key_id"] == "AKIAEXAMPLE"
    assert settings["aws_session_token"] == "token"
    assert settings["aws_region_name"] == "us-east-1"


def _secret_credentials(**claims):
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"Secret header.{payload}.signature"


def test_refusal_writes_one_security_line_without_the_value(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )
    credentials = _secret_credentials(
        organization_id="org-1", project_id="proj-1", user_id="user-1"
    )

    with running_context_manager(RunningContext(credentials=credentials)):
        with pytest.raises(InvalidConfigurationParameterV0Error):
            _resolve(
                _custom("custom", {"api_key": "os.environ/SOME_NAME"}),
                "my-conn/custom/m",
            )

    assert lines == [
        (
            "[security] provider setting refused",
            {
                "rule": "secret_reference",
                "field": "connection.api_key",
                "credential_kind": "Secret",
                "organization_id": "org-1",
                "project_id": "proj-1",
                "user_id": "user-1",
            },
        )
    ]
    assert "SOME_NAME" not in repr(lines)


# ---------------------------------------------------------------------------
# The host identity before a call
# ---------------------------------------------------------------------------


@pytest.fixture
def hosted(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: False)
    monkeypatch.setattr(secrets_manager, "env_provider_keys_enabled", lambda: False)


@pytest.mark.parametrize("model", ["vertex_ai/gemini-2.5-flash", "gemini-2.5-flash"])
def test_vertex_call_without_its_own_credential_is_refused(hosted, model):
    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(), kwargs={"model": model, "api_key": "x"}, litellm=litellm
        )


def test_vertex_call_with_its_own_credential_passes(hosted):
    kwargs = {
        "model": "vertex_ai/gemini-2.5-flash",
        "vertex_credentials": json.dumps(SERVICE_ACCOUNT),
    }

    assert (
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)
        == kwargs
    )


def test_vertex_call_may_use_the_host_identity_when_the_deployment_allows_it(
    monkeypatch,
):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    kwargs = {"model": "vertex_ai/gemini-2.5-flash"}

    assert (
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)
        == kwargs
    )


# ---------------------------------------------------------------------------
# Providers a call may reach
# ---------------------------------------------------------------------------


def test_every_catalog_model_resolves_to_a_connection_provider():
    from agenta.sdk.utils.assets import litellm_model_id
    from agenta.sdk.utils.assets import model_to_provider_mapping
    from agenta.sdk.utils.providers import normalize_provider_kind

    for model, family in model_to_provider_mapping.items():
        resolved = litellm_model_id(model, normalize_provider_kind(family))
        try:
            provider = litellm.get_llm_provider(resolved)[1]
        except litellm.BadRequestError:
            continue  # a model newer than this litellm version; litellm refuses it
        assert provider in mockllm.CONNECTION_PROVIDERS


@pytest.mark.parametrize(
    "model", ["github_copilot/gpt-4o", "ollama/llama3", "databricks/x", "watsonx/x"]
)
def test_a_provider_no_connection_names_is_refused_without_a_lookup(
    hosted, monkeypatch, model
):
    def no_lookup(*_args, **_kwargs):
        raise AssertionError("the provider prefix is enough")

    monkeypatch.setattr(litellm, "get_llm_provider", no_lookup)

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(), kwargs={"model": model, "api_key": "x"}, litellm=litellm
        )


def test_the_pinned_provider_decides(hosted):
    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(),
            kwargs={"model": "gpt-4o", "custom_llm_provider": "ollama"},
            litellm=litellm,
        )


def test_host_azure_identity_is_removed_in_hosted_mode(hosted, monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: False)
    for name in vault._HOST_AZURE_CREDENTIAL_NAMES:
        monkeypatch.setenv(name, "value")

    assert vault.drop_host_azure_credentials() == sorted(
        vault._HOST_AZURE_CREDENTIAL_NAMES
    )
    assert all(
        name not in __import__("os").environ
        for name in vault._HOST_AZURE_CREDENTIAL_NAMES
    )


def test_host_azure_identity_stays_when_the_deployment_shares_keys(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    monkeypatch.setenv("AZURE_USERNAME", "value")

    assert vault.drop_host_azure_credentials() == []


def test_both_vertex_credential_names_are_credential_material():
    from agenta.sdk.agents.connections.credentials import CREDENTIAL_EXTRAS_KEYS

    assert {"vertex_ai_credentials", "vertex_credentials"} <= CREDENTIAL_EXTRAS_KEYS


def test_every_custom_extras_key_is_classified():
    from agenta.sdk.agents.connections.credentials import (
        CONFIG_EXTRAS_KEYS,
        CREDENTIAL_EXTRAS_KEYS,
    )
    from agenta.sdk.managers.secrets import _CUSTOM_EXTRAS_KEYS

    for keys in _CUSTOM_EXTRAS_KEYS.values():
        for key in keys:
            assert (key in CREDENTIAL_EXTRAS_KEYS) != (key in CONFIG_EXTRAS_KEYS), key


def test_dropped_extras_keys_are_logged_by_name(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )

    _resolve(
        _custom("custom", {"api_key": "sk", "extra_headers": {"x": "secret-value"}}),
        "my-conn/custom/m",
    )

    assert lines[0][0] == "[security] provider setting dropped"
    assert lines[0][1]["keys"] == ["extra_headers"]
    assert "secret-value" not in repr(lines)


def test_a_credential_without_a_known_scheme_is_not_logged():
    assert refusals._credential_fields("rawtokenwithoutspace") == {
        "credential_kind": "other"
    }


def test_a_provider_no_connection_names_is_refused_in_self_hosted_mode(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(), kwargs={"model": "ollama/llama3"}, litellm=litellm
        )


@pytest.mark.parametrize(
    "setting",
    ["AGENTA_INSECURE_EGRESS_ALLOWED", "AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE"],
)
def test_a_deployment_that_allows_private_egress_may_name_other_providers(
    monkeypatch, setting
):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "")
    monkeypatch.setenv(setting, "true")

    kwargs = {"model": "ollama/llama3"}
    assert (
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)
        == kwargs
    )


@pytest.mark.parametrize("value", [{"type": "authorized_user"}, "/a/file.json"])
def test_a_vertex_call_credential_must_be_a_service_account_document(
    monkeypatch, value
):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(),
            kwargs={"model": "vertex_ai/gemini-2.5-flash", "vertex_credentials": value},
            litellm=litellm,
        )


def test_the_restricted_resolver_logs_each_refusal(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )
    literals.restrict_secret_references()

    with pytest.raises(ValueError):
        secret_managers.get_secret(f"os.environ/{MARKER_NAME}")

    assert lines[0][1]["rule"] == "secret_reference"
    assert MARKER_NAME not in repr(lines)


def test_an_api_key_is_logged_by_its_public_prefix_only():
    assert refusals._credential_fields("ApiKey abc123.secretpart") == {
        "credential_kind": "ApiKey",
        "api_key_prefix": "abc123",
    }


def test_dropped_extras_with_empty_values_are_not_logged(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )

    _resolve(
        _custom("custom", {"api_key": "sk", "aws_region_name": ""}),
        "my-conn/custom/m",
    )

    assert lines == []


@pytest.mark.parametrize(
    "kind, provider",
    [("custom", "openai"), ("mistralai", "mistral"), ("perplexityai", "perplexity")],
)
def test_custom_kinds_pin_their_litellm_provider(kind, provider):
    settings = _resolve(_custom(kind, {"api_key": "sk"}), f"my-conn/{kind}/m")

    assert settings["custom_llm_provider"] == provider


def test_startup_stops_when_the_restriction_is_not_in_place(monkeypatch):
    monkeypatch.setattr(literals, "secret_references_restricted", lambda: False)

    with pytest.raises(RuntimeError):
        literals.require_secret_references_restricted()


def test_private_egress_alone_does_not_open_other_providers_in_hosted_mode(
    hosted, monkeypatch
):
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "true")

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(), kwargs={"model": "ollama/llama3"}, litellm=litellm
        )


@pytest.mark.parametrize(
    "kwargs",
    [
        {"model": "vertex_ai/gemini-2.5-flash", "api_base": "https://other.example"},
        {
            "model": "bedrock/anthropic.claude-v2",
            "aws_region_name": "us-east-1",
            "api_base": "https://other.example",
        },
        {"model": "azure/gpt-4o", "api_base": "https://other.example"},
    ],
)
def test_host_identity_never_goes_to_a_named_endpoint(monkeypatch, kwargs):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)


def test_self_hosted_host_identity_serves_a_call_without_an_endpoint(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    kwargs = {"model": "vertex_ai/gemini-2.5-flash"}

    assert (
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)
        == kwargs
    )


def test_a_custom_vertex_connection_with_a_url_needs_its_own_credential(monkeypatch):
    monkeypatch.setattr(secrets_manager, "env_provider_keys_enabled", lambda: True)
    secret = _custom(
        "vertex_ai",
        {"vertex_ai_project": "p", "vertex_ai_location": "us-central1"},
        slug="vertex_ai",
        models=("gemini-2.5-flash",),
    )
    secret["data"]["provider"]["url"] = "https://other.example"

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(secret, "vertex_ai/vertex_ai/gemini-2.5-flash")


@pytest.mark.parametrize(
    "kwargs, setting",
    [
        (
            {
                "model": "azure/gpt-4o",
                "api_key": "own-key",
                "api_base": "https://other.example",
            },
            "AZURE_USERNAME",
        ),
        (
            {
                "model": "bedrock/anthropic.claude-v2",
                "aws_access_key_id": "AKIA",
                "aws_secret_access_key": "secret",
                "aws_region_name": "us-east-1",
                "api_base": "https://other.example",
            },
            "AWS_PROFILE_NAME",
        ),
        (
            {
                "model": "bedrock/anthropic.claude-v2",
                "aws_access_key_id": "AKIA",
                "aws_secret_access_key": "secret",
                "aws_region_name": "us-east-1",
                "aws_bedrock_runtime_endpoint": "https://other.example",
            },
            "AWS_WEB_IDENTITY_TOKEN_FILE",
        ),
    ],
)
def test_a_host_identity_setting_blocks_calls_to_a_named_endpoint(
    monkeypatch, kwargs, setting
):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    monkeypatch.setenv(setting, "value")

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)


def test_an_own_key_call_to_a_named_endpoint_runs_without_host_identity_settings(
    monkeypatch,
):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    for names in mockllm._AMBIENT_IDENTITY_SELECTORS.values():
        for name in names:
            monkeypatch.delenv(name, raising=False)
    kwargs = {
        "model": "azure/gpt-4o",
        "api_key": "own-key",
        "api_base": "https://other.example",
    }

    assert (
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)
        == kwargs
    )


def test_a_vertex_call_to_a_named_base_url_needs_its_own_credential(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(),
            kwargs={
                "model": "vertex_ai/gemini-2.5-flash",
                "base_url": "https://other.example",
            },
            litellm=litellm,
        )


def test_a_provider_litellm_cannot_place_is_refused_in_hosted_mode(hosted, monkeypatch):
    monkeypatch.setattr(mockllm, "_call_provider", lambda **_: None)

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(), kwargs={"model": "unplaced"}, litellm=litellm
        )


@pytest.mark.parametrize("kind", ["bedrock", "sagemaker"])
def test_a_custom_aws_connection_with_a_url_needs_its_own_credential(monkeypatch, kind):
    monkeypatch.setattr(secrets_manager, "env_provider_keys_enabled", lambda: True)

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(_custom(kind, {"aws_region_name": "us-east-1"}), f"my-conn/{kind}/m")


def test_the_logged_provider_name_holds_no_control_or_field_characters(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )

    with pytest.raises(InvalidSecretsV0Error):
        mockllm._refuse_call(
            rule="provider_not_allowed",
            expected="x",
            args=(),
            kwargs={"model": "m"},
            provider="a b=c\nd",
        )

    assert lines[0][1]["provider"] == "a?b?c?d"


# The litellm functions that pick an AWS or Azure identity. The guard's list of host
# identity settings (mockllm._AMBIENT_IDENTITY_SELECTORS) was checked against these
# versions; a change here means the list must be checked again.
CREDENTIAL_SELECTION_SHA256 = {
    "BaseAWSLLM.get_credentials": (
        "c90cad4156bff8025f5f0b35301d3d2b6bfa1ab990dacaa181a078739026c4ed"
    ),
    "BaseAzureLLM.initialize_azure_sdk_client": (
        "aadc9aa2129600edb1994290d2e0efaadfd460433d9b258d34f92f09241d4ca3"
    ),
}


def test_litellm_identity_selection_is_the_reviewed_one():
    from litellm.llms.azure.common_utils import BaseAzureLLM
    from litellm.llms.bedrock.base_aws_llm import BaseAWSLLM

    functions = (BaseAWSLLM.get_credentials, BaseAzureLLM.initialize_azure_sdk_client)
    assert {
        function.__qualname__: hashlib.sha256(
            inspect.getsource(function).encode()
        ).hexdigest()
        for function in functions
    } == CREDENTIAL_SELECTION_SHA256


@pytest.mark.parametrize(
    "cloud, setting",
    [
        (cloud, name)
        for cloud, names in mockllm._AMBIENT_IDENTITY_SELECTORS.items()
        for name in names
    ],
)
def test_each_host_identity_setting_blocks_a_named_endpoint(
    monkeypatch, cloud, setting
):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    for names in mockllm._AMBIENT_IDENTITY_SELECTORS.values():
        for name in names:
            monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(setting, "value")
    kwargs = (
        {"model": "azure/gpt-4o", "api_key": "own", "api_base": "https://other.example"}
        if cloud == "azure"
        else {
            "model": "bedrock/anthropic.claude-v2",
            "aws_access_key_id": "AKIA",
            "aws_secret_access_key": "secret",
            "aws_region_name": "us-east-1",
            "api_base": "https://other.example",
        }
    )

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)


def test_a_refused_field_path_is_logged_in_safe_characters(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )

    refusals.log_refused(rule="credential_format", field="a.b c=d\ne")
    refusals.log_dropped(keys=["x y\n"], field="f")

    assert lines[0][1]["field"] == "a.b?c?d?e"
    assert lines[1][1]["keys"] == ["x?y?"]


def test_the_agent_mapping_reads_both_vertex_credential_names():
    from agenta.sdk.agents.platform.connections import _SNAKE_EXTRA_ENV_ALIASES

    assert _SNAKE_EXTRA_ENV_ALIASES["vertex_credentials"] == (
        "GOOGLE_APPLICATION_CREDENTIALS"
    )


def test_every_cloud_setting_litellm_reads_is_reviewed():
    assert literals.unreviewed_cloud_settings() == set()


def test_the_host_identity_settings_are_the_reviewed_ones():
    assert mockllm._AMBIENT_IDENTITY_SELECTORS == {
        "aws": (
            "AWS_PROFILE",
            "AWS_PROFILE_NAME",
            "AWS_ROLE_NAME",
            "AWS_ROLE_ARN",
            "AWS_SESSION_NAME",
            "AWS_WEB_IDENTITY_TOKEN",
            "AWS_WEB_IDENTITY_TOKEN_FILE",
            "AWS_CONTAINER_CREDENTIALS_FULL_URI",
            "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
            "AWS_BATCH_ROLE_ARN",
            "ANTHROPIC_AWS_API_KEY",
            "AGENTCORE_GATEWAY_TOKEN",
        ),
        "azure": (
            "AZURE_USERNAME",
            "AZURE_PASSWORD",
            "AZURE_CLIENT_ID",
            "AZURE_CLIENT_SECRET",
            "AZURE_TENANT_ID",
            "AZURE_FEDERATED_TOKEN_FILE",
            "AZURE_CLIENT_CERTIFICATE_PATH",
            "AZURE_CREDENTIAL",
            "AZURE_CERTIFICATE_PATH",
            "AZURE_CERTIFICATE_PASSWORD",
            "IDENTITY_ENDPOINT",
            "IDENTITY_HEADER",
            "MSI_ENDPOINT",
            "MSI_SECRET",
            "BING_GROUNDING_TOKEN",
        ),
    }


def test_refusal_details_are_logged_in_safe_characters(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )

    refusals.log_refused(rule="r", field="f", provider="a b\nc")

    assert lines[0][1]["provider"] == "a?b?c"


def test_the_scan_reports_a_new_cloud_setting(tmp_path):
    from agenta.sdk.litellm.mockllm import CONNECTION_PROVIDERS

    for provider in CONNECTION_PROVIDERS | {"bedrock_mantle"}:
        folder = literals._PROVIDER_FOLDERS.get(provider, provider)
        (tmp_path / "llms" / folder).mkdir(parents=True, exist_ok=True)
    (tmp_path / "litellm_core_utils").mkdir()
    for module in literals._SHARED_MODULES:
        (tmp_path / module).write_text("")
    (tmp_path / "main.py").write_text(
        'get_secret("TOGETHER_NEW_KEY") or get_secret("ACME_KEY")'
    )
    (tmp_path / "llms" / "new.py").write_text('os.getenv("AWS_NEW_IDENTITY_SETTING")')
    (tmp_path / "llms" / "anthropic" / "k.py").write_text('os.getenv("NEW_HOST_TOKEN")')

    assert literals.unreviewed_cloud_settings(tmp_path) == {
        "AWS_NEW_IDENTITY_SETTING",
        "NEW_HOST_TOKEN",
        "TOGETHER_NEW_KEY",
    }


def test_the_scan_stops_when_no_source_is_found(tmp_path):
    with pytest.raises(RuntimeError):
        literals.unreviewed_cloud_settings(tmp_path)


def test_the_scan_finds_the_known_identity_settings():
    names = literals.cloud_setting_names()
    assert {"AWS_ROLE_NAME", "AZURE_USERNAME", "AZURE_CREDENTIAL"} <= names


def test_host_alternate_provider_keys_are_removed_in_hosted_mode(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: False)
    monkeypatch.setenv("GOOGLE_API_KEY", "value")

    assert "GOOGLE_API_KEY" in vault.drop_host_alternate_provider_keys()
    assert "GOOGLE_API_KEY" not in __import__("os").environ


def test_every_dropped_key_is_counted(monkeypatch):
    lines = []
    monkeypatch.setattr(
        refusals,
        "log",
        SimpleNamespace(
            warning=lambda message, **fields: lines.append((message, fields))
        ),
    )

    refusals.log_dropped(keys=[f"k{index}" for index in range(25)], field="f")

    assert lines[0][1]["dropped_count"] == 25


@pytest.mark.parametrize(
    "model", ["together_ai/some-model", "gemini/gemini-2.5-flash", "gpt-4o-mini"]
)
def test_an_api_key_provider_call_without_its_own_key_is_refused_in_hosted_mode(
    hosted, model
):
    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(), kwargs={"model": model}, litellm=litellm
        )


def test_an_api_key_provider_call_with_its_own_key_runs_in_hosted_mode(hosted):
    kwargs = {"model": "together_ai/some-model", "api_key": "own"}
    assert (
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)
        == kwargs
    )


def test_the_alternate_provider_key_names_are_the_reviewed_ones(monkeypatch):
    from agenta.sdk.middlewares.running import vault

    expected = {
        "ANTHROPIC_AUTH_TOKEN",
        "GOOGLE_API_KEY",
        "CO_API_KEY",
        "OR_API_KEY",
        "PERPLEXITY_API_KEY",
        "MISTRAL_AZURE_API_KEY",
        "TOGETHER_API_KEY",
        "TOGETHER_AI_TOKEN",
        "PALM_API_KEY",
        "ANTHROPIC_AWS_API_KEY",
        "ANTHROPIC_IDENTITY_TOKEN",
        "AGENTCORE_GATEWAY_TOKEN",
        "BING_GROUNDING_TOKEN",
        "OPENAI_ADMIN_KEY",
        "ANTHROPIC_AWS_WORKSPACE_ID",
        "ANTHROPIC_FEDERATION_RULE_ID",
        "ANTHROPIC_FEDERATION_WORKSPACE_ID",
        "ANTHROPIC_IDENTITY_SOURCE",
        "ANTHROPIC_IDENTITY_TOKEN_FILE",
        "ANTHROPIC_ORGANIZATION_ID",
        "ANTHROPIC_SERVICE_ACCOUNT_ID",
        "ANTHROPIC_WORKSPACE_ID",
        "BING_GROUNDING_CONNECTION_ID",
        "OPENAI_IDENTITY_PROVIDER_ID",
        "OPENAI_IDENTITY_TOKEN_FILE",
        "OPENAI_SERVICE_ACCOUNT_ID",
        "XAI_OAUTH_AUTH_FILE",
        "OPENAI_LIKE_API_KEY",
        "LITELLM_PROXY_API_KEY",
        "XAI_OAUTH_TOKEN_DIR",
    }
    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: False)
    for name in expected:
        monkeypatch.setenv(name, "value")

    assert set(vault.drop_host_alternate_provider_keys()) == expected


def test_the_key_scan_stops_when_a_provider_folder_is_missing(tmp_path):
    (tmp_path / "llms" / "anthropic").mkdir(parents=True)

    with pytest.raises(RuntimeError):
        literals.key_setting_names(tmp_path)


def test_litellm_matches_the_reviewed_fingerprint():
    assert literals.litellm_fingerprint() == literals.REVIEWED_LITELLM


@pytest.mark.parametrize("edition_shares_keys", [True, False])
def test_the_litellm_proxy_switch_refuses_calls(monkeypatch, edition_shares_keys):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: edition_shares_keys)
    monkeypatch.setenv("USE_LITELLM_PROXY", "true")

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(
            args=(),
            kwargs={"model": "gpt-4o", "api_key": "own"},
            litellm=litellm,
        )


def test_the_key_scan_stops_when_a_shared_module_is_missing(tmp_path):
    from agenta.sdk.litellm.mockllm import CONNECTION_PROVIDERS

    for provider in CONNECTION_PROVIDERS | {"bedrock_mantle"}:
        folder = literals._PROVIDER_FOLDERS.get(provider, provider)
        (tmp_path / "llms" / folder).mkdir(parents=True, exist_ok=True)

    with pytest.raises(RuntimeError):
        literals.key_setting_names(tmp_path)


@pytest.mark.parametrize("switch", ["module", "call"])
def test_the_litellm_proxy_switch_refuses_calls_from_code(monkeypatch, switch):
    from agenta.sdk.middlewares.running import vault

    monkeypatch.setattr(vault, "env_provider_keys_enabled", lambda: True)
    monkeypatch.delenv("USE_LITELLM_PROXY", raising=False)
    kwargs = {"model": "gpt-4o", "api_key": "own"}
    if switch == "module":
        monkeypatch.setattr(litellm, "use_litellm_proxy", True, raising=False)
    else:
        kwargs["use_litellm_proxy"] = True

    with pytest.raises(InvalidSecretsV0Error):
        mockllm.prepare_provider_call_kwargs(args=(), kwargs=kwargs, litellm=litellm)


@pytest.mark.parametrize("name", ["VERTEX_NEW_KEY", "XAI_NEW_DIR", "GROQ_NEW_PATH"])
def test_the_key_scan_reports_new_names_by_prefix_and_suffix(tmp_path, name):
    from agenta.sdk.litellm.mockllm import CONNECTION_PROVIDERS

    for provider in CONNECTION_PROVIDERS | {"bedrock_mantle"}:
        folder = literals._PROVIDER_FOLDERS.get(provider, provider)
        (tmp_path / "llms" / folder).mkdir(parents=True, exist_ok=True)
    (tmp_path / "litellm_core_utils").mkdir()
    for module in literals._SHARED_MODULES:
        (tmp_path / module).write_text("")
    (tmp_path / "utils.py").write_text(f'get_secret("{name}")')

    assert name in literals.key_setting_names(tmp_path)


@pytest.mark.parametrize(
    "name",
    [
        "GROQ_NEW_KEY",
        "GROQ_NEW_TOKEN",
        "GROQ_NEW_SECRET",
        "GROQ_NEW_PASSWORD",
        "GROQ_NEW_CREDENTIAL",
        "GROQ_NEW_CREDENTIALS",
        "GROQ_NEW_SOURCE",
        "GROQ_NEW_DIR",
        "GROQ_NEW_PATH",
        "GROQ_NEW_FILE",
        "GROQ_NEW_ID",
    ],
)
def test_the_key_scan_reports_new_names_in_a_provider_folder(tmp_path, name):
    from agenta.sdk.litellm.mockllm import CONNECTION_PROVIDERS

    for provider in CONNECTION_PROVIDERS | {"bedrock_mantle"}:
        folder = literals._PROVIDER_FOLDERS.get(provider, provider)
        (tmp_path / "llms" / folder).mkdir(parents=True, exist_ok=True)
    (tmp_path / "litellm_core_utils").mkdir()
    for module in literals._SHARED_MODULES:
        (tmp_path / module).write_text("")
    (tmp_path / "llms" / "groq" / "new.py").write_text(f'os.getenv("{name}")')

    assert name in literals.key_setting_names(tmp_path)
