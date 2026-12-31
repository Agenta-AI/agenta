"""Pin both egress policies for tests unless a case needs the process settings."""

import pytest


@pytest.fixture(autouse=True)
def secure_egress_by_default(request, monkeypatch):
    if request.node.get_closest_marker("allow_insecure_env"):
        return
    from oss.src.utils.env import env

    monkeypatch.setenv("AGENTA_INSECURE_EGRESS_ALLOWED", "false")
    # `env` is one shared settings object, and every gateway call site reads
    # `env.gateway_egress.insecure_allowed` at call time, so pinning the attribute here
    # reaches all of them without naming a module.
    monkeypatch.setattr(env.gateway_egress, "insecure_allowed", False, raising=False)
