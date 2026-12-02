from typing import Optional


class SessionStartError(Exception):
    pass


class SessionStartNotDurable(SessionStartError):
    def __init__(self):
        super().__init__(
            "The initial session start was not durably recorded. Retry with the same request key."
        )


class SessionStartRejected(SessionStartNotDurable):
    """The agent service answered the first turn with a failure before any agent work (a
    stamped non-2xx answer, see `WorkflowDetachedStartRejected`), so the turn did not start.
    `failure_code` is the service's failure class (for example `agent_needs_setup`).
    `session_id` names the session row the start wrote. A `SessionStartNotDurable`, so a
    caller that does not read it keeps treating it as one."""

    def __init__(
        self,
        *,
        session_id: str,
        failure_code: Optional[str] = None,
        failure_details: Optional[dict] = None,
    ):
        super().__init__()
        self.session_id = session_id
        self.failure_code = failure_code
        self.failure_details = failure_details
