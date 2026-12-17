"""The services entrypoint keeps provider settings literal and drops the host's identities."""

import ast
from pathlib import Path

MAIN = Path(__file__).resolve().parents[4] / "entrypoints" / "main.py"


def _module_level_calls() -> set:
    tree = ast.parse(MAIN.read_text())
    return {
        node.func.id
        for statement in tree.body
        for node in ast.walk(statement)
        if not isinstance(statement, (ast.FunctionDef, ast.AsyncFunctionDef))
        and isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
    }


def test_entrypoint_restricts_secret_references_at_startup():
    assert "require_secret_references_restricted" in _module_level_calls()


def test_entrypoint_drops_host_cloud_identities_at_startup():
    calls = _module_level_calls()
    assert {
        "hold_env_provider_keys",
        "drop_host_aws_credentials",
        "drop_host_azure_credentials",
        "drop_host_alternate_provider_keys",
    } <= calls


def test_the_litellm_in_this_lock_is_restricted_by_the_sdk(monkeypatch):
    """services/uv.lock pins its own litellm; the restriction must hold for that version."""
    from litellm.secret_managers import main as secret_managers

    from agenta.sdk.litellm.literals import (
        restrict_secret_references,
        secret_references_restricted,
    )

    monkeypatch.setenv("AGENTA_TEST_LITERAL_MARKER", "value")
    restrict_secret_references()

    assert secret_references_restricted()
    for name in (
        "os.environ/AGENTA_TEST_LITERAL_MARKER",
        "oidc/env/AGENTA_TEST_LITERAL_MARKER",
    ):
        try:
            secret_managers.get_secret(name)
        except ValueError:
            continue
        raise AssertionError(f"{name.split('/')[0]} was resolved")


def test_the_startup_check_stops_when_the_restriction_is_missing(monkeypatch):
    from agenta.sdk.litellm import literals

    monkeypatch.setattr(literals, "secret_references_restricted", lambda: False)

    try:
        literals.require_secret_references_restricted()
    except RuntimeError:
        return
    raise AssertionError("startup went on without the restriction")


def test_every_cloud_setting_this_litellm_reads_is_reviewed():
    """services/uv.lock pins its own litellm; its Bedrock, SageMaker and Azure code must read
    no AWS_* or AZURE_* setting outside the reviewed lists."""
    from agenta.sdk.litellm.literals import unreviewed_cloud_settings

    assert unreviewed_cloud_settings() == set()


def test_this_litellm_matches_the_reviewed_fingerprint():
    """The resolver and identity selection of the litellm in services/uv.lock are the
    reviewed ones."""
    from agenta.sdk.litellm.literals import REVIEWED_LITELLM, litellm_fingerprint

    assert litellm_fingerprint() == REVIEWED_LITELLM


def test_entrypoint_guards_litellm_egress_at_startup():
    assert "require_litellm_egress_guard" in _module_level_calls()


def test_entrypoint_requires_a_sandboxed_code_runner_at_startup():
    assert "require_sandboxed_code_runner" in _module_level_calls()
