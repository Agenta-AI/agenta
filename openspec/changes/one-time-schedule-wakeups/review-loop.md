<!-- review-loop: design=95b5902066d2 lenses=simplify,naming -->

**Review loop result** for design hash `95b5902066d2` (repo commit `ccd139d98513f3605fcb4aec85df31dfabbaf160`), 3 rounds.

| Lens | Final rating |
| --- | --- |
| Simplify | Low (round 3) |
| Naming | Medium in round 3, all findings fixed after it |

**Fixed:**
- The delivery result and the schedule change are written in one transaction.
- Retries stop one hour after the first attempt, and then the schedule is paused.
- The wake-up message is built once. Retries reuse the stored queue input, so the queue key never sees different content.
- The tool is named `set_wakeup`. The limit errors are `session_wakeup_limit_reached` and `project_wakeup_limit_reached`. The time arguments are `run_in` and `run_at`.
- Schedules are "deleted (soft delete)". "Archived" is used only for sessions. "Purged" is used only for the hard delete of hidden schedules.
- One check, `_schedule_is_wakeup()`, decides whether a schedule is a wake-up.
- `create_schedule_if_absent` returns visible schedules too.
- The round 3 naming findings were fixed after the last round and were not reviewed again.

**Left on purpose:**
- The wake-up target check follows the `send_session_message` rule for configured agents. Mahmoud decided this on 2026-12-05.
