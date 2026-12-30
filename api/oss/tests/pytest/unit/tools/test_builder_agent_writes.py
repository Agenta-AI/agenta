"""The builder's writes on another agent: `create_agent_schedule`,
`create_agent_subscription`, `write_agent_file`, and its `suggest_next_steps`.

The agent resolves through the real `WorkflowsService` over a mocked store, with the rules
of `edit_agent_config`. The triggers service and the mounts service are stubs that record
what the handlers send: their own checks are covered by their own cells.
"""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from agenta.sdk.agents.platform.op_catalog import PLATFORM_OPS
from oss.src.core.access.permissions.types import Permission
from oss.src.core.mounts.service import validate_file_path
from oss.src.core.shared.exceptions import EntityCreationConflict
from oss.src.core.tools import platform_handlers
from oss.src.core.tools.platform_handlers import (
    CREATE_AGENT_SCHEDULE_CALL_REF,
    PLATFORM_TOOL_HANDLERS,
    SessionCaller,
    dispatch_platform_tool_handler,
    handle_create_agent_schedule,
    handle_create_agent_subscription,
    handle_suggest_next_steps,
    handle_write_agent_file,
)
from oss.src.core.triggers.exceptions import (
    ConnectionNotFoundError,
    TriggerReferenceInvalid,
)
from oss.src.core.workflows.dtos import (
    Workflow,
    WorkflowRevision,
    WorkflowRevisionData,
    WorkflowRevisionFlags,
)
from oss.src.core.workflows.service import WorkflowsService
from oss.src.core.workflows.static_catalog import BUILDER_AGENT_ID
from oss.tests.pytest.utils.principals import make_envelope, make_run_deadline
from oss.tests.pytest.utils.sharing import NoopRunAdmission

PROJECT = UUID("00000000-0000-4000-8000-000000000101")
USER = UUID("00000000-0000-4000-8000-000000000102")
TARGET = UUID("00000000-0000-4000-8000-000000000104")
TARGET_VARIANT = UUID("00000000-0000-4000-8000-000000000105")
OTHER_AGENT = UUID("00000000-0000-4000-8000-000000000108")
DRIVE = UUID("00000000-0000-4000-8000-000000000109")
CONNECTION = UUID("00000000-0000-4000-8000-00000000010a")

SCHEDULE = {"event_key": "morning-summary", "schedule": "0 7 * * 1-5"}


def _head(*, is_static=False):
    return WorkflowRevision(
        id=uuid4(),
        workflow_id=TARGET,
        workflow_variant_id=TARGET_VARIANT,
        version="3",
        created_at=datetime(2026, 12, 1, tzinfo=timezone.utc),
        flags=WorkflowRevisionFlags(is_agent=True, is_static=is_static),
        data=WorkflowRevisionData(uri="agenta:builtin:agent:v0", parameters={}),
    )


@pytest.fixture
def hidden():
    return set()


@pytest.fixture
def service(hidden):
    target = Workflow(id=TARGET, name="Email Summary", slug="email-summary-k3x9")
    service = WorkflowsService(workflows_dao=AsyncMock())

    def by_ref(ref):
        if ref.id == TARGET or ref.slug == target.slug:
            return target
        return None

    async def fetch_workflow(*, project_id, workflow_ref, include_archived=True):
        return by_ref(workflow_ref)

    async def query_workflows(*, project_id, read_scope, workflow_refs, **_):
        found = [by_ref(ref) for ref in workflow_refs]
        return [w for w in found if w is not None and w.id not in hidden]

    service.fetch_workflow = AsyncMock(side_effect=fetch_workflow)
    service.query_workflows = AsyncMock(side_effect=query_workflows)
    service.fetch_workflow_revision = AsyncMock(return_value=_head())
    return service


@pytest.fixture(autouse=True)
def rights(monkeypatch):
    """The person's decisions on the target agent and on its drive, allowed unless a test
    says otherwise."""
    rights = SimpleNamespace(agent={}, drive=True)

    async def on_agent(*, project_id, agent_id, action):
        return rights.agent.get(action, True)

    async def on_resource(*, project_id, kind, resource_id, action):
        assert action == Permission.EDIT_MOUNTS
        return rights.drive

    monkeypatch.setattr(platform_handlers, "_allowed_on_agent", on_agent)
    monkeypatch.setattr(platform_handlers, "_allowed_on_resource", on_resource)
    return rights


class _Triggers:
    def __init__(self) -> None:
        self.calls = []
        self.error = None

    async def create_schedule(self, *, project_id, user_id, schedule, principal):
        return self._create("schedule", schedule, principal)

    async def create_subscription(
        self, *, project_id, user_id, subscription, principal
    ):
        return self._create("subscription", subscription, principal)

    def _create(self, kind, payload, principal):
        if self.error is not None:
            raise self.error
        self.calls.append((kind, payload, principal))
        return SimpleNamespace(
            id=uuid4(),
            name=payload.name,
            data=payload.data,
            connection_id=getattr(payload, "connection_id", None),
        )


class _Mounts:
    def __init__(self) -> None:
        self.drive = SimpleNamespace(id=DRIVE)
        self.writes = []

    async def fetch_agent_drive(self, *, project_id, artifact_id):
        assert artifact_id == str(TARGET)
        return self.drive

    async def write_file(self, *, project_id, mount_id, path, content):
        validate_file_path(path)  # The service's own path check.
        self.writes.append((mount_id, path, content))
        return SimpleNamespace(path=path, size=len(content), etag="e1")


def _caller(agent_id=BUILDER_AGENT_ID):
    return SessionCaller(
        envelope=make_envelope(principal_id=USER, project_id=PROJECT),
        run_session_id="builder-chat",
        run_agent_id=agent_id,
        run_deadline=make_run_deadline(),
    )


async def _schedule(service, triggers, caller=None, **arguments):
    return await handle_create_agent_schedule(
        arguments={"agent": "email-summary-k3x9", "name": "Morning", **arguments},
        project_id=PROJECT,
        user_id=USER,
        workflows_service=service,
        session_caller=caller or _caller(),
        session_writes=SimpleNamespace(triggers_service=triggers),
    )


async def _subscription(service, triggers, **arguments):
    return await handle_create_agent_subscription(
        arguments={
            "agent": "email-summary-k3x9",
            "name": "New pull request",
            "connection_id": str(CONNECTION),
            "data": {"event_key": "GITHUB_PULL_REQUEST_EVENT"},
            **arguments,
        },
        project_id=PROJECT,
        user_id=USER,
        workflows_service=service,
        session_caller=_caller(),
        session_writes=SimpleNamespace(triggers_service=triggers),
    )


async def _write(service, mounts, caller=None, **arguments):
    return await handle_write_agent_file(
        arguments={
            "agent": "email-summary-k3x9",
            "path": "job-hunt/profile.md",
            "content": "# Profile\n",
            **arguments,
        },
        project_id=PROJECT,
        user_id=USER,
        workflows_service=service,
        mounts_service=mounts,
        session_caller=caller or _caller(),
    )


async def _steps(service, caller=None, **arguments):
    arguments = {"agent": "email-summary-k3x9", "steps": [], **arguments}
    if arguments["steps"] is None:
        del arguments["steps"]
    return await handle_suggest_next_steps(
        arguments=arguments,
        project_id=PROJECT,
        user_id=USER,
        workflows_service=service,
        session_caller=caller or _caller(),
    )


def _code(result):
    assert not result.ok, result.content
    return result.content.code


# -- registration -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "op,permission",
    [
        ("create_agent_schedule", Permission.EDIT_TRIGGERS),
        ("create_agent_subscription", Permission.EDIT_TRIGGERS),
        ("write_agent_file", Permission.EDIT_MOUNTS),
        ("suggest_next_steps", Permission.VIEW_WORKFLOWS),
    ],
)
def test_each_op_needs_the_right_of_the_route_it_replaces(op, permission):
    entry = PLATFORM_OPS[op]
    registration = PLATFORM_TOOL_HANDLERS[entry.handler]

    assert registration.elevated_permission == permission
    assert registration.requires_elevation is None
    assert registration.needs_session_caller
    assert registration.needs_agent_read_scope
    assert entry.context_bindings == {}
    assert registration.needs_session_writes == op.startswith("create_agent_")
    assert entry.timeout_ms == registration.timeout_ms


# -- create_agent_schedule / create_agent_subscription ----------------------------------


async def test_a_schedule_runs_the_named_agent_as_the_person(service):
    triggers = _Triggers()
    result = await _schedule(service, triggers, data=SCHEDULE)

    assert result.ok, result.content
    kind, payload, principal = triggers.calls[0]
    assert kind == "schedule"
    assert payload.data.references["workflow_variant"].id == TARGET_VARIANT
    assert payload.data.schedule == "0 7 * * 1-5"
    assert principal.id == USER
    assert result.content["agent"]["slug"] == "email-summary-k3x9"
    assert result.content["schedule"]["name"] == "Morning"
    assert result.content["schedule"]["schedule"] == "0 7 * * 1-5"


async def test_a_subscription_runs_the_named_agent_on_the_connection(service):
    triggers = _Triggers()
    result = await _subscription(service, triggers)

    assert result.ok, result.content
    kind, payload, _ = triggers.calls[0]
    assert kind == "subscription"
    assert payload.connection_id == CONNECTION
    assert payload.data.references["workflow_variant"].id == TARGET_VARIANT
    assert result.content["subscription"]["event_key"] == "GITHUB_PULL_REQUEST_EVENT"


async def test_another_agent_is_refused(service):
    triggers = _Triggers()
    result = await _schedule(
        service, triggers, caller=_caller(OTHER_AGENT), data=SCHEDULE
    )

    assert _code(result) == "agent_not_allowed"
    assert result.content.message == "Only the builder can use this tool."
    assert triggers.calls == []


async def test_the_builder_itself_is_refused(service):
    """The builder is a static workflow, so naming it is refused before anything else."""
    service.fetch_workflow_revision.return_value = _head(is_static=True)
    triggers = _Triggers()
    result = await _schedule(service, triggers, agent="__ag__builder", data=SCHEDULE)

    assert _code(result) == "agent_is_static"
    assert triggers.calls == []


async def test_a_hidden_agent_answers_like_an_unknown_one(service, hidden):
    triggers = _Triggers()
    hidden.add(TARGET)
    hidden_answer = await _schedule(service, triggers, data=SCHEDULE)
    service.fetch_workflow_revision.return_value = None
    unknown_answer = await _schedule(
        service, triggers, agent="no-such-agent", data=SCHEDULE
    )

    assert _code(hidden_answer) == "agent_not_found"
    assert hidden_answer.content.model_dump()["code"] == _code(unknown_answer)
    assert triggers.calls == []


async def test_without_the_right_to_edit_the_agent_nothing_is_created(service, rights):
    rights.agent[Permission.EDIT_WORKFLOWS] = False
    triggers = _Triggers()
    result = await _schedule(service, triggers, data=SCHEDULE)

    assert _code(result) == "access_denied"
    assert triggers.calls == []


@pytest.mark.parametrize(
    "arguments",
    [
        {"data": {**SCHEDULE, "references": {"workflow_variant": {"id": "x"}}}},
        {"data": {**SCHEDULE, "run_at": "2026-12-02T07:00:00Z"}},
        {"data": SCHEDULE, "flags": {"is_hidden": True}},
        {"data": "0 7 * * *"},
    ],
)
async def test_the_destination_and_server_fields_cannot_be_sent(service, arguments):
    triggers = _Triggers()
    result = await _schedule(service, triggers, **arguments)

    assert _code(result) == "invalid_arguments"
    assert triggers.calls == []


@pytest.mark.parametrize(
    "error,code",
    [
        (
            ConnectionNotFoundError(connection_id=str(CONNECTION)),
            "connection_not_found",
        ),
        (TriggerReferenceInvalid(), "agent_not_runnable"),
        (EntityCreationConflict(entity="Subscription"), "trigger_exists"),
    ],
)
async def test_a_refusal_of_the_triggers_service_is_said_to_the_model(
    service, error, code
):
    triggers = _Triggers()
    triggers.error = error
    result = await _subscription(service, triggers)

    assert _code(result) == code
    assert result.content.next_step


async def test_dispatch_hands_the_session_writes_to_the_trigger_creates(
    service, monkeypatch
):
    triggers = _Triggers()

    async def caller_of(_access, **_kwargs):
        return _caller()

    monkeypatch.setattr(platform_handlers, "session_caller_of", caller_of)
    result = await dispatch_platform_tool_handler(
        call_ref=CREATE_AGENT_SCHEDULE_CALL_REF,
        arguments={"agent": "email-summary-k3x9", "name": "Morning", "data": SCHEDULE},
        headers={},
        project_id=PROJECT,
        user_id=USER,
        workflows_service=service,
        tracing_service=None,
        run_admission=NoopRunAdmission(),
        session_writes=SimpleNamespace(triggers_service=triggers),
        run_deadline=None,
    )

    assert result.ok, result.content
    assert len(triggers.calls) == 1


# -- write_agent_file -------------------------------------------------------------------


async def test_a_file_is_written_into_the_drive_created_with_the_agent(service):
    mounts = _Mounts()
    result = await _write(service, mounts)

    assert result.ok, result.content
    assert mounts.writes == [(DRIVE, "job-hunt/profile.md", b"# Profile\n")]
    assert result.content["drive_id"] == str(DRIVE)
    assert result.content["path"] == "job-hunt/profile.md"
    assert result.content["agent"]["name"] == "Email Summary"


async def test_an_agent_without_a_drive_of_its_own_is_refused(service):
    mounts = _Mounts()
    mounts.drive = None
    result = await _write(service, mounts)

    assert _code(result) == "agent_drive_not_found"
    assert result.content.message == "This agent has no drive created with it."
    assert mounts.writes == []


async def test_a_drive_the_person_may_not_write_answers_like_no_drive(service, rights):
    rights.drive = False
    mounts = _Mounts()
    result = await _write(service, mounts)

    assert _code(result) == "agent_drive_not_found"
    assert mounts.writes == []


@pytest.mark.parametrize(
    "path",
    [
        "/etc/profile.md",
        "../profile.md",
        "notes/../../x.md",
        "notes/a\x01b.md",
        ".git/config",
        "agents/run.json",
        "",
    ],
)
async def test_a_path_outside_the_drive_writes_nothing(service, path):
    mounts = _Mounts()
    result = await _write(service, mounts, path=path)

    assert _code(result) == "drive_path_invalid"
    assert mounts.writes == []


async def test_a_file_above_64_kib_is_refused(service):
    mounts = _Mounts()
    result = await _write(service, mounts, content="x" * 65_537)

    assert _code(result) == "file_too_large"
    assert mounts.writes == []


async def test_another_agent_cannot_write_a_file(service):
    mounts = _Mounts()
    result = await _write(service, mounts, caller=_caller(OTHER_AGENT))

    assert _code(result) == "agent_not_allowed"
    assert mounts.writes == []


# -- suggest_next_steps -----------------------------------------------------------------


async def test_the_steps_come_back_with_the_agent(service):
    steps = [{"kind": "connect_channel", "detail": "Talk to it from Slack"}]
    result = await _steps(service, steps=steps)

    assert result.ok, result.content
    assert result.content["steps"] == steps
    assert result.content["agent"]["id"] == str(TARGET)


async def test_no_extra_step_is_fine(service):
    result = await _steps(service)

    assert result.ok, result.content
    assert result.content["steps"] == []


@pytest.mark.parametrize(
    "steps",
    [
        [{"kind": "deploy", "detail": "Ship it"}],
        [{"kind": "share_access", "detail": "x" * 81}],
        [{"kind": "share_access", "detail": " "}],
        [{"kind": "share_access"}],
        [{"kind": "share_access", "detail": "Team"}] * 4,
        None,
    ],
)
async def test_a_step_out_of_the_rules_is_refused(service, steps):
    # `None` stands for a call without `steps`: the field is required.
    result = await _steps(service, steps=steps)

    assert _code(result) == "invalid_arguments"


async def test_an_unknown_kind_lists_the_kinds(service):
    result = await _steps(service, steps=[{"kind": "deploy", "detail": "Ship"}])

    assert "`connect_channel`, `share_access`, `connect_app`" in result.content.message


async def test_an_agent_the_person_may_not_read_is_unknown(service, rights):
    rights.agent[Permission.VIEW_WORKFLOWS] = False
    result = await _steps(service)

    assert _code(result) == "agent_not_found"


async def test_another_agent_cannot_suggest_steps(service):
    result = await _steps(service, caller=_caller(OTHER_AGENT))

    assert _code(result) == "agent_not_allowed"
