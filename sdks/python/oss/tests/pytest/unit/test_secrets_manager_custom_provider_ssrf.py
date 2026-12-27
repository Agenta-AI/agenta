"""The URL check on custom_provider.url -> litellm api_base (SecretsManager)."""

import pytest

from agenta.sdk.engines.running.errors import InvalidConfigurationParameterV0Error
from agenta.sdk.managers.secrets import SecretsManager


def _custom_provider_secret(url: str) -> dict:
    return {
        "kind": "custom_provider",
        "data": {
            "kind": "custom",
            "provider_slug": "my-gw",
            "provider": {
                "url": url,
                "version": None,
                "key": None,
                "extras": {"api_key": "fixture-custom-key"},
            },
            "models": ["gpt-4o-mini"],
            "model_keys": ["my-gw/custom/gpt-4o-mini"],
        },
    }


def test_custom_provider_private_url_is_refused(monkeypatch):
    monkeypatch.setattr(
        SecretsManager,
        "get_from_route",
        staticmethod(
            lambda scope="all": [_custom_provider_secret("http://169.254.169.254/v1")]
        ),
    )

    with pytest.raises(InvalidConfigurationParameterV0Error) as error:
        SecretsManager.get_provider_settings("my-gw/custom/gpt-4o-mini")

    assert "connection.provider.url" in str(error.value)


def test_custom_provider_loopback_url_is_refused(monkeypatch):
    monkeypatch.setattr(
        SecretsManager,
        "get_from_route",
        staticmethod(
            lambda scope="all": [_custom_provider_secret("https://127.0.0.1/v1")]
        ),
    )

    with pytest.raises(InvalidConfigurationParameterV0Error):
        SecretsManager.get_provider_settings("my-gw/custom/gpt-4o-mini")


def test_custom_provider_public_url_passes_through_as_api_base(monkeypatch):
    monkeypatch.setattr(
        SecretsManager,
        "get_from_route",
        staticmethod(
            lambda scope="all": [_custom_provider_secret("https://93.184.216.34/v1")]
        ),
    )

    settings = SecretsManager.get_provider_settings("my-gw/custom/gpt-4o-mini")

    assert settings is not None
    assert settings["api_base"] == "https://93.184.216.34/v1"


def test_custom_provider_private_ip_is_refused(monkeypatch):
    monkeypatch.setattr(
        SecretsManager,
        "get_from_route",
        staticmethod(
            lambda scope="all": [_custom_provider_secret("http://10.0.0.5/v1")]
        ),
    )

    with pytest.raises(InvalidConfigurationParameterV0Error):
        SecretsManager.get_provider_settings("my-gw/custom/gpt-4o-mini")
