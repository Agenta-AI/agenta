"""`export_agent_package`: the reserved handler, its registration and its failure codes."""

import json
from types import SimpleNamespace
from uuid import uuid4

import pytest

from oss.src.core.access.dtos import ResourceKind
from oss.src.core.access.permissions.types import Permission
from oss.src.core.agent_templates.handlers import (
    EXPORT_AGENT_PACKAGE_CALL_REF,
    handle_export_agent_package,
)
from oss.src.core.sharing.dtos import AgentReadScope
from oss.src.core.tools import platform_handlers
from oss.src.core.tools.exceptions import PlatformToolHandlerRefused

from oss.tests.pytest.unit.agent_templates.export_fakes import (
    USER_ID,
    FakeAccess,
    build_world,
)

SESSION_ID = "session-1"


def _caller(world, session_id=SESSION_ID, agent_id=None):
    return SimpleNamespace(run_session_id=session_id, run_agent_id=agent_id)


async def _call(world, arguments, *, access=None, read_scope=None, caller=None):
    return await handle_export_agent_package(
        arguments=arguments,
        project_id=world.project_id,
        user_id=USER_ID,
        workflows_service=world.workflows,
        mounts_service=world.mounts,
        agent_template_exporter=world.exporter,
        agent_read_scope=read_scope or AgentReadScope(owner_user_id=None),
        access=access or FakeAccess(),
        session_caller=caller or _caller(world),
    )


def _error(result):
    assert result.ok is False
    return result.content


def test_registration_demands_a_drive_write_and_takes_the_exporter():
    registration = platform_handlers.PLATFORM_TOOL_HANDLERS[
        EXPORT_AGENT_PACKAGE_CALL_REF
    ]

    # No router-level elevation: the handler refuses a caller without `EDIT_MOUNTS`
    # itself, so the model gets `access_denied` with a next step, not a bare 403.
    assert registration.elevated_permission is None
    assert (
        platform_handlers.required_elevated_permission(
            call_ref=EXPORT_AGENT_PACKAGE_CALL_REF, arguments={}
        )
        is None
    )
    assert registration.needs_mounts
    assert registration.needs_agent_read_scope
    assert registration.needs_session_caller
    assert registration.needs_agent_template_exporter
    # The SDK op catalog is the only definition of the op.
    assert (
        EXPORT_AGENT_PACKAGE_CALL_REF not in platform_handlers.PLATFORM_TOOL_DEFINITIONS
    )
    op = platform_handlers.PLATFORM_OPS["export_agent_package"]
    assert op.handler == EXPORT_AGENT_PACKAGE_CALL_REF
    assert op.timeout_ms == registration.timeout_ms


@pytest.mark.asyncio
async def test_dispatch_hands_the_exporter_to_the_handler(monkeypatch):
    seen = {}

    async def fake_handler(**kwargs):
        seen.update(kwargs)
        return platform_handlers.PlatformHandlerResult(content={"ok": True})

    async def fake_caller(access, **_):
        return "caller"

    registration = platform_handlers.PLATFORM_TOOL_HANDLERS[
        EXPORT_AGENT_PACKAGE_CALL_REF
    ]
    monkeypatch.setitem(
        platform_handlers.PLATFORM_TOOL_HANDLERS,
        EXPORT_AGENT_PACKAGE_CALL_REF,
        type(registration)(**{**registration.__dict__, "handler": fake_handler}),
    )
    monkeypatch.setattr(platform_handlers, "session_caller_of", fake_caller)
    exporter = object()

    await platform_handlers.dispatch_platform_tool_handler(
        call_ref=EXPORT_AGENT_PACKAGE_CALL_REF,
        arguments={},
        headers={},
        project_id=uuid4(),
        user_id=uuid4(),
        workflows_service=None,
        tracing_service=None,
        run_admission=None,
        mounts_service="mounts",
        agent_read_scope="scope",
        agent_template_exporter=exporter,
        run_deadline=None,
    )

    assert seen["agent_template_exporter"] is exporter
    assert seen["mounts_service"] == "mounts"
    assert seen["agent_read_scope"] == "scope"
    assert seen["session_caller"] == "caller"


@pytest.mark.asyncio
async def test_one_argument_call_writes_the_package_into_the_session():
    world = await build_world()

    result = await _call(world, {"agent": "seo-assistant"})

    assert result.ok is True
    content = result.content
    assert content["output_dir"].startswith("templates/seo-assistant-")
    assert content["key"] == "seo-assistant" and content["version"] == "1.0.0"
    mount = await world.session_mount(SESSION_ID)
    written = world.files(mount, content["output_dir"] + "/")
    assert (
        sorted(path[len(content["output_dir"]) + 1 :] for path in written)
        == (content["files"])
    )
    # The connection on the excluded MCP server is listed, not fatal.
    excluded = {(item["kind"], item["name"]) for item in content["excluded"]}
    assert ("mcp_server", "firecrawl") in excluded
    assert ("connection", "firecrawl") in excluded
    json.dumps(content)


@pytest.mark.asyncio
async def test_without_agent_the_calling_agent_exports_itself():
    world = await build_world()

    result = await _call(world, {}, caller=_caller(world, agent_id=world.agent_id))

    assert result.ok is True and result.content["key"] == "seo-assistant"


@pytest.mark.asyncio
async def test_bound_values_in_the_arguments_are_ignored_for_the_run_credential():
    world = await build_world()
    other = await build_world()

    result = await _call(
        world,
        {"session_id": "forged-session", "caller_agent_id": str(other.agent_id)},
        caller=_caller(world, agent_id=world.agent_id),
    )

    assert result.ok is True and result.content["key"] == "seo-assistant"
    forged = await world.mounts.fetch_session_mount(
        project_id=world.project_id, session_id="forged-session"
    )
    assert forged is None
    written = await world.mounts.fetch_session_mount(
        project_id=world.project_id, session_id=SESSION_ID
    )
    assert world.files(written, result.content["output_dir"] + "/")


@pytest.mark.asyncio
async def test_unknown_hidden_and_cross_project_agents_answer_agent_not_found():
    world = await build_world()
    other = await build_world()

    for agent in ("nope", str(uuid4()), str(other.agent_id), "Not A Slug!"):
        assert _error(await _call(world, {"agent": agent})).code == "agent_not_found"

    world.workflows.hidden.add(world.agent_id)
    assert _error(await _call(world, {"agent": "seo-assistant"})).code == (
        "agent_not_found"
    )
    world.workflows.hidden.clear()
    denied = FakeAccess().deny(ResourceKind.AGENT, world.agent_id)
    assert _error(
        await _call(world, {"agent": "seo-assistant"}, access=denied)
    ).code == ("agent_not_found")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "access_factory",
    [
        lambda world: FakeAccess(denied_actions={Permission.EDIT_SESSIONS}),
        lambda world: FakeAccess().deny(
            ResourceKind.SESSION, SESSION_ID, Permission.EDIT_SESSIONS
        ),
    ],
)
async def test_a_caller_who_may_not_write_the_session_is_refused(access_factory):
    world = await build_world()

    error = _error(
        await _call(world, {"agent": "seo-assistant"}, access=access_factory(world))
    )

    assert error.code == "access_denied"
    assert world.dao.upsert_calls == 0


def _mount_rows(world):
    return {key: mount.model_dump() for key, mount in world.dao.mounts.items()}


@pytest.mark.asyncio
async def test_a_caller_without_project_mount_writes_creates_no_mount():
    world = await build_world()
    before = _mount_rows(world)

    error = _error(
        await _call(
            world,
            {"agent": "seo-assistant"},
            access=FakeAccess(denied_actions={Permission.EDIT_MOUNTS}),
        )
    )

    assert error.code == "access_denied"
    assert _mount_rows(world) == before
    assert world.dao.upsert_calls == 0


@pytest.mark.asyncio
async def test_a_caller_who_may_not_write_the_session_drive_changes_no_mount_row():
    world = await build_world()
    mount = await world.session_mount(SESSION_ID)
    upserts = world.dao.upsert_calls
    before = _mount_rows(world)
    access = FakeAccess().deny(ResourceKind.MOUNT, mount.id, Permission.EDIT_MOUNTS)

    error = _error(await _call(world, {"agent": "seo-assistant"}, access=access))

    assert error.code == "access_denied"
    assert world.files(mount) == {}
    assert _mount_rows(world) == before
    assert world.dao.upsert_calls == upserts


@pytest.mark.asyncio
async def test_an_archived_session_drive_is_never_reactivated():
    world = await build_world()
    mount = await world.session_mount(SESSION_ID)
    await world.dao.archive_mount(
        project_id=world.project_id, user_id=USER_ID, mount_id=mount.id
    )
    upserts = world.dao.upsert_calls
    before = _mount_rows(world)

    error = _error(await _call(world, {"agent": "seo-assistant"}))

    assert error.code == "drive_error"
    assert _mount_rows(world) == before
    assert world.dao.upsert_calls == upserts


@pytest.mark.asyncio
async def test_a_missing_session_drive_is_created_insert_only():
    world = await build_world()

    result = await _call(world, {"agent": "seo-assistant"})

    assert result.ok is True
    assert world.dao.upsert_calls == 0
    mount = await world.mounts.fetch_session_mount(
        project_id=world.project_id, session_id=SESSION_ID
    )
    assert mount is not None and mount.session_id == SESSION_ID


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "denied, selection",
    [
        (Permission.VIEW_TRIGGERS, {"include_automation_keys": ["weekly-plan"]}),
        (Permission.VIEW_MCP_ENDPOINTS, {"include_mcp_server_names": ["docs-mcp"]}),
        (Permission.VIEW_MOUNTS, {"include_agent_file_paths": ["guides/tone.md"]}),
    ],
)
async def test_an_unreadable_source_part_answers_access_denied(denied, selection):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")

    error = _error(
        await _call(
            world,
            {"agent": "seo-assistant", "selection": selection},
            access=FakeAccess(denied_actions={denied}),
        )
    )

    assert error.code == "access_denied"


@pytest.mark.asyncio
async def test_a_denied_home_drive_share_answers_access_denied_for_its_files():
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    access = FakeAccess().deny(
        ResourceKind.MOUNT, world.drive.id, Permission.VIEW_MOUNTS
    )

    error = _error(
        await _call(
            world,
            {
                "agent": "seo-assistant",
                "selection": {"include_agent_file_paths": ["guides/tone.md"]},
            },
            access=access,
        )
    )

    assert error.code == "access_denied"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "arguments",
    [
        {"selection": {"include_agent_file_paths": ["guides"]}},
        {"selection": {"include_connection_keys": ["firecrawl"]}},
        {
            "selection": {
                "include_connection_keys": ["docs-mcp"],
                "include_mcp_server_names": [],
            }
        },
        {"selection": {"include_skill_names": "article-brief"}},
        {"metadata": {"key": "Bad Key"}},
        {"parent_dir": "../escape"},
    ],
)
async def test_an_invalid_request_answers_template_export_invalid(arguments):
    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")

    error = _error(await _call(world, {"agent": "seo-assistant", **arguments}))

    assert error.code == "template_export_invalid"
    assert error.retryable is False and error.next_step


@pytest.mark.asyncio
async def test_unknown_fields_and_bad_json_answer_invalid_arguments():
    world = await build_world()

    assert _error(await _call(world, {"agent": "seo-assistant", "dir": "x"})).code == (
        "invalid_arguments"
    )
    assert _error(await _call(world, "{not json")).code == ("invalid_arguments")


@pytest.mark.asyncio
async def test_a_missing_session_caller_is_our_bug_not_the_models():
    world = await build_world()

    with pytest.raises(PlatformToolHandlerRefused):
        await _call(world, {"agent": "seo-assistant"}, caller=_caller(world, None))


@pytest.mark.asyncio
async def test_five_occupied_folders_answer_a_retryable_drive_error():
    world = await build_world()
    mount = await world.session_mount(SESSION_ID)
    world.suffixes = [f"s{index}" for index in range(5)]
    for index in range(5):
        world.put(f"templates/seo-assistant-s{index}/x.md", b"x", mount=mount)

    error = _error(await _call(world, {"agent": "seo-assistant"}))

    assert error.code == "drive_error"
    assert error.retryable is True and error.next_step


@pytest.mark.asyncio
async def test_a_storage_failure_on_a_selected_file_answers_drive_error():
    from miniopy_async.error import InvalidResponseError

    world = await build_world()
    world.put("guides/tone.md", b"Warm.\n")
    inner = world.mounts

    class _Failing:
        def __getattr__(self, name):
            return getattr(inner, name)

        async def read_file_bytes(self, **kwargs):
            raise InvalidResponseError(502, "text/html", "<html/>")

    world.exporter._mounts = _Failing()

    error = _error(
        await _call(
            world,
            {
                "agent": "seo-assistant",
                "selection": {"include_agent_file_paths": ["guides/tone.md"]},
            },
        )
    )

    assert error.code == "drive_error"
    assert error.retryable is True and error.next_step
