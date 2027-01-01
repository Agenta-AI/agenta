from contextlib import AbstractAsyncContextManager
from typing import List, Optional, Tuple
from uuid import UUID, uuid4

from oss.src.core.sessions.coordination.interfaces import SessionCoordinationInterface
from oss.src.core.sessions.coordination.types import (
    SessionHeartbeatGuardLease,
    TurnAdmission,
    TurnBinding,
)
from oss.src.dbs.redis.sessions import locks
from oss.src.dbs.redis.shared.engine import LockEngine

_START_LOCK_TTL_SECONDS = 60

_RELEASE_START_LOCK = """
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end
"""


def _start_lock_key(*, project_id: UUID, lock_id: str) -> str:
    return f"agenta:session-start:{project_id}:{lock_id}"


class RedisSessionCoordination(SessionCoordinationInterface):
    def __init__(self, engine: LockEngine) -> None:
        self._engine = engine

    async def acquire_start_lock(
        self,
        *,
        project_id: UUID,
        lock_id: str,
    ) -> Optional[str]:
        token = uuid4().hex
        acquired = await self._engine.set(
            _start_lock_key(project_id=project_id, lock_id=lock_id),
            token,
            nx=True,
            ex=_START_LOCK_TTL_SECONDS,
        )
        return token if acquired else None

    async def release_start_lock(
        self,
        *,
        project_id: UUID,
        lock_id: str,
        token: str,
    ) -> None:
        await self._engine.eval(
            _RELEASE_START_LOCK,
            1,
            _start_lock_key(project_id=project_id, lock_id=lock_id),
            token,
        )

    async def clock_ms(self) -> int:
        return await locks.redis_time_ms(self._engine)

    def session_heartbeat_guard(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> AbstractAsyncContextManager[SessionHeartbeatGuardLease]:
        return locks.session_heartbeat_guard(
            self._engine,
            project_id=project_id,
            session_id=session_id,
        )

    async def acquire_alive_with_start(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        return await locks.acquire_alive_with_start(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def refresh_alive(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        return await locks.refresh_alive(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def release_alive(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        return await locks.release_alive(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def get_alive_owner(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> Optional[str]:
        return await locks.get_alive_owner(
            self._engine,
            project_id=project_id,
            session_id=session_id,
        )

    async def acquire_running(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> None:
        await locks.acquire_running(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def refresh_running(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        return await locks.refresh_running(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def release_running(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        return await locks.release_running(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def get_running_owner(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> Optional[str]:
        return await locks.get_running_owner(
            self._engine,
            project_id=project_id,
            session_id=session_id,
        )

    async def mark_turn_superseded(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> None:
        await locks.mark_turn_superseded(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def record_turn_start(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
        started_at_ms: Optional[int] = None,
    ) -> int:
        return await locks.record_turn_start(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
            started_at_ms=started_at_ms,
        )

    async def get_turn_start(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[int]:
        return await locks.get_turn_start(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def displace_turns(
        self,
        *,
        project_id: str,
        session_id: str,
        expected_turn_id: Optional[str] = None,
        arrived_at_ms: Optional[int] = None,
        running_only: bool = False,
    ) -> Tuple[bool, Optional[str], List[str]]:
        return await locks.displace_turns(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            expected_turn_id=expected_turn_id,
            arrived_at_ms=arrived_at_ms,
            running_only=running_only,
        )

    async def reconcile_stopped_turn(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> bool:
        return await locks.reconcile_stopped_turn(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def steal_attached(
        self,
        *,
        project_id: str,
        session_id: str,
        watcher_id: str,
    ) -> None:
        await locks.steal_attached(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            watcher_id=watcher_id,
        )

    async def release_attached(
        self,
        *,
        project_id: str,
        session_id: str,
        watcher_id: str,
    ) -> bool:
        return await locks.release_attached(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            watcher_id=watcher_id,
        )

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
        return await locks.bind_turn_for_beat(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
            replica_id=replica_id,
            replica_address=replica_address,
            admitted=admitted,
        )

    async def get_turn_binding(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[TurnBinding]:
        return await locks.get_turn_binding(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def get_routable_turn_binding(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[TurnBinding]:
        return await locks.get_routable_turn_binding(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def get_turn_admission(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_id: str,
    ) -> Optional[TurnAdmission]:
        return await locks.get_turn_admission(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_id=turn_id,
        )

    async def forget_turn_admissions(
        self,
        *,
        project_id: str,
        session_id: str,
        turn_ids: List[str],
    ) -> None:
        await locks.forget_turn_admissions(
            self._engine,
            project_id=project_id,
            session_id=session_id,
            turn_ids=turn_ids,
        )

    async def get_session_liveness(
        self,
        *,
        project_id: str,
        session_id: str,
    ) -> dict:
        return await locks.get_session_liveness(
            self._engine,
            project_id=project_id,
            session_id=session_id,
        )
