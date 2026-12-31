from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest

from oss.src.apis.fastapi.workflows import router as router_module
from oss.src.apis.fastapi.workflows.models import WorkflowVariantForkRequest
from oss.src.apis.fastapi.workflows.router import (
    _changes_sandbox_credentials,
    _require_fork_secret_attachment_access,
    _require_secret_attachment_access,
)
from oss.src.core.access.permissions.types import Permission
from oss.src.core.shared.dtos import Reference
from oss.src.core.workflows.dtos import WorkflowRevisionCommit, WorkflowVariantFork


def test_detects_credentials_in_full_agent_revision():
    assert _changes_sandbox_credentials(
        {"data": {"parameters": {"agent": {"sandbox": {"credentials": []}}}}}
    )


def test_detects_credentials_in_schema_valid_ordered_delta():
    commit = WorkflowRevisionCommit.model_validate(
        {
            "workflow_variant_id": "00000000-0000-0000-0000-000000000001",
            "base_revision_id": "00000000-0000-0000-0000-000000000002",
            "delta": {
                "operations": [
                    {
                        "operation": "set",
                        "target": [
                            "parameters",
                            "agent",
                            "sandbox",
                            "credentials",
                        ],
                        "value": [],
                    }
                ]
            },
        }
    )
    assert _changes_sandbox_credentials(commit)


def test_detects_ordered_delta_that_replaces_credentials_parent():
    assert _changes_sandbox_credentials(
        {
            "delta": {
                "operations": [
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "sandbox"],
                        "value": {},
                    }
                ]
            }
        }
    )


def test_detects_credentials_in_legacy_delta_path():
    assert _changes_sandbox_credentials(
        {"delta": {"set": {"parameters.agent.sandbox.credentials": []}}}
    )


def test_detects_credentials_in_legacy_remove():
    assert _changes_sandbox_credentials(
        {
            "delta": {
                "remove": [
                    "parameters.agent.instructions",
                    "parameters.agent.sandbox.credentials",
                ]
            }
        }
    )


def test_ignores_unrelated_workflow_changes():
    assert not _changes_sandbox_credentials(
        {
            "delta": {
                "operations": [
                    {
                        "operation": "set",
                        "target": ["parameters", "agent", "instructions"],
                        "value": "updated",
                    }
                ]
            }
        }
    )


def test_ignores_sandbox_credentials_mentioned_in_instruction_text():
    assert not _changes_sandbox_credentials(
        {
            "data": {
                "parameters": {
                    "agent": {
                        "instructions": {
                            "agents_md": "Document sandbox.credentials without changing it."
                        }
                    }
                }
            }
        }
    )


async def test_attachment_requires_edit_secret(monkeypatch):
    check = AsyncMock(return_value=True)
    monkeypatch.setattr(router_module, "check_action_access", check)
    request = SimpleNamespace(
        state=SimpleNamespace(user_id="user", project_id="project")
    )
    await _require_secret_attachment_access(
        request, {"parameters": {"agent": {"sandbox": {"credentials": []}}}}
    )
    check.assert_awaited_once_with(
        user_uid="user", project_id="project", permission=Permission.EDIT_SECRET
    )


async def test_unrelated_revision_does_not_require_edit_secret(monkeypatch):
    check = AsyncMock()
    monkeypatch.setattr(router_module, "check_action_access", check)
    request = SimpleNamespace(
        state=SimpleNamespace(user_id="user", project_id="project")
    )
    await _require_secret_attachment_access(
        request, {"parameters": {"agent": {"instructions": {"agents_md": "x"}}}}
    )
    check.assert_not_awaited()


async def test_fork_of_credential_bearing_revision_requires_edit_secret(monkeypatch):
    check = AsyncMock(return_value=False)
    monkeypatch.setattr(router_module, "check_action_access", check)
    service = SimpleNamespace(
        fetch_workflow_revision=AsyncMock(
            return_value={
                "data": {"parameters": {"agent": {"sandbox": {"credentials": []}}}}
            }
        )
    )
    request = SimpleNamespace(
        state=SimpleNamespace(
            user_id="user", project_id="00000000-0000-0000-0000-000000000001"
        )
    )
    fork_request = WorkflowVariantForkRequest(
        workflow_variant=WorkflowVariantFork(slug="forked"),
        workflow_variant_ref=Reference(slug="source"),
    )

    try:
        await _require_fork_secret_attachment_access(request, service, fork_request)
    except Exception as exc:
        assert exc is router_module.FORBIDDEN_EXCEPTION
    else:
        raise AssertionError("credential-bearing fork should require EDIT_SECRET")

    service.fetch_workflow_revision.assert_awaited_once()
    check.assert_awaited_once_with(
        user_uid="user",
        project_id="00000000-0000-0000-0000-000000000001",
        permission=Permission.EDIT_SECRET,
    )


_CREDENTIAL = {
    "secret": {"slug": "github"},
    "binding": {"type": "env", "name": "TOKEN"},
}
_SELECTOR = ["parameters", "agent", "sandbox", {"list": "credentials", "key": "TOKEN"}]


def _credential_operations():
    """Item operations that reach one existing credential through a selector."""
    return {
        "remove_item": {"operation": "remove_item", "target": _SELECTOR},
        "replace_item": {
            "operation": "replace_item",
            "target": _SELECTOR,
            "value": _CREDENTIAL,
        },
        "nested_set": {
            "operation": "set",
            "target": [*_SELECTOR, "secret", "slug"],
            "value": "other",
        },
    }


@pytest.mark.parametrize("name", list(_credential_operations()))
def test_detects_a_selector_on_one_credential(name):
    operation = _credential_operations()[name]
    assert _changes_sandbox_credentials({"delta": {"operations": [operation]}})


def test_ignores_a_selector_on_another_list():
    assert not _changes_sandbox_credentials(
        {
            "delta": {
                "operations": [
                    {
                        "operation": "remove_item",
                        "target": [
                            "parameters",
                            "agent",
                            {"list": "skills", "key": "credentials"},
                        ],
                    }
                ]
            }
        }
    )


def _route_router(*, builder: bool):
    from oss.src.apis.fastapi.workflows.router import WorkflowsRouter

    workflows_service = AsyncMock()
    workflows_service.fetch_workflow_revision.return_value = None
    workflows_service.static_editable_paths = Mock(
        return_value={"parameters.agent.sandbox.credentials": "extend"}
        if builder
        else {}
    )
    router = WorkflowsRouter(
        workflows_service=workflows_service, environments_service=AsyncMock()
    )
    router._allow_variant_agent = AsyncMock(return_value=True)
    return router


@pytest.mark.parametrize("builder", [True, False], ids=["builder", "normal_agent"])
@pytest.mark.parametrize("name", list(_credential_operations()))
async def test_the_route_refuses_a_credential_selector_without_edit_secret(
    monkeypatch, builder, name
):
    from oss.src.apis.fastapi.shared.exceptions import FORBIDDEN_EXCEPTION
    from oss.src.apis.fastapi.workflows.models import WorkflowRevisionCommitRequest

    async def access(*, permission, **_):
        return permission != Permission.EDIT_SECRET

    monkeypatch.setattr(router_module, "check_action_access", access)
    router = _route_router(builder=builder)
    commit = WorkflowRevisionCommitRequest.model_validate(
        {
            "workflow_revision": {
                "workflow_variant_id": str(uuid4()),
                "base_revision_id": str(uuid4()),
                "delta": {"operations": [_credential_operations()[name]]},
            }
        }
    )
    request = SimpleNamespace(
        state=SimpleNamespace(project_id=str(uuid4()), user_id=str(uuid4()))
    )

    with pytest.raises(Exception) as caught:
        await router.commit_workflow_revision(
            request, workflow_revision_commit_request=commit
        )

    assert caught.value is FORBIDDEN_EXCEPTION
    router.workflows_service.commit_workflow_revision_checked.assert_not_awaited()
