import re
from dataclasses import dataclass
from typing import NamedTuple, Optional

from oss.src.core.access.dtos import PrincipalRef
from oss.src.utils.env import env

# Keep the session ID rules, heartbeat interval and limit in sync with services/runner/src/sessions/contract.ts and redis_contract.json.
HEARTBEAT_INTERVAL_SECONDS: int = env.sessions.heartbeat_interval_seconds

# Per replica. A request over the limit gets HTTP 429.
CONCURRENCY_LIMIT: int = env.sessions.concurrency_limit

WATCH_LIFECYCLE_RUNNING = "running"
WATCH_LIFECYCLE_ENDED = "ended"

# The length cap and the character allowlist guard against path and key injection.
SESSION_ID_MAX_LEN: int = 128
SESSION_ID_PATTERN: str = r"^[a-zA-Z0-9_\-]{1,128}$"


def validate_session_id(session_id: str) -> bool:
    """Return True if session_id matches the contract's allowlist pattern."""
    if not session_id or len(session_id) > SESSION_ID_MAX_LEN:
        return False
    return bool(re.match(SESSION_ID_PATTERN, session_id))


class TurnBinding(NamedTuple):
    """The runner pod that holds a turn.

    `replica_id` is the pod's identity. `replica_address` is the URL that reaches that pod, or
    empty when the pod reported none or could not prove it is runner infrastructure; empty means
    "use the Service URL".
    """

    replica_id: str
    replica_address: str


@dataclass(frozen=True)
class TurnAdmission:
    """Who a turn's checked heartbeat admitted: the principal and the signed run origin
    it ran with. A shortcut counts only for the same principal AND origin, so a person's
    server run (origin subscription, child, evaluation) never opens its turn to the same
    person's browser or web run."""

    principal: PrincipalRef
    origin: Optional[str] = None

    def admits(self, *, principal: PrincipalRef, origin: Optional[object]) -> bool:
        value = getattr(origin, "value", origin)
        return (
            self.origin is not None
            and self.principal == principal
            and self.origin == (str(value) if value is not None else None)
        )


class SessionHeartbeatGuardLost(RuntimeError):
    pass


@dataclass
class SessionHeartbeatGuardLease:
    session_id: str
    lost: bool = False

    def ensure_held(self) -> None:
        if self.lost:
            raise SessionHeartbeatGuardLost(
                f"heartbeat guard lease was lost for session {self.session_id}"
            )
