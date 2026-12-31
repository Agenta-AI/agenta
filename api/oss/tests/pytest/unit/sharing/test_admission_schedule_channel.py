"""`RunAdmission` for a `schedule` run of a channel binding (issue 8926): in the
binding's own channel session, the agent check reads the run as the binding's channel
turn, so a private agent's wake-up into its own channel session is admitted. A
`schedule` run anywhere else, by any other principal, and the `installation` path keep
their answers. The rules are the real `SharingService` rules."""

from uuid import uuid4

import pytest

from oss.src.core.access.context import get_request_memo
from oss.src.core.access.prefetch import request_memo_scope
from oss.src.core.access.dtos import (
    Decision,
    DecisionReason,
    PrincipalKind,
    PrincipalRecord,
    RunContext,
    RunOrigin,
)
from oss.src.core.sharing.admission import (
    TRIGGER_DISPATCH_BOUNDARY,
    RunAdmission,
    agent_check_context,
)
from oss.src.core.sharing.dtos import AccessPolicy, Visibility
from oss.src.core.sharing.types import AdmissionDenied
from oss.tests.pytest.utils.principals import make_envelope
from oss.tests.pytest.utils.sharing import SharingWorld


pytestmark = pytest.mark.asyncio


class _RuleAccess:
    """`decide` that runs the real resource rules of `world`, with the binding's
    principal record in the request memo as `AccessService.decide` leaves it."""

    def __init__(self, world, *, creators) -> None:
        self.world = world
        self.creators = creators

    async def decide(
        self, *, authority, principal, action, resource=None, context=None, **_
    ):
        memo = get_request_memo()
        if memo is not None and principal.id in self.creators:
            memo[("principal", principal)] = PrincipalRecord(
                principal=principal,
                acting_user_id=self.creators[principal.id],
                is_active=True,
            )
        reason = await self.world.service.evaluate(
            principal=principal,
            action=action,
            project_id=self.world.project_id,
            resource=resource,
            context=context,
        )
        if reason is None:
            return Decision(allowed=True, reason=DecisionReason.ROLE)
        return Decision(allowed=False, reason=reason)


class _World:
    def __init__(self, monkeypatch) -> None:
        import oss.src.core.sharing.service as service_module  # noqa: PLC0415

        self.world = SharingWorld()
        monkeypatch.setattr(service_module, "_sharing_service", self.world.service)
        self.alice = self.world.add_member(uuid4())
        self.binding = uuid4()
        self.other_binding = uuid4()
        private = AccessPolicy(visibility=Visibility.PRIVATE, owner_user_id=self.alice)
        self.agent = self.world.dao.add_agent(
            project_id=self.world.project_id, policy=private
        )
        # The channel session of Alice's private agent, and of another of her bindings.
        self.own = self.world.add_session(
            policy=private, channel_binding_id=self.binding
        )
        self.others = self.world.add_session(
            policy=private, channel_binding_id=self.other_binding
        )
        # The session that a schedule of the binding started, and of the other binding.
        self.scheduled = self.world.add_session(
            policy=private, schedule_binding_id=self.binding
        )
        self.others_scheduled = self.world.add_session(
            policy=private, schedule_binding_id=self.other_binding
        )
        # A project-visible session that no channel names.
        self.plain = self.world.add_session(
            policy=AccessPolicy(visibility=Visibility.PROJECT)
        )
        self.admission = RunAdmission(
            access_service=_RuleAccess(
                self.world,
                creators={self.binding: self.alice, self.other_binding: self.alice},
            ),
            workflows_service=None,
        )

    def envelope(self, *, origin, kind="installation", principal_id=None):
        return make_envelope(
            kind=kind,
            principal_id=principal_id or self.binding,
            origin=origin,
            origin_id=str(uuid4()),
            project_id=self.world.project_id,
        )

    async def admit(self, envelope, state):
        await self.admission.admit(
            envelope=envelope,
            session_id=state.session_id,
            agent_artifact_id=self.agent,
            boundary=TRIGGER_DISPATCH_BOUNDARY,
        )


@pytest.fixture
def world(monkeypatch):
    return _World(monkeypatch)


async def test_a_wakeup_of_a_private_agent_in_its_own_channel_session_is_admitted(
    world,
):
    await world.admit(world.envelope(origin="schedule"), world.own)


async def test_a_schedule_run_in_another_bindings_session_is_refused(world):
    for state in (world.others, world.others_scheduled):
        with pytest.raises(AdmissionDenied):
            await world.admit(world.envelope(origin="schedule"), state)


async def test_a_run_in_the_session_of_the_bindings_own_schedule_is_admitted(world):
    await world.admit(world.envelope(origin="schedule"), world.scheduled)


@pytest.mark.parametrize(
    "origin", ["installation", "subscription", "child", "calling_session"]
)
async def test_another_origin_in_the_session_of_the_own_schedule_is_refused(
    world, origin
):
    """A message in the channel cannot open the chats that the schedule started."""
    with pytest.raises(AdmissionDenied) as refusal:
        await world.admit(world.envelope(origin=origin), world.scheduled)
    assert not refusal.value.readable


async def test_an_owner_who_left_closes_the_session_of_the_own_schedule(world):
    world.world.remove_member(world.alice)
    with pytest.raises(AdmissionDenied):
        await world.admit(world.envelope(origin="schedule"), world.scheduled)


async def test_a_schedule_run_in_a_session_that_is_not_a_channel_session_is_refused(
    world,
):
    with pytest.raises(AdmissionDenied) as refusal:
        await world.admit(world.envelope(origin="schedule"), world.plain)
    # The session passes; the private agent is refused.
    assert refusal.value.decision.reason == DecisionReason.RESOURCE_DENIED


@pytest.mark.parametrize("kind", ["api_key", "human"])
async def test_a_schedule_run_by_another_principal_is_refused(world, kind):
    envelope = world.envelope(origin="schedule", kind=kind, principal_id=uuid4())
    with pytest.raises(AdmissionDenied):
        await world.admit(envelope, world.own)


async def test_the_installation_path_is_unchanged(world):
    # The binding's own channel turn runs the private agent, in its channel session
    # and in a session no channel names, as before.
    await world.admit(world.envelope(origin="installation"), world.own)
    await world.admit(world.envelope(origin="installation"), world.plain)
    # Another origin of the binding is refused, as before.
    with pytest.raises(AdmissionDenied):
        await world.admit(world.envelope(origin="subscription"), world.own)


@pytest.mark.parametrize(
    "origin",
    [
        RunOrigin.WEB,
        RunOrigin.API,
        RunOrigin.SUBSCRIPTION,
        RunOrigin.CHILD,
        RunOrigin.CALLING_SESSION,
        RunOrigin.INSTALLATION,
    ],
)
async def test_the_agent_check_keeps_every_other_origin(world, origin):
    envelope = world.envelope(origin=origin.value)
    assert (
        await agent_check_context(envelope=envelope, session_id=world.own.session_id)
        == envelope.context
    )


async def test_the_agent_check_reads_a_schedule_run_in_its_channel_as_the_turn(world):
    envelope = world.envelope(origin="schedule")
    for state in (world.own, world.scheduled):
        assert await agent_check_context(
            envelope=envelope, session_id=state.session_id
        ) == RunContext(origin=RunOrigin.INSTALLATION, origin_id=str(world.binding))
    # No session, or a session of another binding: the run's own context.
    for session_id in (None, world.others.session_id, world.plain.session_id):
        assert (
            await agent_check_context(envelope=envelope, session_id=session_id)
            == envelope.context
        )
    assert envelope.authority.principal.kind == PrincipalKind.INSTALLATION


async def test_the_run_credential_names_the_agent_of_a_wakeup_in_its_channel(
    world, monkeypatch
):
    """The `run_agent_id` claim of the woken turn's credential reads the same context
    as its admission, so the turn's agent tools see their agent."""
    import oss.src.core.workflows.service as workflows_module  # noqa: PLC0415

    monkeypatch.setattr(
        workflows_module, "get_access_service", lambda: world.admission._access_service
    )
    service = object.__new__(workflows_module.WorkflowsService)
    envelope = world.envelope(origin="schedule")

    async def claim(session_id):
        with request_memo_scope():
            return await service.resolve_run_agent_id(
                project_id=world.world.project_id,
                envelope=envelope,
                references=None,
                admitted_agent_id=world.agent,
                session_id=session_id,
            )

    assert await claim(world.own.session_id) == world.agent
    assert await claim(world.scheduled.session_id) == world.agent
    assert await claim(world.others_scheduled.session_id) is None
    assert await claim(world.plain.session_id) is None
