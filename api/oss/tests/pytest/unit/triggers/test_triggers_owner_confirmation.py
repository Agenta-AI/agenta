"""A trigger runs as its owner, so a change to its workflow by another person needs
the owner's confirmation before the trigger runs it."""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from oss.src.apis.fastapi.triggers.router import _owner_confirmation_required
from oss.src.core.access.dtos import DecisionReason, PrincipalKind, PrincipalRef
from oss.src.core.triggers.dtos import (
    TriggerSchedule,
    TriggerScheduleCreate,
    TriggerScheduleData,
    TriggerScheduleEdit,
    TriggerScheduleFlags,
    TriggerSubscription,
    TriggerSubscriptionData,
    TriggerSubscriptionFlags,
)
from oss.src.core.triggers.exceptions import OwnerConfirmationRequired
from oss.src.core.triggers.service import TriggersService
from oss.src.core.triggers.utils import CONFIRMED_REVISION_KEY
from oss.src.core.workflows.dtos import ResolvedTarget
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.tests.pytest.utils.principals import (
    AllowingAccessService,
    DenyingAccessService,
)


OWNER = PrincipalRef(kind=PrincipalKind.HUMAN, id=uuid4())
MEMBER = PrincipalRef(kind=PrincipalKind.HUMAN, id=uuid4())


def _data():
    return TriggerScheduleData(
        event_key="cron.tick",
        schedule="0 * * * *",
        references={"workflow": {"slug": "agent"}},
    )


def _schedule(*, principal=OWNER, meta=None, is_active=True):
    return TriggerSchedule(
        id=uuid4(),
        created_by_id=uuid4(),
        principal=principal,
        meta=meta,
        flags=TriggerScheduleFlags(is_active=is_active),
        data=_data(),
    )


def _target(*, author, revision_id=None, is_static=False):
    return ResolvedTarget(
        artifact_id=uuid4(),
        revision_id=revision_id or uuid4(),
        author=author,
        is_static=is_static,
    )


def _dispatcher(target, *, access_service=None):
    from oss.src.core.sharing.admission import RunAdmission

    access = access_service or AllowingAccessService()
    dao = MagicMock()
    dao.dedup_seen = AsyncMock(return_value=False)
    dao.dedup_seen_schedule = AsyncMock(return_value=False)
    dao.update_delivery = AsyncMock()
    dao.refuse_delivery = AsyncMock()
    claims = MagicMock()
    claims.claim_trigger_delivery = AsyncMock(return_value=True)
    workflows = MagicMock()
    workflows.resolve_request_target = AsyncMock(return_value=target)
    dispatch = AsyncMock(return_value="run-1")
    dispatcher = TriggersDispatcher(
        run_admission=RunAdmission(access_service=access, workflows_service=workflows),
        triggers_dao=dao,
        session_claims_dao=claims,
        workflows_service=workflows,
        dispatch_fn=dispatch,
        access_service=access,
    )
    return SimpleNamespace(dispatcher=dispatcher, dao=dao, dispatch=dispatch)


async def _fire(setup, schedule):
    await setup.dispatcher.dispatch_schedule(
        project_id=uuid4(), schedule=schedule, event_id="tick-1", event={}
    )


def _assert_paused_for_change(setup):
    kwargs = setup.dao.refuse_delivery.await_args.kwargs
    assert kwargs["reason"] == "unconfirmed_change"
    assert kwargs["delivery"].data.error_details.code == "unconfirmed_change"
    setup.dispatch.assert_not_awaited()


# -- dispatch -------------------------------------------------------------------


async def test_a_revision_by_another_member_pauses_the_schedule():
    setup = _dispatcher(_target(author=MEMBER.id))
    await _fire(setup, _schedule())
    _assert_paused_for_change(setup)


async def test_a_revision_by_the_owner_runs():
    setup = _dispatcher(_target(author=OWNER.id))
    await _fire(setup, _schedule())
    setup.dao.refuse_delivery.assert_not_awaited()
    setup.dispatch.assert_awaited_once()


async def test_the_confirmed_revision_runs_whoever_committed_it():
    target = _target(author=MEMBER.id)
    setup = _dispatcher(target)
    await _fire(
        setup, _schedule(meta={CONFIRMED_REVISION_KEY: str(target.revision_id)})
    )
    setup.dispatch.assert_awaited_once()


async def test_a_later_revision_than_the_confirmed_one_pauses():
    setup = _dispatcher(_target(author=MEMBER.id))
    await _fire(setup, _schedule(meta={CONFIRMED_REVISION_KEY: str(uuid4())}))
    _assert_paused_for_change(setup)


async def test_a_static_workflow_needs_no_confirmation():
    setup = _dispatcher(_target(author=None, is_static=True))
    await _fire(setup, _schedule())
    setup.dispatch.assert_awaited_once()


async def test_a_service_account_owner_runs_its_own_revision():
    account = PrincipalRef(kind=PrincipalKind.SERVICE_ACCOUNT, id=uuid4())
    setup = _dispatcher(_target(author=account.id))
    await _fire(setup, _schedule(principal=account))
    setup.dispatch.assert_awaited_once()


async def test_a_legacy_key_owner_runs_a_revision_by_the_key_creator():
    """A key made before personal keys commits as its creator, so a revision by the
    creator is the owner's own."""
    key = PrincipalRef(kind=PrincipalKind.API_KEY, id=uuid4())
    access = AllowingAccessService()
    access.acting_users[key.id] = OWNER.id
    setup = _dispatcher(_target(author=OWNER.id), access_service=access)
    await _fire(setup, _schedule(principal=key))
    setup.dispatch.assert_awaited_once()

    setup = _dispatcher(_target(author=MEMBER.id), access_service=access)
    await _fire(setup, _schedule(principal=key))
    _assert_paused_for_change(setup)


async def test_an_owner_without_rights_does_not_run_even_their_own_revision():
    setup = _dispatcher(
        _target(author=OWNER.id),
        access_service=DenyingAccessService(reason=DecisionReason.NOT_MEMBER),
    )
    await _fire(setup, _schedule())
    assert setup.dao.refuse_delivery.await_args.kwargs["reason"] == "access_denied"
    setup.dispatch.assert_not_awaited()


async def test_every_run_path_checks_the_revision():
    """A run that skips the schedule's on/off gate (a run started by hand) still
    goes through `_run`, which refuses an unconfirmed revision."""
    setup = _dispatcher(_target(author=MEMBER.id))
    await setup.dispatcher._run(
        project_id=uuid4(),
        entity=_schedule(is_active=False),
        event_id="manual-1",
        event={},
    )
    _assert_paused_for_change(setup)


async def test_a_subscription_follows_the_same_rule():
    setup = _dispatcher(_target(author=MEMBER.id))
    subscription = TriggerSubscription(
        id=uuid4(),
        created_by_id=uuid4(),
        principal=OWNER,
        connection_id=uuid4(),
        flags=TriggerSubscriptionFlags(),
        data=TriggerSubscriptionData(
            event_key="github.issue.opened",
            references={"workflow": {"slug": "agent"}},
        ),
    )
    await setup.dispatcher.dispatch_subscription(
        project_id=uuid4(),
        subscription=subscription,
        event_id="evt-1",
        event={"metadata": {"id": "evt-1"}, "payload": {}},
    )
    _assert_paused_for_change(setup)


# -- save and start ---------------------------------------------------------------


def _service(*, existing=None, target=None):
    dao = MagicMock()
    dao.create_schedule = AsyncMock(side_effect=lambda **kw: kw["schedule"])
    dao.fetch_schedule = AsyncMock(return_value=existing)
    dao.edit_schedule = AsyncMock(side_effect=lambda **kw: kw["schedule"])
    workflows = MagicMock()
    workflows.resolve_request_target = AsyncMock(return_value=target)
    service = TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=MagicMock(),
        workflows_service=workflows,
    )
    service._validate_references = AsyncMock(return_value=None)
    return service, dao


async def test_creating_a_schedule_confirms_the_current_revision():
    target = _target(author=MEMBER.id)
    service, dao = _service(target=target)
    created = await service.create_schedule(
        project_id=uuid4(),
        user_id=OWNER.id,
        schedule=TriggerScheduleCreate(
            data=_data(), meta={CONFIRMED_REVISION_KEY: str(uuid4()), "note": "kept"}
        ),
        principal=OWNER,
    )
    assert created.meta == {
        "note": "kept",
        CONFIRMED_REVISION_KEY: str(target.revision_id),
    }


async def test_saving_a_schedule_confirms_the_current_revision():
    target = _target(author=OWNER.id)
    existing = _schedule()
    service, dao = _service(existing=existing, target=target)
    edited = await service.edit_schedule(
        project_id=uuid4(),
        user_id=MEMBER.id,
        schedule=TriggerScheduleEdit(id=existing.id, data=_data()),
        principal=MEMBER,
    )
    assert edited.meta == {CONFIRMED_REVISION_KEY: str(target.revision_id)}
    assert dao.edit_schedule.await_args.kwargs["principal"] == MEMBER


async def test_the_owner_start_confirms_and_the_next_fire_runs():
    target = _target(author=MEMBER.id)
    paused = _schedule(meta={"paused_reason": "unconfirmed_change"}, is_active=False)
    service, dao = _service(existing=paused, target=target)
    started = await service.set_schedule_active(
        project_id=uuid4(),
        user_id=OWNER.id,
        schedule_id=paused.id,
        is_active=True,
    )
    assert started.flags.is_active is True
    assert started.meta == {CONFIRMED_REVISION_KEY: str(target.revision_id)}

    setup = _dispatcher(target)
    await _fire(
        setup,
        paused.model_copy(update={"meta": started.meta, "flags": started.flags}),
    )
    setup.dispatch.assert_awaited_once()


async def test_a_member_cannot_start_a_schedule_that_waits_for_its_owner():
    paused = _schedule(meta={"paused_reason": "unconfirmed_change"}, is_active=False)
    service, dao = _service(existing=paused, target=_target(author=MEMBER.id))
    with pytest.raises(OwnerConfirmationRequired):
        await service.set_schedule_active(
            project_id=uuid4(),
            user_id=MEMBER.id,
            schedule_id=paused.id,
            is_active=True,
        )
    dao.edit_schedule.assert_not_awaited()


async def test_a_member_start_confirms_nothing_when_no_confirmation_is_needed():
    paused = _schedule(is_active=False)
    service, dao = _service(existing=paused, target=_target(author=OWNER.id))
    started = await service.set_schedule_active(
        project_id=uuid4(),
        user_id=MEMBER.id,
        schedule_id=paused.id,
        is_active=True,
    )
    assert started.flags.is_active is True
    assert CONFIRMED_REVISION_KEY not in (started.meta or {})


async def test_a_stored_change_to_a_static_workflow_is_not_platform_code():
    """A static workflow with editable fields resolves with the author of its stored
    change, so the change needs the owner's confirmation like any other."""
    from oss.src.core.workflows.service import WorkflowsService

    service = WorkflowsService(workflows_dao=MagicMock())
    revision = SimpleNamespace(
        artifact_id=uuid4(), id=uuid4(), slug="__ag__builder", author=MEMBER.id
    )
    service._ensure_request_revision = AsyncMock(return_value=revision)
    target = await service.resolve_request_target(
        project_id=uuid4(), request=SimpleNamespace()
    )
    assert target.is_static is False
    assert target.author == MEMBER.id

    setup = _dispatcher(target)
    await _fire(setup, _schedule())
    _assert_paused_for_change(setup)

    service._ensure_request_revision = AsyncMock(
        return_value=SimpleNamespace(
            artifact_id=uuid4(), id=uuid4(), slug="__ag__builder", author=None
        )
    )
    target = await service.resolve_request_target(
        project_id=uuid4(), request=SimpleNamespace()
    )
    assert target.is_static is True


INSTALLATION = PrincipalRef(kind=PrincipalKind.INSTALLATION, id=uuid4())


def _channel_schedule(*, is_active=True):
    """A run of a channel trigger acts as the person stored as its creator."""
    return _schedule(principal=INSTALLATION, is_active=is_active).model_copy(
        update={"created_by_id": OWNER.id}
    )


async def test_a_channel_schedule_runs_a_revision_by_the_person_it_acts_as():
    setup = _dispatcher(_target(author=OWNER.id))
    await _fire(setup, _channel_schedule())
    setup.dispatch.assert_awaited_once()

    setup = _dispatcher(_target(author=MEMBER.id))
    await _fire(setup, _channel_schedule())
    _assert_paused_for_change(setup)


async def test_the_person_a_channel_schedule_acts_as_confirms_it():
    target = _target(author=MEMBER.id)
    paused = _channel_schedule(is_active=False)
    service, dao = _service(existing=paused, target=target)
    started = await service.set_schedule_active(
        project_id=uuid4(),
        user_id=OWNER.id,
        schedule_id=paused.id,
        is_active=True,
    )
    assert started.meta == {CONFIRMED_REVISION_KEY: str(target.revision_id)}

    service, dao = _service(existing=paused, target=target)
    with pytest.raises(OwnerConfirmationRequired):
        await service.set_schedule_active(
            project_id=uuid4(),
            user_id=MEMBER.id,
            schedule_id=paused.id,
            is_active=True,
        )


def _subscription_service(existing, target):
    dao = MagicMock()
    dao.fetch_subscription = AsyncMock(return_value=existing)
    dao.edit_subscription = AsyncMock(side_effect=lambda **kw: kw["subscription"])
    workflows = MagicMock()
    workflows.resolve_request_target = AsyncMock(return_value=target)
    service = TriggersService(
        adapter_registry=MagicMock(),
        catalog_service=MagicMock(),
        triggers_dao=dao,
        connections_service=MagicMock(),
        workflows_service=workflows,
    )
    service._sync_provider_enabled = AsyncMock()
    return service, dao


async def test_subscription_start_follows_the_same_rule():
    target = _target(author=MEMBER.id)
    paused = TriggerSubscription(
        id=uuid4(),
        created_by_id=uuid4(),
        principal=OWNER,
        connection_id=uuid4(),
        flags=TriggerSubscriptionFlags(is_active=False),
        data=TriggerSubscriptionData(
            event_key="github.issue.opened",
            references={"workflow": {"slug": "agent"}},
        ),
    )
    service, dao = _subscription_service(paused, target)
    with pytest.raises(OwnerConfirmationRequired):
        await service.set_subscription_active(
            project_id=uuid4(),
            user_id=MEMBER.id,
            subscription_id=paused.id,
            is_active=True,
        )
    dao.edit_subscription.assert_not_awaited()

    started = await service.set_subscription_active(
        project_id=uuid4(),
        user_id=OWNER.id,
        subscription_id=paused.id,
        is_active=True,
    )
    assert started.meta == {CONFIRMED_REVISION_KEY: str(target.revision_id)}


async def test_saving_drops_a_confirmed_revision_sent_by_the_client():
    existing = _schedule()
    service, dao = _service(existing=existing, target=None)
    edited = await service.edit_schedule(
        project_id=uuid4(),
        user_id=MEMBER.id,
        schedule=TriggerScheduleEdit(
            id=existing.id, data=_data(), meta={CONFIRMED_REVISION_KEY: str(uuid4())}
        ),
        principal=MEMBER,
    )
    assert edited.meta == {}


async def test_a_session_schedule_runs_only_the_revision_it_confirmed():
    from oss.src.core.sessions.inputs.dtos import PendingInputKind
    from oss.src.core.triggers.dtos import TriggerScheduleSessionInput

    confirmed = uuid4()
    schedule = TriggerSchedule(
        id=uuid4(),
        created_by_id=OWNER.id,
        principal=OWNER,
        meta={CONFIRMED_REVISION_KEY: str(confirmed)},
        flags=TriggerScheduleFlags(is_active=True),
        data=TriggerScheduleData(
            event_key="session.child_update",
            run_at="2026-12-16T10:00:00Z",
            session_id="session-1",
            session_input=TriggerScheduleSessionInput(
                kind=PendingInputKind.child_update,
                content={
                    "session_id": "session-1",
                    "references": {"workflow": {"slug": "agent"}},
                    "data": {"inputs": {"messages": []}},
                },
            ),
        ),
    )

    async def fire(target):
        setup = _dispatcher(target)
        setup.dao.claim_schedule_delivery = AsyncMock(return_value=True)
        setup.dao.purge_hidden_schedule = AsyncMock(return_value=None)
        starts = MagicMock()
        starts.enqueue_session_input = AsyncMock(
            return_value=SimpleNamespace(model_dump=lambda **kw: {})
        )
        setup.dispatcher.session_starts_service = starts
        await setup.dispatcher.dispatch_schedule(
            project_id=uuid4(), schedule=schedule, event_id="tick-1", event={}
        )
        return setup, starts

    setup, starts = await fire(_target(author=MEMBER.id, revision_id=confirmed))
    starts.enqueue_session_input.assert_awaited_once()
    # The queued input names the checked revision, so a turn that starts later (the
    # session is busy) runs it, not a revision committed in the meantime.
    queued = starts.enqueue_session_input.await_args.kwargs["content"]
    assert queued["references"]["workflow_revision"] == {"id": str(confirmed)}
    assert queued["references"]["workflow"] == {"slug": "agent"}
    assert queued["flags"] == {"expected_revision_id": str(confirmed)}

    setup, starts = await fire(_target(author=MEMBER.id))
    starts.enqueue_session_input.assert_not_awaited()
    status = setup.dao.update_delivery.await_args.kwargs["status"]
    data = setup.dao.update_delivery.await_args.kwargs["data"]
    assert status.code == "403"
    assert data.error_details.code == "unconfirmed_change"


async def test_a_session_schedule_confirms_the_revision_of_its_turn():
    from oss.src.core.access.dtos import (
        RunAuthority,
        RunContext,
        RunEnvelope,
        RunOrigin,
    )
    from oss.src.core.sessions.inputs.dtos import PendingInputKind
    from oss.src.core.triggers.dtos import TriggerScheduleSessionInput

    target = _target(author=MEMBER.id)
    service, dao = _service(target=target)
    dao.create_schedule_if_absent = AsyncMock(
        side_effect=lambda **kw: kw["schedule"].model_copy(update={"id": uuid4()})
    )
    project_id = uuid4()
    await service.create_session_schedule(
        project_id=project_id,
        user_id=OWNER.id,
        schedule_id=uuid4(),
        event_key="session.child_update",
        run_at=datetime.now(timezone.utc),
        session_id="session-1",
        session_input=TriggerScheduleSessionInput(
            kind=PendingInputKind.child_update,
            content={
                "session_id": "session-1",
                "references": {"workflow_revision": {"id": str(uuid4())}},
                "data": {"inputs": {"messages": []}},
            },
        ),
        run_envelope=RunEnvelope(
            authority=RunAuthority(
                principal=OWNER, organization_id=uuid4(), project_id=project_id
            ),
            context=RunContext(origin=RunOrigin.SCHEDULE),
        ),
    )
    meta = dao.create_schedule_if_absent.await_args.kwargs["schedule"].meta
    assert meta == {CONFIRMED_REVISION_KEY: str(target.revision_id)}


async def test_a_wakeup_confirms_the_revision_of_its_target_session():
    from oss.src.core.access.dtos import (
        RunAuthority,
        RunContext,
        RunEnvelope,
        RunOrigin,
    )
    from oss.src.core.triggers.dtos import TriggerScheduleSetBy

    target = _target(author=MEMBER.id)
    service, dao = _service(target=target)
    dao.create_schedule_if_absent = AsyncMock(
        side_effect=lambda **kw: kw["schedule"].model_copy(update={"id": uuid4()})
    )
    project_id = uuid4()
    await service.create_wakeup(
        project_id=project_id,
        user_id=OWNER.id,
        schedule_id=uuid4(),
        run_at=datetime.now(timezone.utc),
        session_id="session-1",
        text="Check the pull request.",
        set_by=TriggerScheduleSetBy(agent_id=uuid4()),
        run_envelope=RunEnvelope(
            authority=RunAuthority(
                principal=OWNER, organization_id=uuid4(), project_id=project_id
            ),
            context=RunContext(origin=RunOrigin.SCHEDULE),
        ),
        references={"workflow": {"slug": "agent"}},
    )
    request = service.workflows_service.resolve_request_target.await_args.kwargs
    assert request["request"].references["workflow"].slug == "agent"
    meta = dao.create_schedule_if_absent.await_args.kwargs["schedule"].meta
    assert meta == {CONFIRMED_REVISION_KEY: str(target.revision_id)}


async def test_a_session_schedule_whose_target_resolves_to_nothing_is_refused():
    from oss.src.core.sessions.inputs.dtos import PendingInputKind
    from oss.src.core.triggers.dtos import TriggerScheduleSessionInput

    schedule = TriggerSchedule(
        id=uuid4(),
        created_by_id=OWNER.id,
        principal=OWNER,
        flags=TriggerScheduleFlags(is_active=True),
        data=TriggerScheduleData(
            event_key="session.child_update",
            run_at="2026-12-16T10:00:00Z",
            session_id="session-1",
            session_input=TriggerScheduleSessionInput(
                kind=PendingInputKind.child_update,
                content={
                    "session_id": "session-1",
                    "references": {"workflow": {"slug": "gone"}},
                    "data": {"inputs": {"messages": []}},
                },
            ),
        ),
    )
    setup = _dispatcher(None)
    setup.dao.claim_schedule_delivery = AsyncMock(return_value=True)
    starts = MagicMock()
    starts.enqueue_session_input = AsyncMock()
    setup.dispatcher.session_starts_service = starts
    await setup.dispatcher.dispatch_schedule(
        project_id=uuid4(), schedule=schedule, event_id="tick-1", event={}
    )
    starts.enqueue_session_input.assert_not_awaited()
    assert setup.dao.update_delivery.await_args.kwargs["status"].code == "400"


def test_the_refused_start_answers_403_with_a_code():
    error = _owner_confirmation_required(OwnerConfirmationRequired())
    assert error.status_code == 403
    assert error.detail["code"] == "owner_confirmation_required"
    assert error.detail["retryable"] is False


def test_a_pinned_revision_drops_environment_references():
    from oss.src.core.triggers.utils import pin_revision

    revision = uuid4()
    pinned = pin_revision(
        {
            "workflow": {"slug": "agent"},
            "environment": {"slug": "production"},
            "environment_revision": {"id": str(uuid4())},
        },
        revision,
    )

    # An environment reference resolves again when the queued turn starts and wins over
    # the revision, so it would run whatever the environment points to by then.
    assert pinned == {
        "workflow": {"slug": "agent"},
        "workflow_revision": {"id": str(revision)},
    }


def _static_session_schedule():
    from oss.src.core.sessions.inputs.dtos import PendingInputKind
    from oss.src.core.triggers.dtos import TriggerScheduleSessionInput

    return TriggerSchedule(
        id=uuid4(),
        created_by_id=OWNER.id,
        principal=OWNER,
        flags=TriggerScheduleFlags(is_active=True),
        data=TriggerScheduleData(
            event_key="session.child_update",
            run_at="2026-12-16T10:00:00Z",
            session_id="session-1",
            session_input=TriggerScheduleSessionInput(
                kind=PendingInputKind.child_update,
                content={
                    "session_id": "session-1",
                    "references": {"workflow": {"slug": "__ag__builder"}},
                    "data": {"inputs": {"messages": []}},
                },
            ),
        ),
    )


async def _queued_content(target):
    setup = _dispatcher(target)
    setup.dao.claim_schedule_delivery = AsyncMock(return_value=True)
    setup.dao.purge_hidden_schedule = AsyncMock(return_value=None)
    starts = MagicMock()
    starts.enqueue_session_input = AsyncMock(
        return_value=SimpleNamespace(model_dump=lambda **kw: {})
    )
    setup.dispatcher.session_starts_service = starts
    await setup.dispatcher.dispatch_schedule(
        project_id=uuid4(), schedule=_static_session_schedule(), event_id="t", event={}
    )
    starts.enqueue_session_input.assert_awaited_once()
    return starts.enqueue_session_input.await_args.kwargs["content"]


async def test_a_static_workflow_input_names_the_revision_it_was_checked_against():
    # Platform code with no stored change is not pinned in the references; the request
    # names the checked revision in its flags.
    platform = _target(author=None, is_static=True)

    queued = await _queued_content(platform)

    assert queued["references"] == {"workflow": {"slug": "__ag__builder"}}
    assert queued["flags"] == {"expected_revision_id": str(platform.revision_id)}


async def test_a_queued_input_is_delivered_only_for_its_checked_revision(monkeypatch):
    """Admission rejects a different or unresolved revision and accepts the expected
    revision, on the stored request a queued input is delivered with."""

    import json

    from oss.src.core.sessions.commands import delivery
    from oss.src.core.sessions.commands.dtos import (
        SessionCommand,
        SessionCommandKind,
        SessionCommandState,
    )
    from oss.src.core.sharing.admission import RunAdmission
    from oss.src.core.sharing.types import AdmissionDenied
    from oss.tests.pytest.utils.principals import make_envelope

    platform = _target(author=None, is_static=True)
    # Stored as JSON in the input row, then copied into the delivery command.
    stored = json.loads(json.dumps(await _queued_content(platform)))
    project_id = uuid4()
    envelope = make_envelope(
        principal_id=OWNER.id, project_id=project_id, origin="schedule"
    )

    async def envelope_of(**kwargs):
        return envelope

    monkeypatch.setattr(delivery, "deliverable_envelope", envelope_of)
    command = SessionCommand(
        id=uuid4(),
        project_id=project_id,
        session_id="session-1",
        kind=SessionCommandKind.continue_input,
        target_turn_id="execution-1",
        data={"request": stored},
        state=SessionCommandState.pending,
    )

    async def deliver(target):
        workflows = MagicMock()
        workflows.resolve_request_target = AsyncMock(return_value=target)
        workflows.invoke_workflow_detached = AsyncMock(return_value="run")
        admission = RunAdmission(
            access_service=AllowingAccessService(), workflows_service=workflows
        )
        try:
            await delivery.deliver_continue_input(
                command=command, workflows_service=workflows, run_admission=admission
            )
        except AdmissionDenied:
            workflows.invoke_workflow_detached.assert_not_awaited()
            return False
        workflows.invoke_workflow_detached.assert_awaited_once()
        return True

    other = ResolvedTarget(
        artifact_id=platform.artifact_id, revision_id=uuid4(), author=MEMBER.id
    )
    assert await deliver(other) is False
    assert await deliver(None) is False
    assert await deliver(platform) is True


@pytest.mark.parametrize("origin", ["schedule", "subscription"])
@pytest.mark.parametrize(
    "boundary", ["queued_dispatch", "approval_resume"], ids=["child-update", "resume"]
)
async def test_a_continuation_of_a_trigger_turn_runs_only_the_revision_it_ran(
    origin, boundary
):
    """A continuation with a trigger's authority must resolve to the revision its
    references name: admission rejects a different or unresolved revision and accepts
    that revision. A person's own turn is not affected."""

    from oss.src.core.sharing.admission import RunAdmission
    from oss.src.core.sharing.types import AdmissionDenied
    from oss.tests.pytest.utils.principals import make_envelope

    ran = _target(author=None, is_static=True)
    request = SimpleNamespace(
        references={
            "workflow": {"slug": "__ag__builder"},
            "workflow_revision": {"id": str(ran.revision_id)},
        }
    )
    members_change = _target(author=MEMBER.id)

    async def admit(target, origin):
        workflows = MagicMock()
        workflows.resolve_request_target = AsyncMock(return_value=target)
        admission = RunAdmission(
            access_service=AllowingAccessService(), workflows_service=workflows
        )
        return await admission.admit_request(
            envelope=make_envelope(principal_id=OWNER.id, origin=origin),
            session_id="session-1",
            project_id=uuid4(),
            request=request,
            boundary=boundary,
        )

    with pytest.raises(AdmissionDenied):
        await admit(members_change, origin)
    with pytest.raises(AdmissionDenied):
        await admit(None, origin)
    assert await admit(ran, origin) == ran.artifact_id
    assert await admit(members_change, "web") == members_change.artifact_id
    # References that name no revision cannot be checked, so the turn is refused.
    request.references = {"workflow": {"slug": "__ag__builder"}}
    with pytest.raises(AdmissionDenied):
        await admit(ran, origin)
    request.references = None
    with pytest.raises(AdmissionDenied):
        await admit(None, origin)
