from contextlib import AbstractAsyncContextManager
from typing import List, Optional, Protocol, Tuple, runtime_checkable

from oss.src.core.sessions.coordination.types import (
    SessionHeartbeatGuardLease,
    TurnAdmission,
    TurnBinding,
)


@runtime_checkable
class SessionCoordinationInterface(Protocol):
    """Ownership of a session's turn, watcher and start locks.

    Project and session identify the resource. An operation documented as one step must stay
    atomic in every implementation, because a separate read and write could remove the claim
    of a newer turn. The services decide when to retry, authorize, admit and promote work.
    """

    async def acquire_start_lock(
        self,
        *,
        project_id: str,
        lock_id: str,
    ) -> Optional[str]:
        """Try once to take a start lock. Return its token or None if held.

        lock_id scopes an execution start, a session input or a calling session's child work.
        """
        ...

    async def release_start_lock(
        self,
        *,
        project_id: str,
        lock_id: str,
        token: str,
    ) -> None:
        """Release a start lock only if `token` still holds it."""
        ...

    async def clock_ms(self) -> int:
        """The shared coordination clock in epoch milliseconds."""
        ...

    def session_heartbeat_guard(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> AbstractAsyncContextManager[SessionHeartbeatGuardLease]:
        """Serialize ownership changes of one session while the context is open.

        Raises TimeoutError when another holder keeps the guard for too long."""
        ...

    async def acquire_alive_with_start(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        """Claim the session for this turn and record its start in one step. False if held."""
        ...

    async def refresh_alive(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        """Renew the session claim only if this turn still holds it."""
        ...

    async def release_alive(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        """Release the session claim only if this turn still holds it."""
        ...

    async def get_alive_owner(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> Optional[str]:
        """The turn that holds the session, or None."""
        ...

    async def acquire_running(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> None:
        """Mark this turn as executing. Replaces any previous executing turn."""
        ...

    async def refresh_running(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        """Renew the executing mark only if this turn still holds it."""
        ...

    async def release_running(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        """Clear the executing mark only if this turn still holds it."""
        ...

    async def get_running_owner(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> Optional[str]:
        """The turn that executes now, or None."""
        ...

    async def mark_turn_superseded(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> None:
        """Record that this turn was displaced, so its later heartbeats are refused."""
        ...

    async def record_turn_start(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> int:
        """Record the first start of this turn and return the stored start."""
        ...

    async def get_turn_start(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[int]:
        """The start of this turn in epoch milliseconds. None means unknown, never old."""
        ...

    async def displace_turns(
        self,
        *,
        project_id: str,
        session_id: str,
        expected_turn_id: Optional[str] = None,
        arrived_at_ms: Optional[int] = None,
        running_only: bool = False,
    ) -> Tuple[bool, Optional[str], List[str]]:
        """Check, supersede and clear the current turns in one step.

        Returns whether the request was accepted, the turn that caused a refusal, and the
        displaced turns."""
        ...

    async def reconcile_stopped_turn(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        """Supersede a stopped turn and clear the executing mark only if that turn holds it."""
        ...

    async def steal_attached(
        self,
        *,
        project_id: str,
        session_id: str,
        watcher_id: str,
    ) -> None:
        """Attach this watcher and tell the previous watcher that it was replaced."""
        ...

    async def release_attached(
        self,
        *,
        project_id: str,
        session_id: str,
        watcher_id: str,
    ) -> bool:
        """Detach this watcher only if it is still attached. Never cancels the run."""
        ...

    async def bind_turn_for_beat(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
        replica_id: str,
        replica_address: str,
        admitted: Optional[TurnAdmission] = None,
    ) -> Optional[Tuple[TurnBinding, bool]]:
        """Bind a turn to its first replica and record the admission in one step.

        Returns the stored binding and whether this call wrote it, or None when the turn was
        superseded. The admission is recorded only when this replica holds the binding."""
        ...

    async def get_turn_binding(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[TurnBinding]:
        """The runner pod that holds this turn, or None."""
        ...

    async def get_routable_turn_binding(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[TurnBinding]:
        """The binding when it has an address, else None. A failed read returns None."""
        ...

    async def get_turn_admission(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[TurnAdmission]:
        """Read and renew the admission of the executing turn.

        None, also on a failed read, means that the caller must run the full check."""
        ...

    async def forget_turn_admissions(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_ids: List[str],
    ) -> None:
        """Delete the admissions of these turns. A failed delete is logged, not raised."""
        ...

    async def get_session_liveness(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> dict[str, bool]:
        """Whether the session is `alive`, `running` and `attached`."""
        ...
