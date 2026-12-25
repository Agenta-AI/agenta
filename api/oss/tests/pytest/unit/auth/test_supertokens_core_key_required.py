"""The API does not start without a key for the SuperTokens core.

The core and the API need one shared key, so the API stops at startup when its key is
missing, empty or only whitespace.
"""

import pytest

from oss.src.core.auth.supertokens import config
from oss.src.utils.env import env

_KEY = "test-only-core-key-00000000"  # gitleaks:allow


@pytest.mark.parametrize(
    "key", [None, "", "  ", "\t\n"], ids=["missing", "empty", "spaces", "blank"]
)
def test_init_supertokens_stops_without_a_key(monkeypatch, key):
    monkeypatch.setattr(env.supertokens, "api_key", key)
    started = []
    monkeypatch.setattr(config, "init", lambda **kwargs: started.append(kwargs))

    with pytest.raises(RuntimeError, match="SUPERTOKENS_API_KEY is empty or not set"):
        config.init_supertokens()

    assert started == []


def test_init_supertokens_starts_with_a_key(monkeypatch):
    monkeypatch.setattr(env.supertokens, "api_key", _KEY)
    started = []
    monkeypatch.setattr(config, "init", lambda **kwargs: started.append(kwargs))

    config.init_supertokens()

    [kwargs] = started
    assert kwargs["supertokens_config"].api_key == _KEY
