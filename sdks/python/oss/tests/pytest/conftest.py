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

# Egress guards resolve their flag once at import time, so a shell that exported
# AGENTA_INSECURE_EGRESS_ALLOWED (a loaded dev env file) disables them for the whole test
# process. Pin both secure-by-default; the `allow_insecure_env` marker opts out for the
# tests that assert the env-var resolution itself.
_EGRESS_FLAGS = (
    ("agenta.sdk.utils.net", "_ALLOW_INSECURE"),
    ("agenta.sdk.engines.running.handlers", "_HOOK_ALLOW_INSECURE"),
)


@pytest.fixture(autouse=True)
def _secure_egress_by_default(request, monkeypatch):
    if request.node.get_closest_marker("allow_insecure_env"):
        return
    from importlib import import_module

    for module_name, attr in _EGRESS_FLAGS:
        monkeypatch.setattr(import_module(module_name), attr, False, raising=False)
