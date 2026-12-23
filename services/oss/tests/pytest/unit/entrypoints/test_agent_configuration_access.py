"""The real services app: a body that runs an agent with its own configuration needs
`edit_workflows`, however the body names the agent. Only the API's answer and the agent
handler are faked."""

from unittest.mock import AsyncMock

import pytest
from agenta.sdk.engines.running import utils
from agenta.sdk.engines.tracing.processors import TraceProcessor
from agenta.sdk.middlewares.routing import auth
from agenta.sdk.middlewares.running import resolver, vault
from agenta.sdk.models.workflows import WorkflowRevisionData
from fastapi.testclient import TestClient

PARAMETERS = {"agent": {"instructions": "changed"}}
AGENT_URI_FORMS = [
    "agent",
    "builtin:agent",
    "agenta:builtin:agent",
    "agenta:builtin:agent:v0",
]


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    """The tests make no network call: no secrets are read and no spans are sent."""
    monkeypatch.setattr(vault, "get_secrets", AsyncMock(return_value=([], [], [])))
    monkeypatch.setattr(TraceProcessor, "on_end", lambda self, span: None)


def _invoke(monkeypatch, path, data, *, may_edit, references=None):
    from entrypoints import main

    asked, ran = [], []

    async def _check(request, host, *, action, **_kwargs):
        asked.append(action)
        return may_edit

    async def _agent(parameters=None):
        ran.append(parameters)
        return "ran"

    monkeypatch.setattr(auth, "_AUTH_ENABLED", True)
    monkeypatch.setattr(auth, "get_credentials", AsyncMock(return_value="Secret t"))
    monkeypatch.setattr(auth, "check_permission", _check)
    monkeypatch.setitem(
        utils.HANDLER_REGISTRY["agenta"]["builtin"], "agent", {"v0": _agent}
    )
    with TestClient(main.app) as client:
        response = client.post(
            path,
            json={
                "data": data,
                **({"references": references} if references else {}),
            },
            headers={"Authorization": "Secret t"},
        )
    return response, asked, ran


@pytest.mark.parametrize("path", ["/invoke", "/services/invoke"])
@pytest.mark.parametrize("flat", [True, False])
@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
def test_inline_agent_configuration_is_refused(monkeypatch, path, flat, uri):
    revision = {"uri": uri} if flat else {"data": {"uri": uri}}
    response, asked, ran = _invoke(
        monkeypatch,
        path,
        {"revision": revision, "parameters": PARAMETERS},
        may_edit=False,
    )
    assert response.status_code == 403
    assert asked == ["edit_workflows"]
    assert ran == []


@pytest.mark.parametrize("uri", AGENT_URI_FORMS)
def test_inline_agent_configuration_runs_for_an_editor(monkeypatch, uri):
    response, asked, ran = _invoke(
        monkeypatch,
        "/invoke",
        {"revision": {"data": {"uri": uri}}, "parameters": PARAMETERS},
        may_edit=True,
    )
    assert response.status_code == 200, response.text
    assert asked == ["edit_workflows"]
    assert ran == [PARAMETERS]


def _loads(monkeypatch, revision):
    async def _resolve(**_kwargs):
        return revision, {}, None

    monkeypatch.setattr(resolver, "resolve_references_with_info", _resolve)


SAVED = {"application": {"slug": "saved"}}


@pytest.mark.parametrize("path", ["/invoke", "/agent/v0/invoke"])
@pytest.mark.parametrize("may_edit", [True, False])
def test_a_saved_agent_that_does_not_load_is_not_replaced(monkeypatch, path, may_edit):
    _loads(monkeypatch, None)
    response, _, ran = _invoke(
        monkeypatch, path, {"inputs": {}}, may_edit=may_edit, references=SAVED
    )
    assert response.status_code == 404, response.text
    assert ran == []


def test_a_saved_revision_of_another_kind_does_not_run_as_an_agent(monkeypatch):
    _loads(
        monkeypatch,
        WorkflowRevisionData(
            uri="agenta:builtin:auto_exact_match:v0", parameters=PARAMETERS
        ),
    )
    response, _, ran = _invoke(
        monkeypatch,
        "/agent/v0/invoke",
        {"inputs": {}},
        may_edit=False,
        references=SAVED,
    )
    assert response.status_code == 400, response.text
    assert ran == []


def test_the_first_message_of_an_unsaved_agent_reaches_its_handler(monkeypatch):
    from oss.src.agent import app

    turns = []

    async def _turn(**kwargs):
        turns.append(kwargs["parameters"])
        return "ran"

    monkeypatch.setattr(app, "make_agent_handler", lambda _composition: _turn)
    response, asked, _ = _invoke(
        monkeypatch, "/agent/v0/invoke", {"inputs": {}}, may_edit=False
    )
    assert response.status_code == 200, response.text
    assert len(turns) == 1
    assert asked == []
