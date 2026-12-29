# Root conftest for SDK tests.
# Intentionally minimal — e2e fixtures are scoped to tests/pytest/acceptance/.
# Unit tests must not require environment variables or running services.

import os

# litellm fetches its model price map from GitHub at import time unless this is set, so a change
# upstream (a dropped model, a new price) changes test results without any change here. Pin the
# map bundled with the locked litellm. It must be set before anything imports litellm. Export
# LITELLM_LOCAL_MODEL_COST_MAP=False to test against the live map on purpose.
os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _secure_egress_by_default(request, monkeypatch):
    if request.node.get_closest_marker("allow_insecure_env"):
        return

    for alias in (
        "AGENTA_CUSTOM_PROVIDER_ALLOW_INSECURE",
        "AGENTA_WEBHOOKS_ALLOW_INSECURE",
        "AGENTA_WEBHOOK_ALLOW_INSECURE",
    ):
        monkeypatch.delenv(alias, raising=False)
    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
