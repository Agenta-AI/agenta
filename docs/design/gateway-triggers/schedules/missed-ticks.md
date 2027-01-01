# Scheduled agents after sleep

Keep the server rule for a future personal installation. Skip missed recurring
runs. Submit eligible overdue one-time jobs at the next successful refresh,
subject to the existing batch limit. A laptop that only connects to a remote
server can sleep without stopping that server's clock.

## What happens on wake

A tick is a request to check schedules. Suppose the last tick was at 09:59 UTC.
The machine sleeps until 12:00. An hourly report missed 10:00 and 11:00.
A one-time reminder was due at 10:30.

| Recurring policy | Extra reports on wake | Cost |
| --- | --- | --- |
| Skip | None | The user loses the missed reports. |
| Coalesce | One for 11:00 | The latest report may already be stale. It can run alongside the next report. |
| Replay at most two | 10:00 and 11:00 | Both can spend money or repeat external actions. Longer gaps still lose work. |

Skip preserves today's behavior. Both alternatives need a reliable record of
which minutes were checked and which schedules were active during the gap.
Changing the shared rule requires a separate core triggers decision.

At 12:00 the API checks recurring expressions for 11:59, the last complete
minute. It also checks one-time jobs through 12:00, including the reminder.
At 12:01 the hourly report for 12:00 qualifies. If the reminder has no delivery
record yet, the API can submit it again with the same event ID derived from
the schedule ID and original due time. A retryable failure can qualify again.
The database selects the oldest eligible jobs first. A completed delivery
excludes the reminder. Submission alone does not prove execution.

A one-time job that never ran does not expire just because the machine slept.
The retry window starts at the first attempt. After an hour, cleanup removes
hidden schedules (internal timers) and pauses failed wake-up schedules
(reminders that resume a session). It completes a wake-up if the session
already received its input.

## Clock and delivery boundaries

Server cron calls the maintenance route. A future local timer should request
the same refresh once on startup or wake and then each minute. Stop requesting
ticks on shutdown. Leave accepted work to the durable job system. On restart
read stored schedules and deliveries again. Never replay an in-memory list.

The API claims the current UTC minute in Redis for 120 seconds. A duplicate
claim returns `skipped`. A failed refresh keeps its claim. If Redis cannot
confirm a claim, the API stops before matching. A recurring run that was matched
and saved before the queue failed is not a missed tick. A later refresh submits
it again with the same event ID. The core service matches
recurring expressions inside the active window and limits one-time eligibility
to the earlier of the tick and the server clock. The timer never evaluates
expressions or submits jobs directly.

A forward jump skips intervening minutes and can make a job due if the server
clock is wrong. After a backward jump and claim expiry, a recorded delivery
can still suppress a duplicate recurring event. The dispatcher's database
claim protects against competing submissions. UTC schedules stay fixed when
the display zone changes. In New York an hourly job crosses from 01:00 to
03:00 in March and sees two distinct 01:00 hours in November.

## Proposed local status and permissions

Show where the schedule runs, the last successful check, the next scheduled
time with its zone, and the last delivery result. Show the unchecked interval
after a gap and explain that recurring runs were skipped. Do not infer a
missed count from the current schedule. Show overdue one-time work as pending
until delivery evidence is available. Distinguish a failed check from a failed
run and a paused schedule.

While disconnected from the internet, keep checking if the local services
are available. Report unavailable remote dependencies separately. Reconnecting
does not replay missed ticks. It can submit saved recurring runs that the queue
has not accepted. If the local services are stopped, show the
last known state and mark it stale until refresh succeeds.

Before running work, check the stored identity against current permissions.
Never substitute the signed-in desktop user. Refuse work if the identity is
missing or no longer allowed. A refusal pauses an ordinary trigger. For a
hidden timer, the dispatcher removes the schedule and delivery after a
terminal outcome. Do not promise visible history for hidden timers.
Wake must not resume a paused job.

## Evidence and limits

From `api`, run
`python -m pytest -n0 oss/tests/pytest/unit/triggers/test_schedule_clock.py`.
The tests send HTTP requests through FastAPI and the production matcher.
They control both clock reads, recreate the router and service, and inspect
submission IDs. They simulate storage, lock expiry and the queue. The separate
`test_triggers_one_time_due_postgres.py` checks delivery eligibility in PostgreSQL.
The tests do not suspend a device, restart a broker or verify a desktop UI.
