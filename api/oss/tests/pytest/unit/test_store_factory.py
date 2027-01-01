from unittest.mock import patch

from entrypoints.store import build_object_store
from oss.src.utils.env import env


def test_store_configuration(monkeypatch):
    settings = {
        "endpoint_url": "https://store.example",
        "access_key": "access",
        "secret_key": "secret",
        "region": "eu-central-1",
        "sts_endpoint_url": "https://sts.example",
        "signing_key": "signing",
    }
    for key, value in settings.items():
        monkeypatch.setattr(env.store, key, value)
    with patch("entrypoints.store.ObjectStore") as constructor:
        assert build_object_store() is constructor.return_value
        constructor.assert_called_once_with(**settings)
