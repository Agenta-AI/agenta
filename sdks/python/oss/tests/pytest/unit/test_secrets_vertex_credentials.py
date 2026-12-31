"""A stored Vertex credential reaches LiteLLM only as an inline service-account document."""

import json

import pytest

from agenta.sdk.engines.running.errors import InvalidConfigurationParameterV0Error
from agenta.sdk.managers.secrets import _check_vertex_credentials


@pytest.fixture(autouse=True)
def hosted(monkeypatch):
    """Where the deployment does not share its provider keys (the hosted edition)."""
    monkeypatch.setattr(
        "agenta.sdk.managers.secrets.env_provider_keys_enabled", lambda: False
    )


SERVICE_ACCOUNT = {
    "type": "service_account",
    "project_id": "p",
    "private_key": "k",
    "token_uri": "https://oauth2.googleapis.com/token",
}


@pytest.mark.parametrize("key", ["vertex_credentials", "vertex_ai_credentials"])
@pytest.mark.parametrize("value", [SERVICE_ACCOUNT, json.dumps(SERVICE_ACCOUNT)])
def test_service_account_document_is_accepted(key, value):
    _check_vertex_credentials({key: value, "vertex_project": "p"})


@pytest.mark.parametrize("key", ["vertex_credentials", "vertex_ai_credentials"])
@pytest.mark.parametrize(
    "value",
    [
        "/a/file.json",
        "not json",
        json.dumps({"type": "external_account", "credential_source": {"file": "/x"}}),
        {"type": "authorized_user", "refresh_token": "r"},
        {"type": "service_account", "credential_source": {"file": "/x"}},
        {**SERVICE_ACCOUNT, "token_uri": "https://token.other.example/token"},
        {**SERVICE_ACCOUNT, "token_uri": "https://token.other.example/"},
        {k: v for k, v in SERVICE_ACCOUNT.items() if k != "token_uri"},
        {**SERVICE_ACCOUNT, "universe_domain": "other.example"},
        {**SERVICE_ACCOUNT, "private_key": "os.environ/SOME_SETTING"},
        ["service_account"],
    ],
)
def test_other_credential_formats_are_refused(key, value):
    with pytest.raises(InvalidConfigurationParameterV0Error) as exc:
        _check_vertex_credentials({key: value})
    assert exc.value.code == 400
    assert "/a/file.json" not in exc.value.message


@pytest.mark.parametrize("value", [None, ""])
def test_extras_without_vertex_credentials_are_refused(value):
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _check_vertex_credentials(
            {"aws_region_name": "us-east-1", "vertex_credentials": value}
        )


def _custom_connection(extras, url=None):
    provider = {"extras": extras}
    if url is not None:
        provider["url"] = url
    return {
        "kind": "custom_provider",
        "slug": "my-vertex",
        "data": {
            "kind": "vertex_ai",
            "provider_slug": "my-vertex",
            "model_keys": ["my-vertex/vertex_ai/gemini-2.5-flash"],
            "provider": provider,
        },
    }


def _aws_connection(kind, extras):
    return {
        "kind": "custom_provider",
        "slug": "my-aws",
        "data": {
            "kind": kind,
            "provider_slug": "my-aws",
            "model_keys": [f"my-aws/{kind}/some-model"],
            "provider": {"extras": extras},
        },
    }


def _resolve(secret, model, connection=None):
    from agenta.sdk.managers.secrets import SecretsManager

    return SecretsManager._resolve_provider_settings(
        secrets=[secret], model=model, connection=connection
    )


VERTEX_MODEL = "my-vertex/vertex_ai/gemini-2.5-flash"


@pytest.mark.parametrize("connection", [None, "my-vertex"])
def test_vertex_connection_without_credentials_is_refused(connection):
    """A Vertex connection carries its own service-account credential."""
    secret = _custom_connection(
        {"vertex_ai_project": "p", "vertex_ai_location": "us-central1"},
        url="https://93.184.216.34",
    )

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(secret, VERTEX_MODEL, connection)


@pytest.mark.parametrize("kind", ["bedrock", "sagemaker"])
@pytest.mark.parametrize(
    "extras",
    [
        {"aws_region_name": "us-east-1"},
        {"aws_region_name": "us-east-1", "aws_access_key_id": "AKIA"},
        {"aws_access_key_id": "", "aws_secret_access_key": ""},
        # A role, a profile or a web identity is not the connection's own key pair.
        {"aws_role_name": "arn:aws:iam::1:role/x"},
        {"aws_profile_name": "default"},
        {"aws_web_identity_token": "t", "aws_role_name": "r", "aws_session_name": "s"},
    ],
)
@pytest.mark.parametrize("connection", [None, "my-aws"])
def test_aws_connection_without_its_own_credentials_is_refused(
    kind, extras, connection
):
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(_aws_connection(kind, extras), f"my-aws/{kind}/some-model", connection)


@pytest.mark.parametrize("kind", ["bedrock", "sagemaker"])
def test_aws_connection_with_an_access_key_pair_resolves(kind):
    settings = _resolve(
        _aws_connection(
            kind,
            {
                "aws_region_name": "us-east-1",
                "aws_access_key_id": "AKIA",
                "aws_secret_access_key": "secret",
                "aws_role_name": "arn:aws:iam::1:role/x",
            },
        ),
        f"my-aws/{kind}/some-model",
    )

    assert settings == {
        "model": f"{kind}/some-model",
        "custom_llm_provider": kind,
        "aws_region_name": "us-east-1",
        "aws_access_key_id": "AKIA",
        "aws_secret_access_key": "secret",
    }


def test_bedrock_api_key_reaches_litellm_as_api_key():
    settings = _resolve(
        _aws_connection(
            "bedrock",
            {"aws_region_name": "us-east-1", "aws_bearer_token_bedrock": "bedrock-key"},
        ),
        "my-aws/bedrock/some-model",
    )

    assert settings["api_key"] == "bedrock-key"
    assert "aws_bearer_token_bedrock" not in settings


def test_sagemaker_refuses_a_bedrock_api_key():
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(
            _aws_connection("sagemaker", {"aws_bearer_token_bedrock": "bedrock-key"}),
            "my-aws/sagemaker/some-model",
        )


@pytest.mark.parametrize("url", [None, "http://10.0.0.1", "https://127.0.0.1"])
def test_extras_cannot_set_the_target_or_headers(url):
    """Extras that set the target or headers are dropped; a blocked URL is refused."""
    secret = _custom_connection(
        {
            "vertex_ai_credentials": SERVICE_ACCOUNT,
            "api_base": "https://other.example",
            "base_url": "https://other.example",
            "extra_headers": {"x": "y"},
            "headers": {"x": "y"},
            "custom_llm_provider": "openai",
            "vertex_ai_project": "p",
        },
        url=url,
    )

    if url is not None:
        with pytest.raises(InvalidConfigurationParameterV0Error):
            _resolve(secret, VERTEX_MODEL)
        return

    settings = _resolve(secret, VERTEX_MODEL)

    assert settings == {
        "model": "vertex_ai/gemini-2.5-flash",
        "custom_llm_provider": "vertex_ai",
        "vertex_ai_credentials": SERVICE_ACCOUNT,
        "vertex_ai_project": "p",
    }


def test_api_base_comes_only_from_the_checked_url():
    secret = _custom_connection(
        {
            "vertex_ai_credentials": SERVICE_ACCOUNT,
            "api_base": "https://other.example",
        },
        url="https://93.184.216.34",
    )

    settings = _resolve(secret, VERTEX_MODEL)

    assert settings["api_base"] == "https://93.184.216.34"


def test_custom_kind_keeps_only_its_api_key():
    secret = {
        "kind": "custom_provider",
        "slug": "my-gw",
        "data": {
            "kind": "custom",
            "provider_slug": "my-gw",
            "model_keys": ["my-gw/custom/llama3"],
            "provider": {
                "url": "https://93.184.216.34/v1",
                "extras": {
                    "api_key": "sk-gw",
                    "extra_headers": {"Authorization": "Bearer x"},
                    "vertex_ai_credentials": "/a/file.json",
                },
            },
        },
    }

    assert _resolve(secret, "my-gw/custom/llama3") == {
        "model": "openai/llama3",
        "custom_llm_provider": "openai",
        "api_key": "sk-gw",
        "api_base": "https://93.184.216.34/v1",
        "api_version": None,
    }


def test_explicit_connection_refuses_other_credential_formats():
    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(
            _custom_connection({"vertex_ai_credentials": "/a/file.json"}),
            VERTEX_MODEL,
            "my-vertex",
        )


def test_explicit_connection_accepts_a_service_account_document():
    settings = _resolve(
        _custom_connection({"vertex_ai_credentials": SERVICE_ACCOUNT}),
        VERTEX_MODEL,
        "my-vertex",
    )
    assert settings["vertex_ai_credentials"] == SERVICE_ACCOUNT


POINTERS = [
    "os.environ/SOME_SETTING",
    "  os.environ/OTHER_SETTING",
    "OS.ENVIRON/THIRD_SETTING",
    "oidc/env/SOME_SETTING",
    "oidc/file/some/file",
    "hashicorp_vault/x",
    "aws_secret_manager/x",
    "google_secret_manager/x",
]


@pytest.mark.parametrize("pointer", POINTERS)
@pytest.mark.parametrize("field", ["key", "version"])
def test_custom_values_that_name_a_setting_are_refused(pointer, field):
    """Connection values reach LiteLLM as literal values."""
    values = {"key": "sk-gw", "version": "2024-06-01", field: pointer}
    secret = {
        "kind": "custom_provider",
        "slug": "my-gw",
        "data": {
            "kind": "azure",
            "provider_slug": "my-gw",
            "model_keys": ["my-gw/azure/gpt-4o"],
            "provider": {
                "url": "https://93.184.216.34",
                "version": values["version"],
                "extras": {"api_key": values["key"]},
            },
        },
    }

    with pytest.raises(InvalidConfigurationParameterV0Error) as exc:
        _resolve(secret, "my-gw/azure/gpt-4o")
    assert pointer.strip() not in exc.value.message


@pytest.mark.parametrize("pointer", POINTERS)
@pytest.mark.parametrize(
    "key",
    [
        "aws_access_key_id",
        "aws_secret_access_key",
        "aws_session_token",
        "aws_bearer_token_bedrock",
    ],
)
def test_aws_values_that_name_a_setting_are_refused(pointer, key):
    extras = {
        "aws_region_name": "us-east-1",
        "aws_access_key_id": "AKIA",
        "aws_secret_access_key": "secret",
        key: pointer,
    }

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(_aws_connection("bedrock", extras), "my-aws/bedrock/some-model")


@pytest.mark.parametrize("connection", [None, "openai"])
@pytest.mark.parametrize("pointer", POINTERS)
def test_a_standard_key_that_names_a_setting_is_refused(pointer, connection):
    secret = {
        "kind": "provider_key",
        "slug": "openai",
        "data": {"kind": "openai", "provider": {"key": pointer}},
    }

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(secret, "gpt-4o-mini", connection)


@pytest.mark.parametrize(
    "key, value",
    [
        ("aws_region_name", "x@host.other.example/"),
        ("aws_region_name", "us-east-1.other.example#"),
    ],
)
def test_aws_region_cannot_carry_url_syntax(key, value):
    extras = {
        "aws_access_key_id": "AKIA",
        "aws_secret_access_key": "secret",
        key: value,
    }

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(_aws_connection("bedrock", extras), "my-aws/bedrock/some-model")


@pytest.mark.parametrize(
    "key",
    ["vertex_ai_location", "vertex_location", "vertex_ai_project", "vertex_project"],
)
def test_vertex_location_and_project_cannot_carry_url_syntax(key):
    secret = _custom_connection(
        {"vertex_ai_credentials": SERVICE_ACCOUNT, key: "x@host.other.example/"}
    )

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(secret, VERTEX_MODEL)


@pytest.mark.parametrize(
    "kind, extras, model",
    [
        ("bedrock", {"aws_region_name": "us-east-1"}, "my-aws/bedrock/some-model"),
        ("sagemaker", {"aws_region_name": "us-east-1"}, "my-aws/sagemaker/some-model"),
    ],
)
def test_self_hosted_cloud_connection_may_use_the_host_identity(
    monkeypatch, kind, extras, model
):
    monkeypatch.setattr(
        "agenta.sdk.managers.secrets.env_provider_keys_enabled", lambda: True
    )

    settings = _resolve(_aws_connection(kind, extras), model)

    assert settings["custom_llm_provider"] == kind
    assert "aws_access_key_id" not in settings


def test_self_hosted_vertex_connection_may_use_the_host_identity(monkeypatch):
    monkeypatch.setattr(
        "agenta.sdk.managers.secrets.env_provider_keys_enabled", lambda: True
    )

    settings = _resolve(
        _custom_connection(
            {"vertex_ai_project": "p", "vertex_ai_location": "us-central1"}
        ),
        VERTEX_MODEL,
    )

    assert settings["custom_llm_provider"] == "vertex_ai"


def test_self_hosted_vertex_credential_must_still_be_a_document(monkeypatch):
    monkeypatch.setattr(
        "agenta.sdk.managers.secrets.env_provider_keys_enabled", lambda: True
    )

    with pytest.raises(InvalidConfigurationParameterV0Error):
        _resolve(
            _custom_connection({"vertex_ai_credentials": "/a/file.json"}), VERTEX_MODEL
        )
