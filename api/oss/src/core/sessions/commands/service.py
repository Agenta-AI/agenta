"""Durable session commands — admission, delivery and settlement.

Version one has one command kind, `cancel`, which the product calls Stop.

WHAT STOP MEANS HERE. Stop ends the WORK, not the session. The sandbox stays warm, the native
harness session stays resumable, and the next message continues the same conversation. That is
why this service never force-deletes the Redis `alive` key: it leaves it to its own time to
live, exactly as the end of an ordinary turn does. Force-deleting `alive` is what makes today's
cancel read as a session teardown.

THE ORDER OF ADMISSION.

  1. Stamp the arrival time FIRST, before reading anything.
  2. Resolve the target execution once, from Redis `running`, falling back to `alive`.
  3. Apply the three late-Stop guards (below).
  4. Insert the command and stamp `session_streams.stopping_turn_id` in ONE transaction.
  5. Only then call the runner. Delivery failure never fails the request, because the command
     is already durable.

Redis is not written at admission. The stopping execution keeps `alive` and `running` while it
stops, which is what prevents a second message from starting underneath it.

THE LATE-STOP GUARDS. A Stop that arrives after its turn ended must not kill the next turn.

  * The caller's `expected_execution_id`, when sent, must name the running execution. It does
    not, the request is refused with a conflict and nothing is written.
  * When no expectation was sent and the running execution started AFTER this request arrived,
    the command is inserted already settled and targets nothing.
  * The target is resolved once and pinned. A turn that starts later has a different id, so a
    pinned command can never reach it. The runner repeats the comparison against its own memory,
    which is exact.
"""

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Literal, Optional, Tuple, Union
from uuid import UUID, uuid4

from oss.src.core.access.service import AccessService, get_access_service
from oss.src.core.access.dtos import RunApproval, RunEnvelope
from oss.src.core.access.permissions.types import Permission
from oss.src.core.access.principals import (
    access_denied_error,
    missing_envelope_error,
    resumed_envelope,
)
from oss.src.core.access.types import AccessDenied, MissingEnvelope
from oss.src.core.tools.dtos import AgentError
from oss.src.core.sessions.commands.dtos import (
    SessionCommand,
    SessionCommandCreate,
    SessionCommandKind,
    SessionCommandOutcome,
    SessionCommandSettle,
    SessionCommandState,
)
from oss.src.core.sessions.commands.interfaces import (
    CommandCreateResult,
    ControlDeliveryPort,
    DeliveryReceipt,
    SessionCommandsDAOInterface,
)
from oss.src.core.sessions.commands.types import (
    ExecutionExpectationFailed,
    SessionCommandIdempotencyConflict,
    IdempotencyKeyReused,
    InteractionResponseConflict,
    SessionCommandNotClaimable,
    SessionCommandNotFound,
)
from oss.src.core.sessions.executions.dtos import (
    SessionExecutionSettlement,
    SessionExecutionState,
)
from oss.src.core.sessions.records.dtos import SETTLED_BY_WATCHDOG, RunnerEnding
from oss.src.core.sessions.executions.interfaces import SessionExecutionsDAOInterface
from oss.src.core.sessions.executions.senders import (
    server_input_waits,
    turn_first_execution,
)
from oss.src.core.sessions.interactions.dtos import (
    SessionInteraction,
    SessionInteractionStatus,
    SessionInteractionTransition,
)
from oss.src.core.sessions.interactions.service import SessionInteractionsService
from oss.src.core.sessions.inputs.interfaces import SessionInputsDAOInterface
from oss.src.core.sessions.inputs.dtos import PendingInputAdmission, PendingInputState
from oss.src.core.sessions.inputs.types import (
    SessionInputBusy,
    SessionInputNotFound,
    SessionInputRemoved,
)
from oss.src.core.sessions.streams.interfaces import SessionStreamsDAOInterface
from oss.src.core.sessions.streams.service import SessionStreamsService
from oss.src.core.sessions.streams.types import SessionIdInvalid
from oss.src.dbs.redis.shared.engine import LockEngine
from oss.src.dbs.redis.sessions.contract import (
    HEARTBEAT_INTERVAL_SECONDS,
    TurnBinding,
    validate_session_id,
)
from oss.src.dbs.redis.sessions.locks import (
    get_alive_owner,
    get_running_owner,
    get_routable_turn_binding,
    get_turn_binding,
    forget_turn_admissions,
    reconcile_stopped_turn,
)
from oss.src.core.sessions.turns.interfaces import SessionTurnsDAOInterface
from oss.src.utils.env import env
from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)

# How long a chat's stop waits for the start time of a turn that just began.
_START_TIME_READS = 5
_START_TIME_WAIT_SECONDS = 0.2


class _ContinuationReopenLost(Exception):
    """The durable command changed while a fresh recovery attempt was being created."""


class CancelAdmission:
    """What admission decided, in the shape the route answers with."""

    def __init__(
        self,
        *,
        command: SessionCommand,
        execution_id: Optional[str],
        accepted: bool,
        was_parked: Optional[bool] = None,
    ) -> None:
        self.command = command
        # What the caller should render: the execution being stopped, or nothing.
        self.execution_id = execution_id
        # True when an execution was running or parked and the command is on its way. The route
        # answers 202 for it and 200 otherwise.
        self.accepted = accepted
        # True when `cancel_current_turn` stopped a parked execution, so no run is left
        # to report its end. None in every other case.
        self.was_parked = was_parked


class InteractionContinuationAdmission:
    def __init__(
        self,
        *,
        interaction: SessionInteraction,
        command: Optional[SessionCommand],
        execution_id: str,
        execution_state: SessionExecutionState = SessionExecutionState.pending_delivery,
        interactions: Optional[List[SessionInteraction]] = None,
        waiting_for_interactions: bool = False,
        replayed: bool = False,
        refused: bool = False,
    ) -> None:
        self.interaction = interaction
        self.interactions = interactions or [interaction]
        self.command = command
        self.execution_id = execution_id
        self.execution_state = execution_state
        self.waiting_for_interactions = waiting_for_interactions
        # True when an earlier call with the same key already admitted `command`. An
        # answer another caller already gave has no `command` instead.
        self.replayed = replayed
        # True when the run may not continue any more (`_settle_refused_continuation`).
        self.refused = refused


class InputContinuationAdmission:
    def __init__(
        self,
        *,
        command: SessionCommand,
        execution_id: str,
        execution_state: SessionExecutionState = SessionExecutionState.pending_delivery,
    ) -> None:
        self.command = command
        self.execution_id = execution_id
        self.execution_state = execution_state


class LostExecutionSettlement:
    def __init__(
        self,
        *,
        settled: bool,
        admission: Optional[InputContinuationAdmission] = None,
    ) -> None:
        self.settled = settled
        # The queued input promoted in the same commit. The caller delivers it once the lost
        # turn has released its Redis ownership.
        self.admission = admission


class CommandOutcomeReport:
    def __init__(self, *, command: SessionCommand, admitted: bool) -> None:
        self.command = command
        self.admitted = admitted


class _SettlementRejected(Exception):
    pass


def steer_cancel_key(input_id: Union[UUID, str]) -> str:
    """The idempotency key of the cancel a Steer requests for its own input."""
    return f"steer:{input_id}"


# Who cancelled a turn, as the record attribute `cancelledBy` names it. A person's Stop
# writes no value; `steer` is a person's message that replaced the turn.
CancelledBy = Literal["steer", "calling_session"]
CANCELLED_BY_CALLING_SESSION: CancelledBy = "calling_session"


def _cancel_command_data(
    *, steer_input_id: Optional[UUID], cancelled_by: Optional[CancelledBy]
) -> Optional[Dict[str, Any]]:
    data: Dict[str, Any] = {}
    if steer_input_id is not None:
        data["steer_input_id"] = str(steer_input_id)
    if cancelled_by is not None:
        data["cancelled_by"] = cancelled_by
    return data or None


class SessionCommandsService:
    def __init__(
        self,
        *,
        commands_dao: SessionCommandsDAOInterface,
        streams_service: SessionStreamsService,
        interactions_service: SessionInteractionsService,
        lock_engine: LockEngine,
        delivery: ControlDeliveryPort,
        executions_dao: Optional[SessionExecutionsDAOInterface] = None,
        inputs_dao: Optional[SessionInputsDAOInterface] = None,
        streams_dao: Optional[SessionStreamsDAOInterface] = None,
        turns_dao: Optional[SessionTurnsDAOInterface] = None,
    ) -> None:
        self._dao = commands_dao
        self._streams = streams_service
        self._interactions = interactions_service
        self._lock = lock_engine
        self._delivery = delivery
        self._executions = executions_dao
        self._inputs = inputs_dao
        # Both set: a turn end applies the server input hold rule before it promotes.
        self._streams_dao = streams_dao
        self._turns = turns_dao

    # -- admission ---------------------------------------------------------- #

    async def send_pending_input_now(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        session_id: str,
        input_id: UUID,
    ) -> PendingInputAdmission:
        if not validate_session_id(session_id):
            raise SessionIdInvalid(session_id)
        if self._inputs is None or self._executions is None:
            raise SessionInputBusy()
        received_at = datetime.now(timezone.utc)
        target_id, _ = await self._resolve_target(
            project_id=project_id, session_id=session_id, expected_turn_id=None
        )
        if target_id is None:
            stream = await self._streams.fetch_header(
                project_id=project_id, session_id=session_id
            )
            target_id = stream.turn_id if stream else None
        if target_id is None:
            raise SessionInputBusy()

        continuation = None
        cancelled_interactions = 0
        async with self._dao.transaction() as transaction:
            execution = await self._executions.lock_for_control(
                project_id=project_id,
                session_id=session_id,
                execution_id=target_id,
                transaction=transaction,
            )
            if execution.terminal_outcome is not None:
                successor = await self._executions.lock_active_continuation(
                    project_id=project_id,
                    session_id=session_id,
                    transaction=transaction,
                )
                if successor is not None:
                    execution = successor
                    target_id = successor.execution_id
            item = await self._inputs.prioritize_pending(
                project_id=project_id,
                session_id=session_id,
                input_id=input_id,
                user_id=user_id,
                transaction=transaction,
            )
            if item is None:
                raise SessionInputNotFound(str(input_id))
            if item.state == PendingInputState.removed:
                raise SessionInputRemoved(str(input_id))
            if item.state == PendingInputState.promoted:
                return PendingInputAdmission(
                    action="pending",
                    input=item,
                    execution_id=item.promoted_execution_id,
                )

            if execution.terminal_outcome is not None:
                cancelled_interactions = (
                    await self._interactions.cancel_session_pending(
                        project_id=project_id,
                        session_id=session_id,
                        only_turn_id=target_id,
                        transaction=transaction,
                        publish=False,
                    )
                )
                continuation = await self._promote_next_input(
                    project_id=project_id,
                    session_id=session_id,
                    parent_execution_id=target_id,
                    input_id=input_id,
                    transaction=transaction,
                )
                assert continuation is not None, "Locked pending input was not promoted"
                command = continuation.command
                item = item.model_copy(
                    update={
                        "state": PendingInputState.promoted,
                        "promoted_execution_id": continuation.execution_id,
                    }
                )
            else:
                command = await self._dao.fetch_open_command(
                    project_id=project_id,
                    session_id=session_id,
                    kind=SessionCommandKind.cancel,
                    target_turn_id=target_id,
                    transaction=transaction,
                )
                if command is None:
                    await self._executions.set_state(
                        project_id=project_id,
                        session_id=session_id,
                        execution_id=target_id,
                        state=SessionExecutionState.stopping,
                        transaction=transaction,
                    )
                    command = await self._dao.create_command(
                        user_id=user_id,
                        command=SessionCommandCreate(
                            project_id=project_id,
                            session_id=session_id,
                            kind=SessionCommandKind.cancel,
                            target_turn_id=target_id,
                            expected_turn_id=target_id,
                            created_at=received_at,
                            idempotency_key=f"send-now:{input_id}",
                            data={"steer_input_id": str(input_id)},
                        ),
                        stopping_turn_id=target_id,
                        transaction=transaction,
                    )
                command = await self._dao.bind_steer_input(
                    project_id=project_id,
                    command_id=command.id,
                    input_id=input_id,
                    transaction=transaction,
                )
                if command is None:
                    raise SessionInputBusy(current_execution_id=target_id)
                cancelled_interactions = (
                    await self._interactions.cancel_session_pending(
                        project_id=project_id,
                        session_id=session_id,
                        only_turn_id=target_id,
                        transaction=transaction,
                        publish=False,
                    )
                )
        if cancelled_interactions:
            await self._interactions.publish_session_pending_cancelled(
                project_id=project_id,
                session_id=session_id,
            )
        if continuation is not None:
            await self._reconcile_stopped_redis(
                project_id=project_id,
                session_id=session_id,
                execution_id=target_id,
            )
            receipt = await self._deliver(command)
            if receipt is None or receipt.status != "accepted":
                await self._mark_continuation_recoverable(continuation, receipt)
        elif command.state == SessionCommandState.pending:
            await self._deliver(command)
        return PendingInputAdmission(
            action="pending",
            input=item,
            execution_id=continuation.execution_id if continuation else target_id,
        )

    async def request_cancel(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        session_id: str,
        expected_execution_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        steer_input_id: Optional[UUID] = None,
        cancelled_by: Optional[CancelledBy] = None,
        received_at: Optional[datetime] = None,
    ) -> CancelAdmission:
        """`cancelled_by` marks who asked for the cancel when it is not a person:
        `calling_session` for the session tool `cancel_session`. The record route
        writes it on the turn's `done` record as `cancelledBy`. `received_at` is for
        a caller that knows when the person's request arrived, before this call."""
        if not validate_session_id(session_id):
            raise SessionIdInvalid(session_id)

        # FIRST, before any read. The value compared below is the value stored as the row's
        # `created_at`, so the runner can repeat the same comparison against its own memory.
        arrived_before_this_call = received_at is not None
        received_at = received_at or datetime.now(timezone.utc)

        if idempotency_key is not None:
            existing = await self._dao.fetch_by_idempotency_key(
                project_id=project_id,
                session_id=session_id,
                idempotency_key=idempotency_key,
            )
            if existing is not None:
                if existing.expected_turn_id != expected_execution_id:
                    raise SessionCommandIdempotencyConflict(
                        idempotency_key=idempotency_key
                    )
                return self._admission_for_existing(existing)

        target_turn_id, turn_started_at = await self._resolve_target(
            project_id=project_id,
            session_id=session_id,
            expected_turn_id=expected_execution_id,
        )

        if (
            expected_execution_id is not None
            and target_turn_id != expected_execution_id
        ):
            # Compared against the TARGET, which is `running` with a fallback to `alive`, and
            # never against `running` alone. An execution parked on an approval has released
            # `running` and still holds `alive` under the same turn id, and it is exactly the
            # execution the user is looking at when they press Stop on the approval card. The
            # browser always sends the id it streamed, so comparing against `running` alone
            # refused every named Stop on a parked approval while the same Stop without an
            # expectation was accepted — the guard fired on the one case it exists to allow.
            #
            # Nothing is inserted and nothing is delivered. The caller was looking at a run
            # that has already ended, and its next read tells it so.
            raise ExecutionExpectationFailed(
                expected=expected_execution_id, current=target_turn_id
            )

        if target_turn_id is None:
            # No eligible execution is running. Record the intent so a retry with the same key
            # gets the same answer, and settle it in the same write.
            created = await self._insert(
                project_id=project_id,
                user_id=user_id,
                session_id=session_id,
                received_at=received_at,
                target_turn_id=None,
                expected_turn_id=expected_execution_id,
                idempotency_key=idempotency_key,
                data=_cancel_command_data(
                    steer_input_id=steer_input_id, cancelled_by=cancelled_by
                ),
                state=SessionCommandState.obsolete,
                outcome=SessionCommandOutcome.not_running,
            )
            if not created.inserted:
                return self._admission_for_existing(created.command)
            command = created.command
            return CancelAdmission(command=command, execution_id=None, accepted=False)

        if expected_execution_id is None and (
            turn_started_at > received_at
            if turn_started_at is not None
            else arrived_before_this_call
        ):
            # The execution now running began AFTER the user pressed Stop, so it is not the one
            # they meant. With a request that arrived earlier, a turn whose start is not stored
            # yet counts as one too: it is starting right now. Do not target it, do not touch Redis, and tell the caller there is
            # nothing of theirs left to stop.
            created = await self._insert(
                project_id=project_id,
                user_id=user_id,
                session_id=session_id,
                received_at=received_at,
                target_turn_id=None,
                expected_turn_id=None,
                idempotency_key=idempotency_key,
                data=_cancel_command_data(
                    steer_input_id=steer_input_id, cancelled_by=cancelled_by
                ),
                state=SessionCommandState.obsolete,
                outcome=SessionCommandOutcome.superseded_by_newer_turn,
            )
            if not created.inserted:
                return self._admission_for_existing(created.command)
            command = created.command
            return CancelAdmission(command=command, execution_id=None, accepted=False)

        if self._executions is None or not hasattr(
            self._executions, "lock_for_control"
        ):
            open_command = await self._dao.fetch_open_command(
                project_id=project_id,
                session_id=session_id,
                kind=SessionCommandKind.cancel,
                target_turn_id=target_turn_id,
            )
            if open_command is not None:
                if steer_input_id is not None:
                    command = await self._dao.bind_steer_input(
                        project_id=project_id,
                        command_id=open_command.id,
                        input_id=steer_input_id,
                    )
                    if command is None:
                        raise SessionCommandNotClaimable(
                            command_id=str(open_command.id),
                            state="closed or already bound",
                        )
                else:
                    command = open_command
            else:
                created = await self._insert(
                    project_id=project_id,
                    user_id=user_id,
                    session_id=session_id,
                    received_at=received_at,
                    target_turn_id=target_turn_id,
                    expected_turn_id=expected_execution_id,
                    idempotency_key=idempotency_key,
                    data=_cancel_command_data(
                        steer_input_id=steer_input_id, cancelled_by=cancelled_by
                    ),
                    state=SessionCommandState.pending,
                    outcome=None,
                    stopping_turn_id=target_turn_id,
                )
                if not created.inserted:
                    return self._admission_for_existing(created.command)
                command = created.command
        else:
            cancelled_interactions = 0
            async with self._dao.transaction() as transaction:
                execution = await self._executions.lock_for_control(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=target_turn_id,
                    transaction=transaction,
                )
                if execution.terminal_outcome is not None:
                    raise ExecutionExpectationFailed(
                        expected=expected_execution_id or target_turn_id,
                        current=None,
                    )
                open_command = await self._dao.fetch_open_command(
                    project_id=project_id,
                    session_id=session_id,
                    kind=SessionCommandKind.cancel,
                    target_turn_id=target_turn_id,
                    transaction=transaction,
                )
                if open_command is not None:
                    if steer_input_id is not None:
                        command = await self._dao.bind_steer_input(
                            project_id=project_id,
                            command_id=open_command.id,
                            input_id=steer_input_id,
                            transaction=transaction,
                        )
                        if command is None:
                            raise SessionCommandNotClaimable(
                                command_id=str(open_command.id),
                                state="closed or already bound",
                            )
                    else:
                        command = open_command
                else:
                    await self._executions.set_state(
                        project_id=project_id,
                        session_id=session_id,
                        execution_id=target_turn_id,
                        state=SessionExecutionState.stopping,
                        transaction=transaction,
                    )
                    created = await self._insert(
                        project_id=project_id,
                        user_id=user_id,
                        session_id=session_id,
                        received_at=received_at,
                        target_turn_id=target_turn_id,
                        expected_turn_id=expected_execution_id,
                        idempotency_key=idempotency_key,
                        data=_cancel_command_data(
                            steer_input_id=steer_input_id, cancelled_by=cancelled_by
                        ),
                        state=SessionCommandState.pending,
                        outcome=None,
                        stopping_turn_id=target_turn_id,
                        transaction=transaction,
                    )
                    command = created.command
                    if steer_input_id is not None:
                        command = await self._dao.bind_steer_input(
                            project_id=project_id,
                            command_id=command.id,
                            input_id=steer_input_id,
                            transaction=transaction,
                        )
                        if command is None:
                            raise SessionCommandNotClaimable(
                                command_id=str(created.command.id),
                                state="closed or already bound",
                            )
                    cancelled_interactions = (
                        await self._interactions.cancel_session_pending(
                            project_id=project_id,
                            session_id=session_id,
                            only_turn_id=target_turn_id,
                            transaction=transaction,
                            publish=False,
                        )
                    )
            if cancelled_interactions:
                await self._interactions.publish_session_pending_cancelled(
                    project_id=project_id, session_id=session_id
                )
        # The row is committed. Everything from here is promptness, not correctness.
        if command.state == SessionCommandState.pending:
            await self._deliver(command)
        return CancelAdmission(
            command=command, execution_id=target_turn_id, accepted=True
        )

    async def cancel_current_turn(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        session_id: str,
        received_at: datetime,
    ) -> Optional[CancelAdmission]:
        """Stop what the session does now, for a caller that knows no execution id (a
        chat's stop command): the last turn when it waits for a person, else the
        running turn. `received_at` is when the person's request arrived, the same on
        every retry: a turn that started later is never stopped. None when no cancel
        command was needed: a wait without a runner ended here, or the turn ended or
        started too late."""
        stream = await self._streams.fetch_header(
            project_id=project_id, session_id=session_id
        )
        turn_id = stream.turn_id if stream else None
        if turn_id is not None and await self._execution_is_parked_on_a_gate(
            project_id=project_id, session_id=session_id, execution_id=turn_id
        ):
            if stream.turn_started_at and stream.turn_started_at > received_at:
                return None
            try:
                admission = await self.request_cancel(
                    project_id=project_id,
                    user_id=user_id,
                    session_id=session_id,
                    expected_execution_id=turn_id,
                    received_at=received_at,
                )
                admission.was_parked = True
                return admission
            except ExecutionExpectationFailed:
                # The watchdog released an idle wait, so no lock names this turn, or a
                # person answered it just now and its continuation runs.
                if await self._end_released_wait(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=turn_id,
                ):
                    return None
        # A turn takes its lock a moment before its start time is stored.
        for _ in range(_START_TIME_READS):
            running, started_at = await self._resolve_target(
                project_id=project_id, session_id=session_id, expected_turn_id=None
            )
            if running is None or started_at is not None:
                break
            await asyncio.sleep(_START_TIME_WAIT_SECONDS)
        try:
            return await self.request_cancel(
                project_id=project_id,
                user_id=user_id,
                session_id=session_id,
                received_at=received_at,
            )
        except ExecutionExpectationFailed:
            return None  # the turn ended while the stop was on its way

    async def _end_released_wait(
        self, *, project_id: UUID, session_id: str, execution_id: str
    ) -> bool:
        """End a turn that waits for a person after its lock is gone, and close its
        questions. No runner holds it, so no command is needed. False when an answer
        continued it first."""
        if self._executions is None:
            return False
        async with self._dao.transaction() as transaction:
            result = await self._executions.settle(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
                terminal_outcome=SessionCommandOutcome.stopped.value,
                settled_by=SETTLED_BY_WATCHDOG,
                settled_at=datetime.now(timezone.utc),
                transaction=transaction,
            )
            cancelled = await self._interactions.cancel_session_pending(
                project_id=project_id,
                session_id=session_id,
                only_turn_id=execution_id,
                transaction=transaction,
                publish=False,
            )
        if cancelled:
            await self._interactions.publish_session_pending_cancelled(
                project_id=project_id, session_id=session_id
            )
        return result.won or bool(cancelled)

    async def cancelled_by_steer(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution_id: str,
        transaction: Optional[Any] = None,
    ) -> bool:
        """True when a Steer, not a Stop, cancelled this execution."""
        return (
            await self.cancel_cause(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
                transaction=transaction,
            )
            == "steer"
        )

    async def cancel_cause(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution_id: str,
        transaction: Optional[Any] = None,
    ) -> Optional[CancelledBy]:
        """Who cancelled this execution, when it was not a person's Stop: `steer` (a
        person's message replaced the turn) or `calling_session` (`cancel_session`).

        A Steer that bound to a Stop already open keeps that Stop's key, so the turn still reads
        as stopped by the user."""
        command = await self._dao.fetch_turn_cancel(
            project_id=project_id,
            session_id=session_id,
            target_turn_id=execution_id,
            transaction=transaction,
        )
        if command is None:
            return None
        data = command.data or {}
        steer_input_id = data.get("steer_input_id")
        if steer_input_id is not None and command.idempotency_key == steer_cancel_key(
            steer_input_id
        ):
            return "steer"
        if data.get("cancelled_by") == CANCELLED_BY_CALLING_SESSION:
            return CANCELLED_BY_CALLING_SESSION
        return None

    async def respond_interaction(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        interaction_id: UUID,
        answer: dict[str, Any],
        expected_execution_id: Optional[str],
        idempotency_key: str,
        approved_by: RunApproval,
        deliver: bool = True,
    ) -> InteractionContinuationAdmission:
        return await self.respond_interactions(
            project_id=project_id,
            user_id=user_id,
            interaction_answers=[(interaction_id, answer)],
            expected_execution_id=expected_execution_id,
            idempotency_key=idempotency_key,
            approved_by=approved_by,
            deliver=deliver,
        )

    async def respond_interactions(
        self,
        *,
        project_id: UUID,
        user_id: UUID,
        interaction_answers: List[Tuple[UUID, dict[str, Any]]],
        expected_execution_id: Optional[str],
        idempotency_key: str,
        approved_by: RunApproval,
        deliver: bool = True,
    ) -> InteractionContinuationAdmission:
        """`approved_by` is the answering principal. The continuation keeps the asked
        run's authority, sender and origin, and records the approver.

        With `deliver=False` the caller runs the continuation in its own request (an
        in-band answer that the agent service records before its run): the command is
        stored and left `pending`, and the runner's admission report settles it. A
        caller that never runs it leaves it to the abandoned-command sweep, which then
        delivers it as usual."""
        if self._executions is None:
            raise RuntimeError(
                "durable interaction responses require executions storage"
            )
        requested = dict(interaction_answers)
        if not requested or len(requested) != len(interaction_answers):
            raise InteractionResponseConflict(
                code="validation_error",
                message="Each response must answer at least one distinct interaction.",
            )

        anchor_id = interaction_answers[0][0]
        anchor = await self._interactions.fetch_interaction(
            project_id=project_id,
            interaction_id=anchor_id,
        )
        source_execution_id = anchor.turn_id
        if source_execution_id is None:
            raise InteractionResponseConflict(
                code="validation_error",
                message="The interaction is not linked to an execution.",
            )
        if (
            expected_execution_id is not None
            and expected_execution_id != source_execution_id
        ):
            raise InteractionResponseConflict(
                code="execution_mismatch",
                message="The interaction belongs to a different execution.",
                details={"current_execution_id": source_execution_id},
            )
        if anchor.run_envelope is None:
            # Parked by a pod before M2: there is no authority to resume under. Cancel it
            # in its own committed transaction (raising inside the respond transaction
            # would roll the cancellation back), then refuse.
            await self._cancel_unresumable_interactions(
                project_id=project_id,
                session_id=anchor.session_id,
                turn_id=source_execution_id,
                interaction_id=anchor_id,
            )
            raise MissingEnvelope()

        async with self._dao.transaction() as transaction:
            source = await self._executions.lock_for_control(
                project_id=project_id,
                session_id=anchor.session_id,
                execution_id=source_execution_id,
                transaction=transaction,
            )
            turn_interactions = await self._interactions.fetch_turn_interactions(
                project_id=project_id,
                session_id=anchor.session_id,
                turn_id=source_execution_id,
                transaction=transaction,
                for_update=True,
            )
            by_id = {interaction.id: interaction for interaction in turn_interactions}
            if not requested.keys() <= by_id.keys():
                raise InteractionResponseConflict(
                    code="execution_mismatch",
                    message="Every interaction must belong to the same execution.",
                    details={"current_execution_id": source_execution_id},
                )
            existing = await self._dao.fetch_by_idempotency_key(
                project_id=project_id,
                session_id=anchor.session_id,
                idempotency_key=idempotency_key,
                transaction=transaction,
            )
            if existing is not None:
                existing_ids = (existing.data or {}).get("interaction_ids")
                if not isinstance(existing_ids, list):
                    existing_id = (existing.data or {}).get("interaction_id")
                    existing_ids = [existing_id] if isinstance(existing_id, str) else []
                same_request = (
                    existing.kind == SessionCommandKind.continue_interaction
                    and existing.expected_turn_id == source_execution_id
                    and set(existing_ids) == {str(item) for item in requested}
                    and all(
                        by_id[item].data is not None
                        and by_id[item].data.resolution == answer
                        for item, answer in requested.items()
                    )
                )
                if not same_request:
                    raise IdempotencyKeyReused()
                execution_id = existing.target_turn_id or str(
                    existing.data["continuation_execution_id"]
                )
                admission = InteractionContinuationAdmission(
                    interaction=by_id[anchor_id],
                    command=existing,
                    execution_id=execution_id,
                    interactions=[by_id[item] for item in requested],
                    replayed=True,
                )
            else:
                if source.terminal_outcome is not None or source.state in (
                    SessionExecutionState.stopping,
                    SessionExecutionState.terminal,
                ):
                    for interaction_id, answer in interaction_answers:
                        if not _holds_answer(by_id[interaction_id], answer):
                            raise InteractionResponseConflict(
                                code="execution_terminal",
                                message="The source execution can no longer be continued.",
                                details={"execution_state": source.state.value},
                            )
                    return InteractionContinuationAdmission(
                        interaction=by_id[anchor_id],
                        command=None,
                        execution_id=source_execution_id,
                        execution_state=source.state,
                        interactions=[by_id[item] for item in requested],
                    )

                transitioned: List[SessionInteraction] = []
                for interaction_id, answer in interaction_answers:
                    interaction = by_id[interaction_id]
                    # A row that already holds an answer was sent before: a client resends
                    # every answer of the paused message. A `resolved` row was consumed
                    # by a run already and has nothing left to continue.
                    if interaction.status in (
                        SessionInteractionStatus.responded,
                        SessionInteractionStatus.resolved,
                    ):
                        if not _holds_answer(interaction, answer):
                            raise InteractionResponseConflict(
                                code="execution_terminal",
                                message="The interaction was already answered differently.",
                                details={
                                    "interaction_status": interaction.status.value
                                },
                            )
                        if interaction.status == SessionInteractionStatus.responded:
                            transitioned.append(interaction)
                        continue
                    if interaction.status != SessionInteractionStatus.pending:
                        raise InteractionResponseConflict(
                            code="execution_terminal",
                            message="The interaction is no longer pending.",
                            details={
                                "interaction_status": (
                                    interaction.status.value
                                    if interaction.status is not None
                                    else None
                                )
                            },
                        )
                    updated = await self._interactions.transition_interaction(
                        transition=SessionInteractionTransition(
                            project_id=project_id,
                            session_id=interaction.session_id,
                            token=interaction.token,
                            status=SessionInteractionStatus.responded,
                            resolution=answer,
                        ),
                        transaction=transaction,
                        publish=False,
                    )
                    by_id[interaction_id] = updated
                    transitioned.append(updated)

                answered = [
                    interaction
                    for interaction in by_id.values()
                    if interaction.status == SessionInteractionStatus.responded
                    and interaction.data is not None
                    and interaction.data.resolution is not None
                ]
                if any(
                    interaction.status == SessionInteractionStatus.pending
                    for interaction in by_id.values()
                ):
                    admission = InteractionContinuationAdmission(
                        interaction=by_id[anchor_id],
                        command=None,
                        execution_id=source_execution_id,
                        execution_state=source.state,
                        interactions=transitioned,
                        waiting_for_interactions=True,
                    )
                elif not answered:
                    # A run consumed every answer of the turn already: nothing is left
                    # to continue.
                    admission = InteractionContinuationAdmission(
                        interaction=by_id[anchor_id],
                        command=None,
                        execution_id=source_execution_id,
                        execution_state=source.state,
                        interactions=[by_id[item] for item in requested],
                    )
                else:
                    result = await self._executions.settle(
                        project_id=project_id,
                        session_id=anchor.session_id,
                        execution_id=source_execution_id,
                        terminal_outcome="continued",
                        settled_by="interaction_response",
                        transaction=transaction,
                    )
                    if not result.won:
                        raise InteractionResponseConflict(
                            code="execution_terminal",
                            message="The source execution can no longer be continued.",
                            details={
                                "terminal_outcome": result.settlement.terminal_outcome
                            },
                        )

                    execution_id = str(uuid4())
                    session_turn_id = await self._session_turn_id(
                        project_id=project_id,
                        session_id=anchor.session_id,
                        execution=source,
                        transaction=transaction,
                    )
                    await self._executions.create_continuation(
                        project_id=project_id,
                        session_id=anchor.session_id,
                        execution_id=execution_id,
                        parent_execution_id=source_execution_id,
                        source_interaction_id=anchor_id,
                        transaction=transaction,
                    )
                    interaction_ids = [str(interaction.id) for interaction in answered]
                    command = await self._dao.create_command(
                        user_id=user_id,
                        command=SessionCommandCreate(
                            project_id=project_id,
                            session_id=anchor.session_id,
                            kind=SessionCommandKind.continue_interaction,
                            target_turn_id=execution_id,
                            expected_turn_id=source_execution_id,
                            data={
                                "interaction_id": str(anchor_id),
                                "interaction_ids": interaction_ids,
                                "continuation_execution_id": execution_id,
                                **(
                                    {"session_turn_id": session_turn_id}
                                    if session_turn_id is not None
                                    else {}
                                ),
                            },
                            idempotency_key=idempotency_key,
                            run_envelope=resumed_envelope(
                                asked=anchor.run_envelope,
                                run_id=execution_id,
                                approved_by=approved_by,
                            ),
                        ),
                        transaction=transaction,
                    )
                    if (
                        command.kind != SessionCommandKind.continue_interaction
                        or command.target_turn_id != execution_id
                        or command.data is None
                        or set(command.data.get("interaction_ids") or [])
                        != set(interaction_ids)
                    ):
                        raise IdempotencyKeyReused()
                    admission = InteractionContinuationAdmission(
                        interaction=by_id[anchor_id],
                        command=command,
                        execution_id=execution_id,
                        interactions=answered,
                    )

        try:
            await self._interactions.publish_interaction_responded(
                project_id=project_id,
                session_id=admission.interaction.session_id,
                interactions=admission.interactions,
            )
        except Exception as error:  # noqa: BLE001 - the durable transaction already committed
            log.warning(
                "interaction response watch publish failed interaction=%s: %s",
                anchor_id,
                error,
            )
        if (
            not deliver
            and admission.command is not None
            and admission.command.state == SessionCommandState.pending
        ):
            await self._refuse_caller_continuation_without_access(admission)
        if (
            deliver
            and admission.command is not None
            and admission.command.state == SessionCommandState.pending
        ):
            try:
                receipt = await self._deliver(admission.command)
            except Exception as error:  # noqa: BLE001 - admission remains accepted
                log.warning(
                    "continuation post-commit delivery failed command=%s: %s",
                    admission.command.id,
                    error,
                )
                receipt = None
            admission.refused = receipt is not None and receipt.status == "refused"
            if receipt is None or receipt.status != "accepted":
                if await self._mark_continuation_recoverable(admission, receipt):
                    admission.execution_state = SessionExecutionState.recoverable
        return admission

    async def _refuse_caller_continuation_without_access(
        self, admission: InteractionContinuationAdmission
    ) -> None:
        """The caller runs this continuation itself, so it gets the recheck that
        delivery makes (`deliverable_envelope`) here. A refused continuation is settled
        as delivery settles it, and the caller receives it settled, so it does not run."""
        command = admission.command
        try:
            await deliverable_envelope(access=get_access_service(), command=command)
            return
        except (MissingEnvelope, AccessDenied) as refusal:
            receipt = await self._settle_refused_continuation(
                command=command,
                error=_refusal_error(refusal=refusal, command=command),
            )
        settled = (
            await self._dao.fetch_command(
                project_id=command.project_id, command_id=command.id
            )
            if receipt.status == "refused"
            else None
        )
        admission.command = settled
        admission.execution_state = SessionExecutionState.terminal

    async def _cancel_unresumable_interactions(
        self,
        *,
        project_id: UUID,
        session_id: str,
        turn_id: str,
        interaction_id: UUID,
    ) -> None:
        async with self._dao.transaction() as transaction:
            await self._interactions.cancel_session_pending(
                project_id=project_id,
                session_id=session_id,
                only_turn_id=turn_id,
                transaction=transaction,
                publish=False,
            )
        await self._interactions.publish_session_pending_cancelled(
            project_id=project_id, session_id=session_id
        )
        log.info(
            "[sessions] work cancelled",
            interaction_id=str(interaction_id),
            session_id=session_id,
            project_id=str(project_id),
            code="missing_envelope",
        )

    async def _settle_refused_continuation(
        self,
        *,
        command: SessionCommand,
        error: AgentError,
    ) -> DeliveryReceipt:
        """Terminal settlement of a continuation that may not run (no envelope, or the
        principal lost access), in one transaction: the command becomes `obsolete`/
        `failed`, the execution stores the error and is settled `failed`. Without the
        settlement the promoted input would stay the active successor and block the next
        input. The receipt is `refused`, which nothing retries."""

        admission: Optional[InputContinuationAdmission] = None
        try:
            async with self._dao.transaction() as transaction:
                await self._dao.settle_command(
                    settle=SessionCommandSettle(
                        project_id=command.project_id,
                        command_id=command.id,
                        state=SessionCommandState.obsolete,
                        outcome=SessionCommandOutcome.failed,
                        expected_states=[
                            SessionCommandState.pending,
                            SessionCommandState.claimed,
                        ],
                    ),
                    transaction=transaction,
                )
                if self._executions is not None and command.target_turn_id:
                    await self._executions.set_state(
                        project_id=command.project_id,
                        session_id=command.session_id,
                        execution_id=command.target_turn_id,
                        state=SessionExecutionState.terminal,
                        error=error.model_dump(exclude_none=True),
                        transaction=transaction,
                    )
                    result = await self._executions.settle(
                        project_id=command.project_id,
                        session_id=command.session_id,
                        execution_id=command.target_turn_id,
                        terminal_outcome="failed",
                        settled_by="access_refusal",
                        transaction=transaction,
                    )
                    # The refused execution ended, as a completed one does: the next
                    # queued input becomes the session's next execution, in the same
                    # commit (`settle_execution_completed` does the same on a normal end).
                    if result.won:
                        admission = await self._promote_next_input(
                            project_id=command.project_id,
                            session_id=command.session_id,
                            parent_execution_id=command.target_turn_id,
                            transaction=transaction,
                        )
        except Exception as failure:  # noqa: BLE001 - the sweep still finds the command
            log.error(
                "refused continuation settlement failed command=%s: %s",
                command.id,
                failure,
            )
            return DeliveryReceipt(status="unreachable", detail=error.code)
        log.info(
            "[sessions] work cancelled",
            command_id=str(command.id),
            session_id=command.session_id,
            project_id=str(command.project_id),
            code=error.code,
        )
        await self._mirror_refused_turn_end(command=command)
        if admission is not None:
            # Delivered like any promoted input. Its own refusal settles it the same
            # way and promotes the one after it, so the queue always drains.
            next_receipt = await self._deliver(admission.command)
            if next_receipt is None or next_receipt.status not in (
                "accepted",
                "refused",
            ):
                await self._mark_continuation_recoverable(admission, next_receipt)
        return DeliveryReceipt(status="refused", detail=error.code)

    async def _mirror_refused_turn_end(self, *, command: SessionCommand) -> None:
        """Write the session's liveness to the row after a refused continuation.

        The refused continuation never runs, so no beat of its own mirrors the row. The
        parent turn's final `is_running=false` beat cannot either: `settle_execution_completed`
        tombstones the parent before it delivers the promoted input, and the heartbeat
        refuses a tombstoned turn's beat before its mirror write. Without this the row keeps
        `is_running: true` until the orphan sweep collapses it, and the next Send queues
        behind a turn that is not running. As a durable Stop does, it re-reads Redis (a newer
        turn that holds `running` is reported, not erased) and announces the end. Best
        effort: the settlement is committed, and the sweep still repairs the row.
        """
        if self._streams is None:
            return
        try:
            await self._streams.mirror_liveness(
                project_id=command.project_id,
                session_id=command.session_id,
            )
            await self._streams.publish_session_ended(
                project_id=command.project_id,
                session_id=command.session_id,
            )
        except Exception as failure:  # noqa: BLE001 - the orphan sweep repairs the row
            log.warning(
                "refused continuation liveness mirror failed command=%s: %s",
                command.id,
                failure,
            )

    async def _session_turn_id(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution: SessionExecutionSettlement,
        transaction: Any,
    ) -> Optional[str]:
        """The session turn a paused execution belongs to, or None when the chain is
        broken (`turn_first_execution`)."""
        first = await turn_first_execution(
            executions_dao=self._executions,
            project_id=project_id,
            session_id=session_id,
            execution=execution,
            transaction=transaction,
        )
        return first.execution_id if first is not None else None

    async def _mark_continuation_recoverable(
        self,
        admission: InteractionContinuationAdmission,
        receipt: Optional[DeliveryReceipt] = None,
    ) -> bool:
        """Project a failed delivery onto the execution the card reads.

        Two guards, both learned from a browser pass where a delivered continuation was reported
        `unreachable` anyway.

        `expected_states` is the important one. A transport that fails AFTER the runner reported
        its outcome would otherwise demote a `running` execution back to `recoverable`, telling
        the user to retry a turn that is running underneath the card. Only an execution still
        waiting for a runner may be turned recoverable.

        The message is the other. It is what the card renders, so it must not promise a
        redelivery that cannot happen: once the delivery budget is spent, nothing redelivers this
        command on its own and only the user's next Send does (`resume_recoverable_continuation`
        reopens the budget).

        False means the DAO REFUSED, which happens only when the execution has moved on, so the
        caller must not report `recoverable`. A projection that raises returns True: the write is
        best effort, but the transport failure that brought us here is real and the user still
        owns the retry.
        """
        if self._executions is None or admission.command is None:
            return False
        exhausted = receipt is not None and receipt.status == "exhausted"
        try:
            applied = await self._executions.set_state(
                project_id=admission.command.project_id,
                session_id=admission.command.session_id,
                execution_id=admission.execution_id,
                state=SessionExecutionState.recoverable,
                error={
                    "code": (
                        "continuation_delivery_exhausted"
                        if exhausted
                        else "continuation_delivery_failed"
                    ),
                    "retryable": True,
                    "message": (
                        "The continuation could not be delivered. Send your next message to "
                        "retry it."
                        if exhausted
                        else "The continuation is durable and awaiting redelivery."
                    ),
                },
                expected_states=[
                    SessionExecutionState.pending_delivery,
                    SessionExecutionState.recoverable,
                ],
            )
        except Exception as error:  # noqa: BLE001 - recovery projection is best effort
            log.error(
                "continuation recoverable projection failed command=%s execution=%s: %s",
                admission.command.id,
                admission.execution_id,
                error,
            )
            return True
        return applied is not None

    async def _execution_is_parked_on_a_gate(
        self, *, project_id: UUID, session_id: str, execution_id: str
    ) -> bool:
        """Has this execution raised its own gate and stopped to wait on the user?

        Read from the interaction rows, not from the Redis `running` lock. The lock says the
        right thing about a healthy runner and the wrong thing about a partitioned one: it is
        absent both when a turn parks AND when the runner goes quiet mid-tool-call, and those
        two must not be answered the same way (see
        `test_stale_heartbeat_never_replays_an_admitted_continuation`). A pending row is a
        durable fact that only the park writes, so the unknown case falls to "executing",
        which is the safe side.
        """
        rows = await self._interactions.fetch_turn_interactions(
            project_id=project_id,
            session_id=session_id,
            turn_id=execution_id,
        )
        return any(row.status == SessionInteractionStatus.pending for row in rows)

    async def resume_recoverable_continuation(
        self, *, project_id: UUID, session_id: str
    ) -> Optional[str]:
        command = await self._dao.fetch_resumable_continuation(
            project_id=project_id,
            session_id=session_id,
        )
        if command is None:
            return None
        execution_id = command.target_turn_id
        if execution_id is None or self._executions is None:
            return execution_id
        execution = await self._executions.fetch_execution(
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
        )
        if execution is None:
            return execution_id
        if execution.state == SessionExecutionState.running:
            # A stale heartbeat is not a fencing token: a partitioned runner can still be
            # executing the approved side effect. Only the watchdog may turn `running` into
            # `recoverable`, after it has collapsed and tombstoned the old ownership. Until
            # then this durable continuation still owns Send, but it is never redelivered.
            #
            # `running` covers two live shapes, and only one of them owns Send:
            #
            #   * EXECUTING — the continuation is inside a tool call. A Send here starts a
            #     second turn for the session, and the runner resolves that by superseding:
            #     it destroys the warm sandbox mid-call and the tool the user had just
            #     approved returns aborted. Both turns are lost. Refuse.
            #   * PARKED on its own approval — the continuation raised a new gate and stopped
            #     to wait on the user. Nothing is in flight to destroy, so a Send is a steer
            #     and stays allowed. Allow.
            return (
                None
                if await self._execution_is_parked_on_a_gate(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=execution_id,
                )
                else execution_id
            )
        if (
            command.state
            in (
                SessionCommandState.pending,
                SessionCommandState.claimed,
            )
            and command.claim_count >= env.agenta.sessions.commands.max_deliveries
        ):
            # The budget bounds the AUTOMATIC retry loop, not the user. A command that spent it
            # is undeliverable until the sweep settles it exhausted, so a Send arriving inside
            # that window would deliver nothing and re-render a card asking for another Send.
            # Settle it here instead. Redelivering it as it stands is not an option: the budget
            # is spent precisely because this execution id keeps being refused, so the ending has
            # to be recorded before the reopen below can retarget a fresh one.
            if await self._settle_exhausted_continuation(command):
                refreshed = await self._dao.fetch_command(command_id=command.id)
                if refreshed is not None:
                    command = refreshed
                execution = (
                    await self._executions.fetch_execution(
                        project_id=project_id,
                        session_id=session_id,
                        execution_id=execution_id,
                    )
                    or execution
                )
        if command.state not in (
            SessionCommandState.pending,
            SessionCommandState.claimed,
        ):
            command = await self._reopen_continuation_attempt(
                project_id=project_id,
                session_id=session_id,
                command=command,
                execution=execution,
            )
            if command is None:
                return execution_id
            execution_id = command.target_turn_id or execution_id
        if command.kind == SessionCommandKind.continue_input:
            admission: Any = InputContinuationAdmission(
                command=command,
                execution_id=execution_id,
                execution_state=SessionExecutionState.recoverable,
            )
        else:
            admission = InteractionContinuationAdmission(
                interaction=await self._interaction_for_command(command),
                command=command,
                execution_id=execution_id,
                execution_state=SessionExecutionState.recoverable,
            )
        try:
            receipt = await self._deliver(command)
        except Exception as error:  # noqa: BLE001 - keep ownership with the durable continuation
            log.warning(
                "continuation resume delivery failed command=%s: %s", command.id, error
            )
            receipt = None
        if receipt is not None and receipt.status == "refused":
            # Settled terminally (missing envelope or access refused): nothing resumed.
            return None
        if receipt is None or receipt.status != "accepted":
            await self._mark_continuation_recoverable(admission, receipt)
        return execution_id

    async def _reopen_continuation_attempt(
        self,
        *,
        project_id: UUID,
        session_id: str,
        command: SessionCommand,
        execution: Any,
    ) -> Optional[SessionCommand]:
        """Fence a tombstoned attempt and retarget its command in one transaction."""
        if (
            self._executions is None
            or execution.state != SessionExecutionState.recoverable
        ):
            return None
        data = command.data or {}
        root_execution_id = data.get("continuation_execution_id")
        if not isinstance(root_execution_id, str) or not root_execution_id:
            return None
        replacement_execution_id = str(uuid4())
        try:
            async with self._dao.transaction() as transaction:
                stored = await self._executions.lock_for_control(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=execution.execution_id,
                    transaction=transaction,
                )
                if (
                    stored.state != SessionExecutionState.recoverable
                    or stored.terminal_outcome is not None
                ):
                    return None
                settled = await self._executions.settle(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=stored.execution_id,
                    terminal_outcome=SessionCommandOutcome.lost.value,
                    settled_by="watchdog",
                    transaction=transaction,
                )
                if not settled.won:
                    return None
                await self._executions.create_continuation(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=replacement_execution_id,
                    parent_execution_id=root_execution_id,
                    source_interaction_id=None,
                    transaction=transaction,
                )
                reopened = await self._dao.reopen_continuation(
                    project_id=project_id,
                    command_id=command.id,
                    target_turn_id=stored.execution_id,
                    replacement_turn_id=replacement_execution_id,
                    transaction=transaction,
                )
                if reopened is None:
                    raise _ContinuationReopenLost
                return reopened
        except _ContinuationReopenLost:
            return None

    async def _resolve_target(
        self,
        *,
        project_id: UUID,
        session_id: str,
        expected_turn_id: Optional[str],
    ) -> Tuple[Optional[str], Optional[datetime]]:
        """The execution to stop, and when it started.

        An unfenced Stop targets only `running`. A named Stop may fall back to `alive` so it can
        still reach the parked approval the caller observed.
        """
        turn_id = await get_running_owner(
            self._lock, project_id=str(project_id), session_id=session_id
        )
        if turn_id is None and expected_turn_id is not None:
            turn_id = await get_alive_owner(
                self._lock, project_id=str(project_id), session_id=session_id
            )
        if turn_id is None:
            return None, None

        stream = await self._streams.fetch_header(
            project_id=project_id, session_id=session_id
        )
        started_at = None
        if stream is not None and stream.turn_id == turn_id:
            # Only when the row agrees about WHICH turn is running. A start time read off a row
            # that names a different turn would compare two unrelated things.
            started_at = stream.turn_started_at
        return turn_id, started_at

    async def _insert(
        self,
        *,
        project_id: UUID,
        user_id: Optional[UUID],
        session_id: str,
        received_at: datetime,
        target_turn_id: Optional[str],
        expected_turn_id: Optional[str],
        idempotency_key: Optional[str],
        data: Optional[dict[str, Any]],
        state: SessionCommandState,
        outcome: Optional[SessionCommandOutcome],
        stopping_turn_id: Optional[str] = None,
        transaction: Optional[Any] = None,
    ) -> CommandCreateResult:
        if transaction is not None:
            command = await self._dao.create_command(
                user_id=user_id,
                command=SessionCommandCreate(
                    project_id=project_id,
                    session_id=session_id,
                    kind=SessionCommandKind.cancel,
                    target_turn_id=target_turn_id,
                    expected_turn_id=expected_turn_id,
                    data=data,
                    state=state,
                    outcome=outcome,
                    settled_at=received_at if outcome is not None else None,
                    idempotency_key=idempotency_key,
                    created_at=received_at,
                ),
                stopping_turn_id=stopping_turn_id,
                transaction=transaction,
            )
            return CommandCreateResult(command=command, inserted=True)
        return await self._dao.create_command_with_status(
            user_id=user_id,
            command=SessionCommandCreate(
                project_id=project_id,
                session_id=session_id,
                kind=SessionCommandKind.cancel,
                target_turn_id=target_turn_id,
                expected_turn_id=expected_turn_id,
                data=data,
                state=state,
                outcome=outcome,
                settled_at=received_at if outcome is not None else None,
                idempotency_key=idempotency_key,
                created_at=received_at,
            ),
            stopping_turn_id=stopping_turn_id,
        )

    @staticmethod
    def _admission_for_existing(command: SessionCommand) -> CancelAdmission:
        """Replay the command's original target without delivering it again."""
        return CancelAdmission(
            command=command,
            execution_id=command.target_turn_id,
            accepted=command.target_turn_id is not None,
        )

    # -- delivery ----------------------------------------------------------- #

    async def _deliver(self, command: SessionCommand) -> Optional[DeliveryReceipt]:
        """Hand the command to the transport, then record what the transport learned.

        Never raises. The user's request has already succeeded by the time this runs.

        An `exhausted` receipt means the bounded delivery budget is spent. Nothing redelivers the
        command after that, so the caller must say the true thing on the card rather than promise
        a redelivery: only the user's next Send reopens the budget.
        """
        maximum = env.agenta.sessions.commands.max_deliveries
        requested = command
        try:
            command = await self._dao.record_delivery_attempt(
                project_id=requested.project_id,
                command_id=requested.id,
                now=datetime.now(timezone.utc),
                max_deliveries=maximum,
            )
        except Exception as error:  # noqa: BLE001 - delivery bookkeeping is post-commit
            log.warning("control delivery reservation failed: %s", error)
            return None
        if command is None:
            if requested.claim_count >= maximum:
                log.warning(
                    "control delivery budget exhausted for command=%s session=%s after %s "
                    "attempts",
                    requested.id,
                    requested.session_id,
                    requested.claim_count,
                )
                return DeliveryReceipt(
                    status="exhausted",
                    detail=f"delivery budget of {maximum} attempts is spent",
                )
            return None

        try:
            command = await self._command_for_delivery(command)
        except Exception as error:  # noqa: BLE001 - a later sweep or Send can retry
            log.warning(
                "control delivery hydration failed command=%s: %s", command.id, error
            )
            return DeliveryReceipt(status="unreachable", detail=str(error))

        binding = await self._runner_binding_for(command)
        try:
            receipt = await self._delivery.deliver(
                command=command,
                runner_address=binding.replica_address if binding else None,
                runner_replica_id=binding.replica_id if binding else None,
            )
        except (MissingEnvelope, AccessDenied) as refusal:
            # A refusal is a decision, not a transport failure: settle the work
            # terminally instead of handing it to the retry sweep.
            return await self._settle_refused_continuation(
                command=command,
                error=_refusal_error(refusal=refusal, command=command),
            )
        except Exception as e:  # noqa: BLE001 — transport failure is never a request failure
            log.warning(
                "control delivery raised for command=%s session=%s: %s",
                command.id,
                command.session_id,
                e,
            )
            return DeliveryReceipt(status="unreachable", detail=str(e))

        if receipt.status == "replica_gone":
            try:
                receipt = await self._judge_gone_replica(command)
            except Exception as error:  # noqa: BLE001 - the command is committed already
                # Without the lock read there is no evidence either way, so keep the command
                # open for the sweep, as before the identity check learned to say `gone`.
                log.warning(
                    "control delivery: could not judge the gone pod for command=%s "
                    "session=%s: %s",
                    command.id,
                    command.session_id,
                    error,
                )
                receipt = DeliveryReceipt(status="unreachable", detail=str(error))

        if receipt.status == "accepted":
            # Take the claim on the runner's behalf, so the outcome route's guard reads the same
            # way on every transport: only the holder of the claim writes the outcome.
            try:
                await self._dao.claim_for_delivery(
                    project_id=command.project_id,
                    command_id=command.id,
                    replica_id=receipt.replica_id or "direct",
                    lease_seconds=env.agenta.sessions.commands.lease_seconds,
                )
            except Exception as error:  # noqa: BLE001 - runner outcome still owns settlement
                log.warning(
                    "control delivery claim projection failed command=%s: %s",
                    command.id,
                    error,
                )
            return receipt

        if receipt.status == "not_held":
            if command.kind in (
                SessionCommandKind.continue_interaction,
                SessionCommandKind.continue_input,
            ):
                return receipt
            await self._settle_not_held(command)
            return receipt

        log.warning(
            "control delivery unreachable for command=%s session=%s: %s",
            command.id,
            command.session_id,
            receipt.detail or "no detail",
        )
        return receipt

    async def _runner_binding_for(
        self, command: SessionCommand
    ) -> Optional[TurnBinding]:
        """The pod bound to a Stop's target turn, or None for the Service URL.

        The binding's replica id lets the transport check that the pod at the address is still
        that replica before it sends the token there.

        Read on every attempt, first delivery and sweep redelivery alike, so a redelivery cannot
        drift back to a random pod. A failed read falls back to the Service URL: on one pod that
        is still the right pod, and the delivery outcome stays honest either way.
        """
        if command.kind != SessionCommandKind.cancel or not command.target_turn_id:
            return None
        return await get_routable_turn_binding(
            self._lock,
            project_id=str(command.project_id),
            session_id=command.session_id,
            turn_id=command.target_turn_id,
        )

    async def _interactions_for_command(
        self, command: SessionCommand
    ) -> List[SessionInteraction]:
        interaction_ids = (command.data or {}).get("interaction_ids")
        if not isinstance(interaction_ids, list):
            interaction_id = (command.data or {}).get("interaction_id")
            interaction_ids = (
                [interaction_id] if isinstance(interaction_id, str) else []
            )
        if not interaction_ids or not all(
            isinstance(interaction_id, str) for interaction_id in interaction_ids
        ):
            raise ValueError("continuation command has no interaction ids")
        return [
            await self._interactions.fetch_interaction(
                project_id=command.project_id,
                interaction_id=UUID(interaction_id),
            )
            for interaction_id in interaction_ids
        ]

    async def _interaction_for_command(
        self, command: SessionCommand
    ) -> SessionInteraction:
        return (await self._interactions_for_command(command))[0]

    async def _command_for_delivery(self, command: SessionCommand) -> SessionCommand:
        if command.kind != SessionCommandKind.continue_interaction:
            return command
        interactions = await self._interactions_for_command(command)
        if any(
            interaction.data is None or interaction.data.resolution is None
            for interaction in interactions
        ):
            raise ValueError("continuation interaction has no durable resolution")
        answers = [
            {
                "interaction_id": str(interaction.id),
                "answer": interaction.data.resolution,
            }
            for interaction in interactions
        ]
        return command.model_copy(
            update={
                "data": {
                    **(command.data or {}),
                    "answers": answers,
                    **({"answer": answers[0]["answer"]} if len(answers) == 1 else {}),
                }
            }
        )

    async def _judge_gone_replica(self, command: SessionCommand) -> DeliveryReceipt:
        """The target turn's bound pod did not answer `/health` as itself. Nothing was sent.

        A turn never moves between pods, so when its pod is gone no process holds it, and the
        honest answer is the one a reachable runner gives: `not_held`. A runner restart leaves
        exactly this behind. The restarted turn ended and released `running`, its binding still
        names the old pod, and a Send Now cancels that turn to promote the queued message. Kept
        `unreachable`, the cancel waited for the sweep, which settles it `lost`, and `lost`
        never promotes the message, so the session stayed queued for good.

        A turn that still holds `running` is executing somewhere, and a slow live pod fails the
        same check. That cancel stays `unreachable` and the sweep redelivers it to the binding,
        so a Stop is never settled on a guess while its turn may still run.

        `running` is evidence, not a guess. Its holder loses it only to the turn's own end beat,
        a settled Stop, a takeover, or the watchdog after the turn stops beating, and the last
        three tombstone the turn so it can never beat its way back. A quiet runner keeps it until
        the watchdog sweeps the turn as lost, so a missing `running` means the rest of the
        system has already called the turn over.
        """
        running_owner = await get_running_owner(
            self._lock,
            project_id=str(command.project_id),
            session_id=command.session_id,
        )
        if command.target_turn_id and running_owner == command.target_turn_id:
            return DeliveryReceipt(
                status="unreachable",
                detail="the bound pod did not answer as itself and its turn holds running",
            )
        log.info(
            "control delivery: the pod bound to turn %s is gone and the turn holds no "
            "`running`; settling command=%s as not held. session=%s",
            command.target_turn_id,
            command.id,
            command.session_id,
        )
        return DeliveryReceipt(status="not_held", detail="the bound pod is gone")

    async def _settle_not_held(self, command: SessionCommand) -> None:
        """A reachable runner said it does not hold this session. Two different things look
        alike here, and the user must not be told the wrong one.

        `running` is the discriminator, not the heartbeat. A `not_held` while SOME execution
        holds `running` means a process is executing this session and it is not the one we
        called. Settle that `lost`, so the user learns the Stop failed, and log it at error
        level.

        With no `running` execution anywhere, nothing is executing and the work the user meant
        to stop is over. That is the everyday case: the turn ended a moment before the Stop
        arrived, the runner had already dropped it, and the answer is `not_running`. Judging it
        on the heartbeat instead called every one of those a failed Stop, because a turn that
        has just ended leaves `alive` set and a fresh beat behind it, exactly as a running one
        does.
        """
        outcome = SessionCommandOutcome.not_running
        running_owner = await get_running_owner(
            self._lock,
            project_id=str(command.project_id),
            session_id=command.session_id,
        )
        if running_owner is not None and await self._session_is_beating(
            project_id=command.project_id, session_id=command.session_id
        ):
            outcome = SessionCommandOutcome.lost
            # Name the pod the running turn is bound to, so the log says where the Stop should
            # have gone rather than only that it did not arrive.
            binding = await get_turn_binding(
                self._lock,
                project_id=str(command.project_id),
                session_id=command.session_id,
                turn_id=running_owner,
            )
            log.error(
                "control delivery: the runner answered not_held for session=%s while "
                "execution %s holds `running` and the row is beating. A process is executing "
                "that session and it is not the one we called: the turn has no routable "
                "binding, or its pod lost it. Settling the command lost, so the user is told "
                "the Stop failed rather than that the work had already finished. command=%s "
                "target_turn=%s bound_replica=%s",
                command.session_id,
                running_owner,
                command.id,
                command.target_turn_id,
                binding.replica_id if binding else "unknown",
            )
        await self.settle(
            command_id=command.id,
            project_id=command.project_id,
            replica_id=None,
            expected_states=[SessionCommandState.pending],
            state=SessionCommandState.obsolete,
            outcome=outcome,
            execution_id=command.target_turn_id,
        )

    async def _session_is_beating(self, *, project_id: UUID, session_id: str) -> bool:
        """Is a runner process keeping this session's row fresh right now?"""
        stream = await self._streams.fetch_header(
            project_id=project_id, session_id=session_id
        )
        if stream is None or stream.updated_at is None:
            return False
        if not (stream.flags and stream.flags.is_alive):
            return False
        updated_at = stream.updated_at
        if updated_at.tzinfo is None:
            updated_at = updated_at.replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - updated_at).total_seconds()
        return age < HEARTBEAT_INTERVAL_SECONDS * 2

    async def settle_abandoned_commands(self, *, now: datetime) -> int:
        max_deliveries = env.agenta.sessions.commands.max_deliveries
        abandoned = await self._dao.expire_claims(
            now=now,
            max_deliveries=max_deliveries,
            pending_before=now
            - timedelta(seconds=env.agenta.sessions.commands.admission_timeout_seconds),
        )
        settled = 0
        for command in abandoned:
            if command.kind in (
                SessionCommandKind.continue_interaction,
                SessionCommandKind.continue_input,
            ):
                if command.claim_count < max_deliveries:
                    await self._deliver(command)
                    continue
                result = await self._settle_exhausted_continuation(command)
                if result:
                    settled += 1
                continue
            beating = await self._session_is_beating(
                project_id=command.project_id,
                session_id=command.session_id,
            )
            if beating and command.claim_count < max_deliveries:
                await self._deliver(command)
                continue

            result = await self.settle(
                command_id=command.id,
                project_id=command.project_id,
                replica_id=None,
                expected_states=[
                    SessionCommandState.pending,
                    SessionCommandState.claimed,
                ],
                state=SessionCommandState.obsolete,
                outcome=SessionCommandOutcome.lost,
                execution_id=command.target_turn_id,
            )
            if result is not None:
                settled += 1
        return settled

    async def _settle_exhausted_continuation(self, command: SessionCommand) -> bool:
        transition = SessionCommandSettle(
            project_id=command.project_id,
            command_id=command.id,
            state=SessionCommandState.obsolete,
            outcome=SessionCommandOutcome.lost,
            expected_states=[SessionCommandState.pending, SessionCommandState.claimed],
        )
        async with self._dao.transaction() as transaction:
            settled = await self._dao.settle_command(
                settle=transition, transaction=transaction
            )
            if settled is None:
                return False
            if self._executions is not None and command.target_turn_id is not None:
                await self._executions.set_state(
                    project_id=command.project_id,
                    session_id=command.session_id,
                    execution_id=command.target_turn_id,
                    state=SessionExecutionState.recoverable,
                    error={
                        "code": "continuation_delivery_exhausted",
                        "message": "Continuation delivery exhausted its automatic retry budget.",
                        "retryable": True,
                    },
                    transaction=transaction,
                )
        return True

    # -- settlement --------------------------------------------------------- #

    async def _server_inputs_held(
        self, *, project_id: UUID, session_id: str, transaction: Any
    ) -> bool:
        """True when a server input waits in the queue and `server_input_waits` holds."""
        if self._streams_dao is None or self._turns is None:
            return False
        if not await self._inputs.has_pending_server_input(
            project_id=project_id,
            session_id=session_id,
            transaction=transaction,
        ):
            return False
        # The rule reads on the turn end's transaction. A read through `engine.session()`
        # in this task would commit that transaction early and drop the input lock, and
        # a read in another task would wait for a second pooled connection while this
        # one is held, which never comes when the pool is full.
        return await server_input_waits(
            streams_dao=self._streams_dao,
            executions_dao=self._executions,
            inputs_dao=self._inputs,
            turns_dao=self._turns,
            cancelled_by_steer=self.cancelled_by_steer,
            project_id=project_id,
            session_id=session_id,
            turns_without_person_limit=env.agenta.sessions.turns_without_person_limit,
            transaction=transaction,
        )

    async def _promote_next_input(
        self,
        *,
        project_id: UUID,
        session_id: str,
        parent_execution_id: str,
        transaction: Any,
        input_id: Optional[UUID] = None,
        only_policy: Optional[str] = None,
    ) -> Optional[InputContinuationAdmission]:
        """Promote one durable input and create its continuation in the same commit."""
        if self._inputs is None or self._executions is None:
            return None

        execution_id = str(uuid4())
        # A turn end promotes the next row on its own, so a server input there obeys the
        # same hold rule as in `enqueue_session_input`. A held row stays `pending`, and
        # a person's queued message behind it still runs. Send now (`input_id`) is a
        # person's choice and is not held.
        messages_only = (
            input_id is None
            and only_policy is None
            and await self._server_inputs_held(
                project_id=project_id,
                session_id=session_id,
                transaction=transaction,
            )
        )
        pending_input = await self._inputs.promote_next(
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
            input_id=input_id,
            only_policy=only_policy,
            transaction=transaction,
            messages_only=messages_only,
        )
        if pending_input is None:
            return None

        await self._executions.create_continuation(
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
            parent_execution_id=parent_execution_id,
            source_interaction_id=None,
            transaction=transaction,
        )
        request = dict(pending_input.content)
        request_meta = dict(request.get("meta") or {})
        request_meta["promoted_input_id"] = str(pending_input.id)
        request["meta"] = request_meta
        command = await self._dao.create_command(
            user_id=pending_input.created_by_id,
            command=SessionCommandCreate(
                project_id=project_id,
                session_id=session_id,
                kind=SessionCommandKind.continue_input,
                target_turn_id=execution_id,
                expected_turn_id=parent_execution_id,
                data={
                    "input_id": str(pending_input.id),
                    "continuation_execution_id": execution_id,
                    "request": request,
                },
                idempotency_key=f"input:{pending_input.id}",
                # Copied as is, also when None: delivery refuses a command without one.
                run_envelope=pending_input.run_envelope,
            ),
            transaction=transaction,
        )
        return InputContinuationAdmission(
            command=command,
            execution_id=execution_id,
        )

    async def settle_execution_lost(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution_id: str,
        settled_at: datetime,
        transaction: Optional[Any] = None,
    ) -> LostExecutionSettlement:
        if self._executions is None:
            return LostExecutionSettlement(settled=True)
        if transaction is None:
            async with self._dao.transaction() as transaction:
                return await self.settle_execution_lost(
                    project_id=project_id,
                    session_id=session_id,
                    execution_id=execution_id,
                    settled_at=settled_at,
                    transaction=transaction,
                )
        execution = await self._executions.fetch_execution(
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
        )
        if (
            execution is not None
            and (
                execution.source_interaction_id is not None
                or (
                    execution.source_interaction_id is None
                    and execution.parent_execution_id is not None
                )
            )
            and execution.terminal_outcome is None
        ):
            recovered = await self._executions.set_state(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
                state=SessionExecutionState.recoverable,
                error={
                    "code": "continuation_execution_lost",
                    "message": "The continuation runner disappeared before completion.",
                    "retryable": True,
                },
                expected_states=[
                    SessionExecutionState.pending_delivery,
                    SessionExecutionState.running,
                ],
            )
            if recovered is not None:
                return LostExecutionSettlement(settled=False)
            # A recoverable continuation deliberately receives no watchdog terminal record.
            # Its next delivery resumes the same logical execution. A concurrent terminal
            # winner likewise already owns the ending, so neither race permits a lost record.
            return LostExecutionSettlement(settled=False)
        # Read under the row lock, so a Stop that commits first is seen.
        locked = await self._executions.lock_for_control(
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
            transaction=transaction,
        )
        result = await self._executions.settle(
            project_id=project_id,
            session_id=session_id,
            execution_id=execution_id,
            terminal_outcome=SessionCommandOutcome.lost.value,
            settled_by="watchdog",
            settled_at=settled_at,
            transaction=transaction,
        )
        admission: Optional[InputContinuationAdmission] = None
        # A Stop leaves the queue parked, as its own settlement does.
        if result.won and locked.state != SessionExecutionState.stopping:
            admission = await self._promote_next_input(
                project_id=project_id,
                session_id=session_id,
                parent_execution_id=execution_id,
                transaction=transaction,
            )
        winner = result.settlement
        return LostExecutionSettlement(
            settled=result.won
            or (
                winner.terminal_outcome == SessionCommandOutcome.lost.value
                and winner.settled_by == "watchdog"
            ),
            admission=admission,
        )

    async def settle_execution_killed(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution_id: str,
    ) -> bool:
        """Settle the execution that ran when a person ended (killed) its session.

        The kill writes no record and hides the turn from the orphan sweep's stream
        queries, so nothing else would settle it when the runner is gone. This settles it
        `stopped` by the watchdog, only when it has no terminal outcome. The sweep's
        third query then writes the missing `done` when no runner `done` exists, and a
        runner `done` that arrives later reads as late output. It does not mark a
        continuation recoverable and does not promote a queued input: the session ended.

        Returns whether this call settled it."""
        if self._executions is None:
            return False
        # `settle` takes the row lock (`lock_for_control`) and writes nothing when the
        # execution already has a terminal outcome.
        async with self._dao.transaction() as transaction:
            result = await self._executions.settle(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
                terminal_outcome=SessionCommandOutcome.stopped.value,
                settled_by=SETTLED_BY_WATCHDOG,
                settled_at=datetime.now(timezone.utc),
                transaction=transaction,
            )
        return result.won

    async def deliver_input_admission(
        self, admission: InputContinuationAdmission
    ) -> None:
        try:
            receipt = await self._deliver(admission.command)
        except Exception as error:  # noqa: BLE001 - the promotion already committed
            log.warning(
                "promoted input delivery failed command=%s: %s",
                admission.command.id,
                error,
            )
            receipt = None
        if receipt is None or receipt.status != "accepted":
            if await self._mark_continuation_recoverable(admission, receipt):
                admission.execution_state = SessionExecutionState.recoverable

    async def settle_execution_ended(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution_id: str,
        terminal_outcome: RunnerEnding = "completed",
    ) -> bool:
        """Reconcile a persisted runner ending before stale ownership is collapsed."""
        if self._executions is None:
            return True
        admission: Optional[InputContinuationAdmission] = None
        async with self._dao.transaction() as transaction:
            result = await self._executions.settle(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
                terminal_outcome=terminal_outcome,
                settled_by="runner",
                transaction=transaction,
                # A Stop can end its turn with an error; its command owns that ending.
                defer_to_stop=terminal_outcome == "failed",
            )
            if result.won:
                admission = await self._promote_next_input(
                    project_id=project_id,
                    session_id=session_id,
                    parent_execution_id=execution_id,
                    transaction=transaction,
                )

        if admission is not None:
            # The terminal record can arrive before the runner's final `is_running=false` beat.
            # Release and fence that ended generation first, or the promoted continuation's
            # first heartbeat sees the old `running` owner and rejects immediate delivery.
            await self._reconcile_stopped_redis(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
            )
            await self.deliver_input_admission(admission)
        # A failed ending deferred to a Stop is reconciled too: the Stop command settles it.
        deferred_to_stop = (
            terminal_outcome == "failed"
            and result.settlement.state == SessionExecutionState.stopping
        )
        return (
            result.won
            or result.settlement.terminal_outcome is not None
            or deferred_to_stop
        )

    async def repair_terminal_redis(self) -> int:
        if self._executions is None:
            return 0
        misses = await self._executions.list_redis_unreconciled(limit=200)
        repaired = 0
        for execution in misses:
            await self._reconcile_stopped_redis(
                project_id=execution.project_id,
                session_id=execution.session_id,
                execution_id=execution.execution_id,
            )
            repaired += 1
        return repaired

    async def _reconcile_stopped_redis(
        self,
        *,
        project_id: UUID,
        session_id: str,
        execution_id: str,
    ) -> None:
        await reconcile_stopped_turn(
            self._lock,
            project_id=str(project_id),
            session_id=session_id,
            turn_id=execution_id,
        )
        await forget_turn_admissions(
            self._lock,
            project_id=str(project_id),
            session_id=session_id,
            turn_ids=[execution_id],
        )
        if self._executions is not None:
            await self._executions.mark_redis_reconciled(
                project_id=project_id,
                session_id=session_id,
                execution_id=execution_id,
            )

    async def report_outcome(
        self,
        *,
        command_id: UUID,
        replica_id: str,
        result: str,
        execution_id: Optional[str],
        execution_state: str,
        error: Optional[str] = None,
    ) -> CommandOutcomeReport:
        """The runner reporting what happened to the execution. Both adapters land here, so
        settlement has one path on every transport."""
        command = await self._dao.fetch_command(command_id=command_id)
        if command is None:
            raise SessionCommandNotFound(command_id=str(command_id))

        if command.kind in (
            SessionCommandKind.continue_interaction,
            SessionCommandKind.continue_input,
        ):
            return await self._report_continuation_outcome(
                command=command,
                replica_id=replica_id,
                result=result,
                execution_id=execution_id,
                execution_state=execution_state,
                error=error,
            )

        outcome = _OUTCOME_BY_EXECUTION_STATE.get(execution_state)
        if outcome is None:
            outcome = SessionCommandOutcome.failed
        state = (
            SessionCommandState.applied
            if result == "applied"
            else SessionCommandState.obsolete
        )
        if error:
            log.warning(
                "session command %s reported a failed cancel for execution=%s: %s",
                command_id,
                execution_id,
                error[:2000],
            )

        settled = await self.settle(
            command_id=command_id,
            project_id=command.project_id,
            replica_id=replica_id,
            # Both, and checked at the moment of the write. Admission inserts `pending`,
            # delivers, and only then writes `claimed` on the runner's behalf, so a runner that
            # aborts fast reports its outcome while the row is still `pending`. Guarding on
            # `claimed` alone refused that report with a conflict and left a correctly stopped
            # execution sitting `claimed` until the sweep called it lost — the user watching
            # "stopping" for the whole sweep window, and a Stop that worked recorded as lost.
            expected_states=[
                SessionCommandState.pending,
                SessionCommandState.claimed,
            ],
            state=state,
            outcome=outcome,
            execution_id=execution_id or command.target_turn_id,
        )
        if settled is None:
            stored = await self._dao.fetch_command(command_id=command_id)
            raise SessionCommandNotClaimable(
                command_id=str(command_id),
                state=stored.state.value if stored else "unknown",
            )
        return CommandOutcomeReport(command=settled, admitted=True)

    async def _report_continuation_outcome(
        self,
        *,
        command: SessionCommand,
        replica_id: str,
        result: str,
        execution_id: Optional[str],
        execution_state: str,
        error: Optional[str],
    ) -> CommandOutcomeReport:
        target = execution_id or command.target_turn_id
        if target is None or target != command.target_turn_id:
            raise SessionCommandNotClaimable(
                command_id=str(command.id), state="execution_mismatch"
            )
        if (
            command.state == SessionCommandState.applied
            and command.outcome == SessionCommandOutcome.started
        ):
            return await self._readmit_recoverable_continuation(
                command=command,
                replica_id=replica_id,
                execution_id=target,
            )
        started = result == "applied" and execution_state == "started"
        settle = SessionCommandSettle(
            project_id=command.project_id,
            command_id=command.id,
            state=(
                SessionCommandState.applied if started else SessionCommandState.obsolete
            ),
            outcome=(
                SessionCommandOutcome.started
                if started
                else SessionCommandOutcome.failed
            ),
            expected_states=[SessionCommandState.pending, SessionCommandState.claimed],
            replica_id=replica_id,
        )
        execution_blocked = False
        async with self._dao.transaction() as transaction:
            execution = await self._executions.lock_for_control(
                project_id=command.project_id,
                session_id=command.session_id,
                execution_id=target,
                transaction=transaction,
            )
            execution_blocked = (
                execution.terminal_outcome is not None
                or execution.state
                not in (
                    SessionExecutionState.pending_delivery,
                    SessionExecutionState.recoverable,
                )
            )
            stored = None
            if not execution_blocked:
                stored = await self._dao.settle_command(
                    settle=settle, transaction=transaction
                )
            if stored is not None:
                transitioned = await self._executions.set_state(
                    project_id=command.project_id,
                    session_id=command.session_id,
                    execution_id=target,
                    state=(
                        SessionExecutionState.running
                        if started
                        else SessionExecutionState.recoverable
                    ),
                    error=(
                        None
                        if started
                        else {
                            "code": "continuation_start_failed",
                            "message": error or "The runner rejected the continuation.",
                            "retryable": True,
                        }
                    ),
                    expected_states=[execution.state],
                    transaction=transaction,
                )
                if transitioned is None:
                    raise RuntimeError(
                        "continuation execution changed while its control lock was held"
                    )
        if execution_blocked:
            return CommandOutcomeReport(command=command, admitted=False)
        if stored is None:
            latest = await self._dao.fetch_command(command_id=command.id)
            if (
                latest is not None
                and latest.state == SessionCommandState.applied
                and latest.outcome == SessionCommandOutcome.started
            ):
                return await self._readmit_recoverable_continuation(
                    command=latest,
                    replica_id=replica_id,
                    execution_id=target,
                )
            raise SessionCommandNotClaimable(
                command_id=str(command.id),
                state=latest.state.value if latest else command.state.value,
            )
        return CommandOutcomeReport(command=stored, admitted=True)

    async def _readmit_recoverable_continuation(
        self,
        *,
        command: SessionCommand,
        replica_id: str,
        execution_id: str,
    ) -> CommandOutcomeReport:
        if command.claimed_by != replica_id or self._executions is None:
            return CommandOutcomeReport(command=command, admitted=False)
        transitioned = await self._executions.set_state(
            project_id=command.project_id,
            session_id=command.session_id,
            execution_id=execution_id,
            state=SessionExecutionState.running,
            error=None,
            expected_states=[SessionExecutionState.recoverable],
        )
        return CommandOutcomeReport(
            command=command,
            admitted=transitioned is not None,
        )

    async def settle(
        self,
        *,
        command_id: UUID,
        project_id: UUID,
        replica_id: Optional[str],
        expected_states: List[SessionCommandState],
        state: SessionCommandState,
        outcome: SessionCommandOutcome,
        execution_id: Optional[str],
    ) -> Optional[SessionCommand]:
        """Settle the command and the execution together, guarded on the command's state.

        The guard is what makes this idempotent: a second report finds a terminal row, changes
        nothing, and the side effects below do not run twice.
        """
        transition = SessionCommandSettle(
            project_id=project_id,
            command_id=command_id,
            state=state,
            outcome=outcome,
            expected_states=expected_states,
            replica_id=replica_id,
        )
        atomic_core_settlement = self._executions is not None
        cancelled_interactions = 0
        input_admission: Optional[InputContinuationAdmission] = None
        if atomic_core_settlement:
            stored_command = await self._dao.fetch_command(command_id=command_id)
            if stored_command is None:
                return None
            terminal = outcome in (
                SessionCommandOutcome.stopped,
                SessionCommandOutcome.not_running,
                SessionCommandOutcome.lost,
            )
            settled_by = (
                "watchdog"
                if outcome == SessionCommandOutcome.lost
                else "runner"
                if terminal
                else None
            )
            try:
                async with self._dao.transaction() as transaction:
                    result = None
                    if execution_id and terminal and settled_by:
                        result = await self._executions.settle(
                            project_id=project_id,
                            session_id=stored_command.session_id,
                            execution_id=execution_id,
                            terminal_outcome=outcome.value,
                            settled_by=settled_by,
                            transaction=transaction,
                        )
                    stored_command = await self._dao.fetch_command(
                        command_id=command_id,
                        project_id=project_id,
                        transaction=transaction,
                    )
                    if stored_command is None:
                        raise _SettlementRejected
                    settled = await self._dao.settle_command(
                        settle=transition,
                        transaction=transaction,
                    )
                    if settled is None:
                        raise _SettlementRejected

                    if execution_id and terminal and settled_by:
                        assert result is not None
                        winner = result.settlement
                        if not result.won and (
                            winner.terminal_outcome != outcome.value
                            or winner.settled_by != settled_by
                        ):
                            raise _SettlementRejected
                        steer_input_id = (settled.data or {}).get("steer_input_id")
                        if (
                            result.won
                            and outcome
                            in (
                                SessionCommandOutcome.stopped,
                                SessionCommandOutcome.not_running,
                            )
                            and isinstance(steer_input_id, str)
                        ):
                            input_admission = await self._promote_next_input(
                                project_id=project_id,
                                session_id=stored_command.session_id,
                                parent_execution_id=execution_id,
                                input_id=UUID(steer_input_id),
                                only_policy="steer",
                                transaction=transaction,
                            )

                    await self._streams.settle_command(
                        project_id=project_id,
                        session_id=stored_command.session_id,
                        turn_id=execution_id,
                        mirror_stopped=outcome == SessionCommandOutcome.stopped,
                        transaction=transaction,
                    )
                    if execution_id and outcome in (
                        SessionCommandOutcome.stopped,
                        SessionCommandOutcome.not_running,
                        SessionCommandOutcome.lost,
                    ):
                        cancelled_interactions = (
                            await self._interactions.cancel_session_pending(
                                project_id=project_id,
                                session_id=stored_command.session_id,
                                only_turn_id=execution_id,
                                transaction=transaction,
                                publish=False,
                            )
                        )
            except _SettlementRejected:
                return None
        else:
            settled = await self._dao.settle_command(settle=transition)
        if settled is None:
            return None

        session_id = settled.session_id
        target = settled.target_turn_id

        if cancelled_interactions:
            await self._interactions.publish_session_pending_cancelled(
                project_id=project_id,
                session_id=session_id,
            )

        if not atomic_core_settlement:
            await self._dao.clear_stopping_turn(
                project_id=project_id,
                session_id=session_id,
                turn_id=target,
            )

        if outcome == SessionCommandOutcome.stopped and target:
            # Order matters. Tombstone first, so a late beat from the stopped execution cannot
            # re-arm the locks it is about to lose; that beat would otherwise find `alive` free
            # and take it straight back under the same turn id.
            await self._reconcile_stopped_redis(
                project_id=project_id,
                session_id=session_id,
                execution_id=target,
            )
            # `alive` is deliberately left to its own time to live, exactly as the end of a
            # normal turn leaves it. Warm resume is the required outcome of Stop, so the session
            # must end up in the state a finished turn leaves it in, not in a torn-down one.

            # Mirror the nest onto the row HERE, because nothing else will. The tombstone
            # above refuses the stopped execution's own final `is_running=false` beat before it
            # can reach the heartbeat's mirror write, and the read model the product polls
            # (`query_streams`) reads Postgres and never Redis. Skipping this leaves the row
            # saying `is_running: true` until the orphan sweep collapses it, so the tab that
            # pressed Stop shows a "running somewhere else" strip over its own session.
            if not atomic_core_settlement:
                await self._streams.mirror_liveness(
                    project_id=project_id,
                    session_id=session_id,
                )

        if outcome in (
            SessionCommandOutcome.stopped,
            SessionCommandOutcome.not_running,
            SessionCommandOutcome.lost,
        ):
            if target and not atomic_core_settlement:
                # An approval card whose execution was stopped is a card whose buttons do
                # nothing. Scoped to this execution, so a newer turn's gates survive.
                await self._interactions.cancel_session_pending(
                    project_id=project_id,
                    session_id=session_id,
                    only_turn_id=target,
                    command_id=command_id,
                )
            await self._streams.publish_session_ended(
                project_id=project_id,
                session_id=session_id,
            )
        if input_admission is not None:
            receipt = await self._deliver(input_admission.command)
            if receipt is None or receipt.status != "accepted":
                await self._mark_continuation_recoverable(input_admission, receipt)
        return settled


def _holds_answer(interaction: SessionInteraction, answer: dict[str, Any]) -> bool:
    """True when the row already holds this answer: `responded` (stored, not yet run)
    or `resolved` (a run consumed it)."""
    return (
        interaction.status
        in (SessionInteractionStatus.responded, SessionInteractionStatus.resolved)
        and interaction.data is not None
        and interaction.data.resolution == answer
    )


async def deliverable_envelope(
    *,
    access: AccessService,
    command: SessionCommand,
) -> RunEnvelope:
    """The envelope a continue_input / continue_interaction command runs under,
    rechecked now: `MissingEnvelope` for a command written before M2, `AccessDenied`
    when the principal may no longer run sessions in the project. Delivery settles
    both terminally (`missing_envelope`, `access_denied`)."""

    if command.run_envelope is None:
        raise MissingEnvelope()
    await access.require(envelope=command.run_envelope, action=Permission.RUN_SESSIONS)
    return command.run_envelope


def _refusal_error(*, refusal: Exception, command: SessionCommand) -> AgentError:
    if isinstance(refusal, AccessDenied):
        envelope = command.run_envelope
        return access_denied_error(
            decision=refusal.decision,
            principal_kind=envelope.authority.principal.kind,
            project_id=command.project_id,
        )
    return missing_envelope_error(
        next_step=(
            "Ask for the approval again."
            if command.kind == SessionCommandKind.continue_interaction
            else "Send the message again."
        )
    )


# The runner names what happened to the EXECUTION; the command's `outcome` column stores it.
_OUTCOME_BY_EXECUTION_STATE = {
    "stopped": SessionCommandOutcome.stopped,
    "not_running": SessionCommandOutcome.not_running,
    "superseded_by_newer_turn": SessionCommandOutcome.superseded_by_newer_turn,
    "failed": SessionCommandOutcome.failed,
}

__all__ = [
    "CancelAdmission",
    "InteractionContinuationAdmission",
    "SessionCommandsService",
]
