"""The dispatcher and a schedule that a private agent created from a channel (AGE-4817).

The schedule's principal is the channel binding. The real `RunAdmission` and the real
`SharingService` rules decide. The Postgres path is in
`integration/sharing/test_channel_schedule_private_agent.py`."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from oss.src.core.access.context import get_request_memo
from oss.src.core.access.dtos import (
    Decision,
    DecisionReason,
    PrincipalKind,
    PrincipalRecord,
    PrincipalRef,
)
from oss.src.core.sharing.admission import RunAdmission
from oss.src.core.sharing.dtos import (
    OWNERLESS_PROJECT_POLICY,
    AccessPolicy,
    Visibility,
)
from oss.src.core.triggers.dtos import (
    TriggerSchedule,
    TriggerScheduleData,
    TriggerScheduleFlags,
    TriggerSubscription,
    TriggerSubscriptionData,
    TriggerSubscriptionFlags,
)
from oss.src.core.workflows.dtos import ResolvedTarget
from oss.src.core.workflows.types import AgentReferenceUnresolved
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.tests.pytest.utils.sharing import SharingWorld

pytestmark = pytest.mark.asyncio

_DATA = {"event_key": "cron.tick", "references": {"workflow": {"slug": "agent"}}}


class _World:
    """Alice's private agent, and a channel binding that she created for it."""

    def __init__(self, monkeypatch) -> None:
        import oss.src.core.sharing.service as service_module  # noqa: PLC0415

        self.world = SharingWorld()
        monkeypatch.setattr(service_module, "_sharing_service", self.world.service)
        self.project_id = self.world.project_id
        self.alice = self.world.add_member(uuid4())
        self.bob = self.world.add_member(uuid4())
        self.private = AccessPolicy(
            visibility=Visibility.PRIVATE, owner_user_id=self.alice
        )
        self.agent = self.world.dao.add_agent(
            project_id=self.project_id, policy=self.private
        )
        self.binding = PrincipalRef(kind=PrincipalKind.INSTALLATION, id=uuid4())
        self.creator = self.alice
        # The agent that the schedule runs, who committed it, and the agent that the
        # binding serves.
        self.target, self.author, self.served = self.agent, self.alice, self.agent
        self.channels = MagicMock()
        self.channels.fetch_agent = AsyncMock(
            return_value=SimpleNamespace(
                data=SimpleNamespace(
                    references={
                        "workflow": SimpleNamespace(id=uuid4(), slug=None, version=None)
                    }
                )
            )
        )
        self.dao = MagicMock()
        for name in ("dedup_seen", "dedup_seen_schedule"):
            setattr(self.dao, name, AsyncMock(return_value=False))
        self.dao.update_delivery = AsyncMock()
        self.dao.refuse_delivery = AsyncMock()
        self.claims = MagicMock()
        self.claims.claim_trigger_delivery = AsyncMock(return_value=True)
        self.dispatch = AsyncMock(return_value="run-1")

    # The access service: the project role allows, then the resource rule decides.
    async def decide(self, *, principal, action, resource=None, context=None, **_):
        memo = get_request_memo()
        if memo is not None:
            memo[("principal", principal)] = PrincipalRecord(
                principal=principal, acting_user_id=self.creator, is_active=True
            )
        reason = await self.world.service.evaluate(
            principal=principal,
            action=action,
            project_id=self.project_id,
            resource=resource,
            context=context,
        )
        return Decision(allowed=reason is None, reason=reason or DecisionReason.ROLE)

    async def acting_user_id(self, **_):
        return self.creator

    async def project_organization_id(self, **_):
        return self.world.organization_id

    async def _served(self, **_):
        if isinstance(self.served, Exception):
            raise self.served
        return self.served

    def dispatcher(self):
        workflows = MagicMock()
        workflows.resolve_request_target = AsyncMock(
            return_value=ResolvedTarget(
                artifact_id=self.target, revision_id=uuid4(), author=self.author
            )
        )
        workflows.resolve_agent_artifact_id = self._served
        return TriggersDispatcher(
            triggers_dao=self.dao,
            session_claims_dao=self.claims,
            workflows_service=workflows,
            run_admission=RunAdmission(
                access_service=self, workflows_service=workflows
            ),
            dispatch_fn=self.dispatch,
            access_service=self,
            sharing_service=self.world.service,
            channels_dao=self.channels,
        )

    async def fire(self, *, principal=None):
        await self.dispatcher().dispatch_schedule(
            project_id=self.project_id,
            schedule=TriggerSchedule(
                id=uuid4(),
                created_by_id=self.alice,
                principal=principal or self.binding,
                flags=TriggerScheduleFlags(is_active=True),
                data=TriggerScheduleData(schedule="0 * * * *", **_DATA),
            ),
            event_id=f"tick-{uuid4().hex}",
            event={},
        )

    def claim(self):
        self.dao.refuse_delivery.assert_not_awaited()
        self.dispatch.assert_awaited_once()
        kwargs = self.claims.claim_trigger_delivery.await_args.kwargs
        return kwargs["access"], kwargs["attribution"].channel_binding_id

    def assert_refused(self, reason="access_denied"):
        assert self.dao.refuse_delivery.await_args.kwargs["reason"] == reason
        self.claims.claim_trigger_delivery.assert_not_awaited()
        self.dispatch.assert_not_awaited()


@pytest.fixture
def world(monkeypatch):
    return _World(monkeypatch)


async def test_the_own_schedule_starts_a_session_private_to_the_owner(world):
    await world.fire()
    assert world.claim() == (world.private, world.binding.id)


@pytest.mark.parametrize(
    "case",
    ["other_creator", "owner_left", "other_agent", "unresolved", "no_binding"],
)
async def test_each_condition_is_needed(world, case):
    if case == "other_creator":
        world.creator = world.author = world.bob
    elif case == "owner_left":
        world.world.remove_member(world.alice)
    elif case == "other_agent":
        # Another private agent of Alice, which the binding does not serve.
        world.target = world.world.dao.add_agent(
            project_id=world.project_id, policy=world.private
        )
    elif case == "unresolved":
        world.served = AgentReferenceUnresolved()
    else:
        world.channels.fetch_agent.return_value = None
    await world.fire()
    world.assert_refused()


async def test_an_api_key_of_the_owner_is_refused(world):
    await world.fire(principal=PrincipalRef(kind=PrincipalKind.API_KEY, id=uuid4()))
    world.assert_refused()
    world.channels.fetch_agent.assert_not_awaited()


async def test_a_change_by_another_person_still_waits_for_the_owner(world):
    world.author = world.bob
    await world.fire()
    world.assert_refused("unconfirmed_change")


async def test_a_schedule_of_a_shared_agent_is_unchanged(world):
    world.target = world.world.dao.add_agent(project_id=world.project_id)
    world.creator = world.author = world.bob
    await world.fire()
    assert world.claim() == (OWNERLESS_PROJECT_POLICY, None)
    world.channels.fetch_agent.assert_not_awaited()


async def test_an_event_subscription_of_the_binding_is_refused_as_before(world):
    await world.dispatcher().dispatch_subscription(
        project_id=world.project_id,
        subscription=TriggerSubscription(
            id=uuid4(),
            created_by_id=world.alice,
            principal=world.binding,
            connection_id=uuid4(),
            trigger_id="t",
            flags=TriggerSubscriptionFlags(is_active=True, is_valid=True),
            data=TriggerSubscriptionData(**_DATA),
        ),
        event_id="event-1",
        event={},
    )
    world.assert_refused()
