import os
import pytest


def get_ag_env():
    api_url = os.getenv("AGENTA_API_URL")
    admin_key = os.getenv("AGENTA_ADMIN_KEY")

    assert api_url, "AGENTA_API_URL must be set"
    assert admin_key, "AGENTA_ADMIN_KEY must be set"

    return {
        "api_url": api_url,
        "admin_key": admin_key,
    }


@pytest.fixture(scope="session")
def ag_env():
    env_vars = get_ag_env()
    yield env_vars
