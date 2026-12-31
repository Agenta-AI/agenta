## ADDED Requirements

### Requirement: Agent sets a wake-up
The `set_wakeup` tool SHALL store one active, visible, one-time schedule that sends `text` into the target session at the given time, and SHALL answer `schedule_id`, `session_id`, `run_at` and a `note` with the line "Cancel it with `remove_schedule` and this `schedule_id`." A retried call with the same tool call id SHALL create no second schedule and SHALL answer the first result, even when its time has passed.

#### Scenario: Wake-up in the calling session
- **WHEN** an agent in session S calls `set_wakeup` with `run_in: "2h"` and a `text`, and no `session_id`
- **THEN** one schedule exists with `data.session_id` S, `data.session_input.kind` `wakeup`, and `run_at` two hours from now, rounded up to the minute

#### Scenario: Retried call
- **WHEN** the runner sends the same call twice with the same tool call id
- **THEN** one schedule exists, and both calls answer the same `schedule_id`

#### Scenario: Retried call after the time passed
- **WHEN** the runner sends a call with `run_at` again with the same tool call id, after that `run_at` passed
- **THEN** the call answers the first result, not `wakeup_time_invalid`

### Requirement: Time arguments
The tool SHALL take exactly one of `run_in` and `run_at`. `run_in` SHALL be a whole number with one unit `m`, `h` or `d`, from 1 minute to 30 days. `run_at` SHALL be an ISO 8601 time with an offset, after now and at most 30 days ahead. Any other value SHALL answer `wakeup_time_invalid` with a `next_step` that shows a valid example.

#### Scenario: Valid duration
- **WHEN** the call sends `run_in: "90m"`
- **THEN** `run_at` is 90 minutes after the server's time, rounded up to the minute

#### Scenario: Both arguments
- **WHEN** the call sends `run_in: "1h"` and `run_at`
- **THEN** the call answers `wakeup_time_invalid` and no schedule is stored

#### Scenario: Unit too small
- **WHEN** the call sends `run_in: "30s"`
- **THEN** the call answers `wakeup_time_invalid`

#### Scenario: Time in the past
- **WHEN** the call sends an `run_at` that is before now
- **THEN** the call answers `wakeup_time_invalid`

### Requirement: Target session check at create
The tool SHALL accept as target the calling session, or another session of the project that passes the `send_session_message` target check (the run authority has `VIEW_SESSIONS` and `RUN_SESSIONS`, and a configured agent's agent rule). A missing, ended or archived target SHALL answer `session_not_found`.

#### Scenario: Another session the person may run
- **WHEN** the agent targets a session of its own agent that the person may run
- **THEN** the schedule is stored with that `session_id`

#### Scenario: Session the person may only read
- **WHEN** the run authority has `VIEW_SESSIONS` but not `RUN_SESSIONS` on the target
- **THEN** the call answers `session_not_writable` and no schedule is stored

#### Scenario: Archived target
- **WHEN** the target session is archived
- **THEN** the call answers `session_not_found`

### Requirement: Scheduled wake-up limits
The server SHALL refuse a new wake-up with `session_wakeup_limit_reached` when the target session already has `env.triggers.wakeups_max_per_session` (default 20) scheduled wake-ups, and with `project_wakeup_limit_reached` when the project has `env.triggers.wakeups_max_per_project` (default 500). Each code SHALL carry `details.limit`. A scheduled wake-up is active and not deleted. The limit is best effort (design D5).

#### Scenario: Session limit
- **WHEN** session S has 20 scheduled wake-ups and an agent sets one more for S
- **THEN** the call answers `session_wakeup_limit_reached` with `details.limit` 20

#### Scenario: Project limit
- **WHEN** the project has 500 scheduled wake-ups across its sessions
- **THEN** a new wake-up answers `project_wakeup_limit_reached` with `details.limit` 500

#### Scenario: Paused wake-ups do not count
- **WHEN** session S has 20 paused wake-ups and none scheduled
- **THEN** a new wake-up for S is stored

#### Scenario: Calls at the same moment
- **WHEN** session S has 19 scheduled wake-ups and N calls set a wake-up for S at the same moment
- **THEN** each call can pass the count, which runs before the insert without a lock, so S can have up to 19 + N scheduled wake-ups

#### Scenario: Limit from the environment
- **WHEN** `AGENTA_TRIGGERS_WAKEUPS_MAX_PER_SESSION` is 2 and S has 2 scheduled wake-ups
- **THEN** a third wake-up for S answers `session_wakeup_limit_reached`

### Requirement: Fire into the target session
At the first tick with `run_at` at or before now, the server SHALL read the target session row and, when no wake-up input exists yet for the event, build the request with the agent references from that row; it SHALL put the new or stored request into the session's input queue as kind `wakeup`, with the stored run envelope. `RUN_SESSIONS` and `RUN_WORKFLOWS` SHALL be checked again when the turn starts.

#### Scenario: Private agent in its own channel session
- **WHEN** a private agent set a wake-up from its channel session, and the wake-up fires into that same session
- **THEN** the agent check reads the run as the channel binding's own channel turn, and the turn starts (or waits in the queue and starts at promotion) with the private agent

#### Scenario: Schedule run outside the binding's own channel session
- **WHEN** a `schedule` run of a channel binding targets another binding's channel session, or a session that no channel names and that no schedule of the binding started, or a `schedule` run of another principal that is not the agent's human owner targets the channel session
- **THEN** the checks give the same answer as before: the private agent is refused, and so are the owner's private drives

#### Scenario: Owner's private drive in its own channel session
- **WHEN** the woken turn of a private agent in its own channel session signs a private drive of the agent's owner that the agent lists
- **THEN** the drive rule reads the run as the channel binding's own channel turn, and the drive is signed, as on the channel turn

#### Scenario: Idle session
- **WHEN** a wake-up fires and session S runs no turn
- **THEN** a turn starts in S with S's own agent and the full history

#### Scenario: Busy session
- **WHEN** a wake-up fires while S runs a turn
- **THEN** the message waits in S's queue and runs when that turn ends

#### Scenario: Other agent's session
- **WHEN** agent X set a wake-up for session T, which runs agent Y
- **THEN** the turn in T runs agent Y

#### Scenario: Server down at the fire time
- **WHEN** the server was down at `run_at` and starts again later
- **THEN** the first tick after the restart fires the wake-up

### Requirement: Prefix line
The delivered message SHALL start with one line that names the agent that set the wake-up, the time it was set, and the time it was sent, in UTC, followed by the message text unchanged. The name SHALL come from the agent's workflow, or from the static catalog for an agent without a workflow row. When neither has a name, the line SHALL name no agent; it SHALL never show an agent id. The message SHALL be built once, when the wake-up input is first stored; a retry SHALL reuse the stored content.

#### Scenario: Prefix
- **WHEN** agent "Release helper" set a wake-up at 14:12 UTC and it is sent at 16:12 UTC on 2026-12-05
- **THEN** the message starts with `[Scheduled wake-up from agent "Release helper", set at 2026-12-05 14:12 UTC, sent at 2026-12-05 16:12 UTC]`

#### Scenario: Prefix of a static catalog agent
- **WHEN** the Builder, which has no workflow row, set a wake-up at 14:12 UTC and it is sent at 16:12 UTC on 2026-12-05
- **THEN** the message starts with `[Scheduled wake-up from agent "Builder", set at 2026-12-05 14:12 UTC, sent at 2026-12-05 16:12 UTC]`

#### Scenario: Prefix of an agent without a name
- **WHEN** an agent whose id has no workflow row in the project and no static catalog entry set a wake-up at 14:12 UTC and it is sent at 16:12 UTC on 2026-12-05
- **THEN** the message starts with `[Scheduled wake-up, set at 2026-12-05 14:12 UTC, sent at 2026-12-05 16:12 UTC]`

### Requirement: A wake-up fires once
The server SHALL admit at most one message for each wake-up, using the event id `<schedule id>:<run_at>`, the delivery claim, and the queue key `ag:schedule:<event id>`.

#### Scenario: Duplicate tick
- **WHEN** two ticks queue the same due wake-up before either fire ends
- **THEN** one delivery is claimed and one message is queued

### Requirement: Schedule after the fire
After the message is queued or started, the server SHALL delete the wake-up schedule (soft delete). After a failure that is not retryable, it SHALL pause it and record the error on the delivery. The delivery outcome and the schedule change SHALL be one transaction. A retryable failure SHALL fire again on later ticks for one hour from the first attempt, then pause.

#### Scenario: Admitted fire
- **WHEN** a wake-up's message is queued or started
- **THEN** the delivery reads `202 dispatched` and the schedule has `deleted_at` set, in the same transaction

#### Scenario: Target session gone
- **WHEN** a wake-up fires and its target session is missing, ended or archived
- **THEN** nothing is queued, the delivery reads 404 with "The target session is gone.", and the schedule is paused

#### Scenario: Access lost before the fire
- **WHEN** the person behind the wake-up lost `RUN_SESSIONS` on the target before an idle fire
- **THEN** nothing runs, the delivery reads 403 with the access error, and the schedule is paused

#### Scenario: Retryable error
- **WHEN** the fire fails with a server error
- **THEN** the delivery reads 500, the schedule stays active, and the next tick fires it again

#### Scenario: Input stored, dispatch failed
- **WHEN** the wake-up input was stored, the workflow dispatch failed with a server error, and a later tick fires the wake-up again
- **THEN** the dispatcher sends the stored content unchanged, the fire succeeds, and the "sent at" time is the time the wake-up input was first stored

#### Scenario: Server error for more than one hour
- **WHEN** a wake-up's first fire attempt was more than one hour ago and every attempt failed with a server error
- **THEN** the delivery records the failure, the schedule is paused, and no further fire happens

#### Scenario: Late first attempt after downtime
- **WHEN** the server was down for three hours past `run_at` and starts again
- **THEN** the wake-up gets its first attempt, because the window counts from the first attempt, not from `run_at`

### Requirement: A stored wake-up input counts as delivered
When a fire stored the wake-up input in the target session's queue and stopped before it wrote its outcome, the stale pass SHALL complete the fire as admitted: the delivery reads `202 dispatched` and the schedule is deleted (soft delete), in one transaction. It SHALL NOT pause it, also when the completion fails; a later tick SHALL complete it.

#### Scenario: Worker stopped after the input was stored
- **WHEN** a fire stored the wake-up input in the session queue (key `ag:schedule:<event id>`), the worker stopped before the outcome was written, and the delivery is still claimed one hour after the first attempt
- **THEN** the stale pass sets the delivery to `202 dispatched` and deletes the schedule (soft delete), in one transaction, and does not pause it

### Requirement: Wake-ups wait for a person after a run of agent turns
A queued input of kind `wakeup` SHALL follow the hold rule for server inputs: it SHALL wait in the queue when no person sent any of the session's last `turns_without_person_limit` turns, or when a person stopped the latest turn.

#### Scenario: Loop of wake-ups
- **WHEN** an agent re-arms a wake-up from each woken turn, and no person sent the last 20 turns
- **THEN** the next wake-up waits in the queue until the person sends a message

### Requirement: Public lists return only recurring schedules
The public schedule list and query routes SHALL return only recurring (cron) schedules. The read, delete and delivery routes SHALL keep working for a wake-up by id. Resuming a paused one-time schedule SHALL be refused with the text "A one-time schedule cannot be resumed. Set a new one."

#### Scenario: Automations list
- **WHEN** a project has recurring schedules and scheduled wake-ups, and `/m` lists the automations
- **THEN** the response holds only the recurring schedules, and the list shows them

#### Scenario: Cancel by id
- **WHEN** the agent calls `remove_schedule` with a scheduled wake-up's `schedule_id`, and the run authority has `EDIT_TRIGGERS`
- **THEN** the wake-up schedule is deleted (soft delete) and does not fire

#### Scenario: Cancel without EDIT_TRIGGERS
- **WHEN** the run authority has `RUN_SESSIONS` but not `EDIT_TRIGGERS`, and the agent calls `remove_schedule` with a wake-up's `schedule_id`
- **THEN** the call is refused and the wake-up stays; after it fires, the person can remove it from the session queue only while it is still pending (a busy session, or the hold rule)

#### Scenario: Resume a failed wake-up
- **WHEN** a person or `resume_schedule` resumes a paused wake-up
- **THEN** the route refuses it with "A one-time schedule cannot be resumed. Set a new one.", and the schedule stays paused

### Requirement: Platform instructions
When a run has the `set_wakeup` tool, its platform instructions SHALL name the tool once, in the line about cron and timers. The usage rules (the `text` stands alone, the tool does not pause the turn, no chain of short wake-ups) SHALL appear only in the tool description.

#### Scenario: Tool present
- **WHEN** an agent's `agenta_tools` entry lists `set_wakeup`
- **THEN** the cron and timers line names `set_wakeup`, and no other part of the platform instructions repeats its usage rules

#### Scenario: Tool absent
- **WHEN** the agent does not have the tool
- **THEN** the platform instructions do not name `set_wakeup`

### Requirement: A wake-up is hidden from callers who may not read its session
A wake-up schedule holds text from its target session. The schedule routes that read or change one schedule by id (fetch, edit, delete, stop and start) SHALL answer 404 "Trigger schedule not found" when the target session is one the caller may not read (`VIEW_SESSIONS`).

#### Scenario: Private session
- **WHEN** a project member with `VIEW_TRIGGERS` fetches a wake-up schedule whose target session is private to another person
- **THEN** the route answers 404, and the response holds no text of the wake-up

#### Scenario: Member who may read the session
- **WHEN** a person who may read the target session fetches the wake-up schedule
- **THEN** the route returns the schedule
