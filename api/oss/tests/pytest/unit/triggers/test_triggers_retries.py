"""When a failed automation run is tried again, and when it is not.

The real worker and dispatcher run each try. The queue is a list, and the delivery rows
follow the claim rule of `build_trigger_delivery_claim`, which
`integration/triggers/test_triggers_retries_loop.py` pins against Postgres and Redis.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.exc import OperationalError

from oss.src.core.triggers.dtos import (
    TRIGGER_RETRY_DELAYS,
    TriggerSchedule,
    TriggerScheduleData,
    TriggerScheduleFlags,
    TriggerSubscription,
    TriggerSubscriptionData,
    TriggerSubscriptionFlags,
)
from oss.src.core.shared.dtos import Reference
from oss.src.core.workflows.types import (
    WorkflowDetachedStartFailed,
    WorkflowDetachedStartNeverSent,
    WorkflowDetachedStartRejected,
    WorkflowSandboxRefused,
)
from oss.src.tasks.asyncio.triggers.dispatcher import TriggersDispatcher
from oss.src.tasks.taskiq.shared.retries import RETRY_COUNT_LABEL, TaskRetries
from oss.src.tasks.taskiq.triggers import worker as trigger_worker
from oss.src.tasks.taskiq.triggers.worker import TriggersWorker
from oss.tests.pytest.utils.principals import any_principal
from oss.tests.pytest.utils.sharing import NoopRunAdmission


EVENT_ID = "event-1"
NOT_SENT = WorkflowDetachedStartNeverSent("connection refused")
DATABASE_DOWN = OperationalError("SELECT 1", {}, OSError("connection refused"))


class _Broker:
    def task(self, **_kwargs):
        return lambda function: function

    def add_event_handler(self, *_args):
        pass


class _Automation:
    """One schedule or subscription, its delivery rows and its queue."""

    def __init__(self, monkeypatch, *, start, kind="schedule", run_at=None):
        self.project_id = uuid4()
        self.kind = kind
        self.deliveries = {}
        self.queue = []
        self.waits = []
        self.sessions = []
        references = {"workflow": Reference(slug="wf-1")}
        if kind == "schedule":
            self.entity = TriggerSchedule(
                id=uuid4(),
                created_by_id=uuid4(),
                principal=any_principal(),
                data=TriggerScheduleData(
                    event_key="cron.tick",
                    schedule=None if run_at else "* * * * *",
                    run_at=run_at,
                    references=references,
                ),
                flags=TriggerScheduleFlags(is_active=True),
            )
        else:
            self.entity = TriggerSubscription(
                id=uuid4(),
                created_by_id=uuid4(),
                principal=any_principal(),
                connection_id=uuid4(),
                data=TriggerSubscriptionData(
                    event_key="github.issue.opened", references=references
                ),
                flags=TriggerSubscriptionFlags(is_active=True, is_valid=True),
            )

        self.entity_id = self.entity.id
        # Set for an event that came to an organization's own address.
        self.address = {}

        dao = MagicMock()
        dao.fetch_schedule_to_fire = AsyncMock(side_effect=self._fetch_schedule)
        dao.get_project_and_subscription_by_trigger_id = AsyncMock(
            side_effect=self._fetch_subscription
        )
        dao.fetch_connection_data = AsyncMock(return_value={})
        dao.dedup_seen = AsyncMock(side_effect=self._seen)
        dao.dedup_seen_schedule = AsyncMock(side_effect=self._seen)
        dao.claim_trigger_delivery = AsyncMock(side_effect=self._claim)
        dao.update_delivery = AsyncMock(side_effect=self._update)
        dao.close_waiting_delivery = AsyncMock(side_effect=self._close)
        dao.abandon_claimed_session = AsyncMock()
        self.dao = dao
        self.start = AsyncMock(side_effect=start)

        async def add(_retries, **entry):
            self.queue.append(entry)
            self.waits.append(entry["delay"])

        monkeypatch.setattr(TaskRetries, "add", add)
        self.worker = TriggersWorker(
            broker=_Broker(),
            triggers_dao=dao,
            dispatcher=TriggersDispatcher(
                run_admission=NoopRunAdmission(),
                triggers_dao=dao,
                session_claims_dao=dao,
                workflows_service=MagicMock(),
                dispatch_fn=self.start,
            ),
        )

    async def _fetch_schedule(self, **_kwargs):
        return self.entity

    async def _fetch_subscription(self, **_kwargs):
        return self.entity and (self.project_id, self.entity)

    def _is_taken(self):
        row = self.deliveries.get(EVENT_ID)
        return row is not None and row["status"].code != "500"

    async def _seen(self, **_kwargs):
        return self._is_taken()

    async def _claim(self, *, session_id, **_kwargs):
        if self._is_taken():
            return False
        self.deliveries[EVENT_ID] = {
            "status": SimpleNamespace(code="102", message="claimed"),
            "error": None,
        }
        self.sessions.append(session_id)
        return True

    async def _update(self, *, status, data=None, **_kwargs):
        self.deliveries[EVENT_ID] = {"status": status, "error": data and data.error}

    async def _close(self, *, error, **_kwargs):
        row = self.deliveries.get(EVENT_ID)
        if row and row["status"].message == "retrying":
            row["status"] = SimpleNamespace(code="500", message="failed")
            row["error"] = error

    async def deliver(self, entry=None):
        """What the queue does with one message of this event."""
        labels = {}
        if entry is not None:
            labels = {**entry["labels"], RETRY_COUNT_LABEL: entry["retry_count"]}
        context = SimpleNamespace(message=SimpleNamespace(labels=labels))
        if self.kind == "schedule":
            await self.worker.dispatch_schedule(
                project_id=str(self.project_id),
                schedule_id=str(self.entity_id),
                event_id=EVENT_ID,
                event={},
                context=context,
            )
        else:
            first = {"trigger_id": "ti_1", "event_id": EVENT_ID, "event": {}}
            await self.worker.dispatch_trigger(
                **(entry["kwargs"] if entry else {**first, **self.address}),
                context=context,
            )

    async def run(self):
        """The event and each of its next tries."""
        await self.deliver()
        while self.queue:
            await self.deliver(self.queue.pop(0))

    @property
    def outcome(self):
        status = self.deliveries[EVENT_ID]["status"]
        return status.code, status.message


both_kinds = pytest.mark.parametrize("kind", ["schedule", "subscription"])


@both_kinds
async def test_a_start_that_never_left_is_tried_again(monkeypatch, kind):
    automation = _Automation(monkeypatch, start=[NOT_SENT, "run-1"], kind=kind)

    await automation.deliver()
    assert automation.outcome == ("500", "retrying")

    await automation.deliver(automation.queue.pop())
    assert automation.outcome == ("202", "dispatched")
    assert automation.start.await_count == 2
    assert automation.waits == [10]


@both_kinds
async def test_the_last_try_fails_the_run(monkeypatch, kind):
    automation = _Automation(monkeypatch, start=[NOT_SENT] * 10, kind=kind)

    await automation.run()

    assert automation.start.await_count == 4
    assert automation.waits == [10, 60, 300] == list(TRIGGER_RETRY_DELAYS)
    assert automation.outcome == ("500", "failed")
    assert automation.deliveries[EVENT_ID]["error"] == "connection refused"


@both_kinds
@pytest.mark.parametrize(
    "lost_answer",
    [
        WorkflowDetachedStartFailed("the answer was lost"),
        httpx.ReadTimeout("timed out"),
    ],
)
async def test_a_lost_answer_never_starts_the_agent_again(
    monkeypatch, kind, lost_answer
):
    automation = _Automation(monkeypatch, start=[lost_answer, "run-2"], kind=kind)

    await automation.run()
    # The same event again: a redelivered message, or the tick of a one-time schedule.
    await automation.run()

    assert automation.start.await_count == 1
    assert automation.outcome == ("504", "failed")
    # The agent may be at work in it.
    automation.dao.abandon_claimed_session.assert_not_awaited()


@pytest.mark.parametrize(
    "refusal",
    [
        WorkflowDetachedStartRejected("HTTP 422", failure_code="agent_run_failed"),
        WorkflowSandboxRefused(),
    ],
)
async def test_a_refused_start_is_not_tried_again(monkeypatch, refusal):
    automation = _Automation(monkeypatch, start=[refusal, "run-2"])

    await automation.run()

    assert automation.start.await_count == 1
    assert automation.outcome == ("500", "failed")


@both_kinds
@pytest.mark.parametrize("step", ["lookup", "claim"])
async def test_a_database_failure_before_the_claim_is_tried_again(
    monkeypatch, kind, step
):
    automation = _Automation(monkeypatch, start=["run-1"], kind=kind)
    lookup = (
        automation.dao.fetch_schedule_to_fire
        if kind == "schedule"
        else automation.dao.get_project_and_subscription_by_trigger_id
    )
    broken = lookup if step == "lookup" else automation.dao.claim_trigger_delivery
    works, broken.side_effect = broken.side_effect, DATABASE_DOWN

    await automation.deliver()
    assert automation.deliveries == {}
    broken.side_effect = works
    await automation.deliver(automation.queue.pop())

    assert automation.start.await_count == 1
    assert automation.outcome == ("202", "dispatched")


async def test_a_database_failure_after_the_start_never_starts_the_agent_again(
    monkeypatch,
):
    automation = _Automation(monkeypatch, start=["run-1", "run-2"])
    automation.dao.update_delivery.side_effect = DATABASE_DOWN

    await automation.run()

    assert automation.start.await_count == 1
    assert automation.outcome == ("102", "claimed")


@both_kinds
async def test_a_paused_automation_stops_the_tries(monkeypatch, kind):
    automation = _Automation(monkeypatch, start=[NOT_SENT, "run-2"], kind=kind)

    await automation.deliver()
    automation.entity.flags.is_active = False
    await automation.deliver(automation.queue.pop())

    assert automation.start.await_count == 1
    assert automation.queue == []
    assert automation.outcome == ("500", "failed")


@both_kinds
async def test_a_deleted_automation_stops_the_tries(monkeypatch, kind):
    automation = _Automation(monkeypatch, start=[NOT_SENT, "run-2"], kind=kind)

    await automation.deliver()
    schedule_or_subscription, automation.entity = automation.entity, None
    await automation.deliver(automation.queue.pop())

    assert automation.start.await_count == 1
    assert automation.outcome == ("500", "failed")
    owner = automation.dao.close_waiting_delivery.await_args.kwargs
    assert owner["project_id"] == automation.project_id
    assert owner[f"{kind}_id"] == schedule_or_subscription.id


@pytest.mark.parametrize("address", [{}, {"organization_id": "org-1"}])
async def test_a_new_try_keeps_the_address_of_its_event(monkeypatch, address):
    automation = _Automation(
        monkeypatch, start=[NOT_SENT, "run-1"], kind="subscription"
    )
    automation.address = address
    checked = []

    async def matches(*, organization_id, **_kwargs):
        checked.append(organization_id)
        return organization_id == address.get("organization_id")

    monkeypatch.setattr(trigger_worker, "event_source_matches", matches)

    await automation.run()

    assert automation.outcome == ("202", "dispatched")
    assert checked == [address.get("organization_id")] * 2


async def test_an_event_from_another_address_leaves_the_waiting_run(monkeypatch):
    automation = _Automation(
        monkeypatch, start=[NOT_SENT, "run-1"], kind="subscription"
    )
    await automation.deliver()
    automation.queue.clear()
    automation.address = {"organization_id": "another"}
    automation.dao.fetch_connection_data.side_effect = [DATABASE_DOWN, {}]

    await automation.run()

    assert automation.outcome == ("500", "retrying")
    assert automation.start.await_count == 1


async def test_the_minute_tick_alone_repeats_a_one_time_schedule(monkeypatch):
    automation = _Automation(
        monkeypatch, start=[NOT_SENT, "run-1"], run_at="2026-07-13T10:30:00Z"
    )

    await automation.deliver()
    assert automation.queue == []
    assert automation.outcome == ("500", "failed")

    await automation.deliver()
    assert automation.outcome == ("202", "dispatched")
