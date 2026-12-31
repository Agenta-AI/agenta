# Design: one-time agent wake-ups

## Context

Terms used in this document:

- **Trigger schedule** (or "schedule"): a row in `trigger_schedules`. The server fires it on a clock and records each fire as a **delivery** row in `trigger_deliveries`.
- **Tick**: the job that runs once a minute and fires the schedules that are due.
- **Session input queue**: the `session_inputs` table. It holds a message for a session while that session runs a turn. When the turn ends, the server starts the next queued message (it "promotes" the row).
- **Run envelope**: the stored authority a run uses: the principal (the person, API key or channel installation whose rights apply), the sender, and the run origin.
- **Wake-up**: what this change adds. A one-time schedule that sends one message into one session. The **wake-up schedule** is the row in `trigger_schedules`; the **wake-up input** is the row it puts into `session_inputs` at fire time. A **scheduled wake-up** is a wake-up schedule that is active and not deleted: it has not been delivered yet. "Pending" in this document means only the input state `pending` of `session_inputs`.
- **Purged** (for a hidden schedule): hard deleted with its deliveries, as `purge_hidden_schedule` does. "Remove" in this document means only the agent tool `remove_schedule` (a soft delete through the public delete route) and the queue state `removed` of `session_inputs`.
- **Is a wake-up**: a schedule is a wake-up schedule exactly when `data.session_input.kind` is `wakeup`. One DAO predicate, `_schedule_is_wakeup()` next to `_schedule_is_hidden()`, and one matching Python check in `core/triggers` decide it. The count, the dispatcher, the post-fire step and the stale pass all use them.
- **Deleted** (for a schedule): soft deleted, `deleted_at` set, as `delete_schedule` does. "Archived" in this document means only a session's `archived_at`.

Code read on branch `release/v0.133.2`. Today:

**One-time schedules exist, for server code only.**

- `TriggerScheduleData` already has `run_at`, `session_id` and `session_input`, with validators for "exactly one of `schedule` and `run_at`" and "`session_input` exactly when `session_id`" (`api/oss/src/core/triggers/dtos.py:341-397`). `session_input` is `{kind, content}`, where `content` is the invoke request for the session (`dtos.py:332-338`).
- `run_at` is a real column with a partial index, not a key in `data` (`api/oss/src/dbs/postgres/triggers/dbas.py:64-66`, `dbes.py:83-85`). The stored authority is the `run_envelope` column (`dbas.py:68-71`). Both migrations exist (`oss000000065_add_trigger_schedules_run_at.py`, `oss000000066_add_trigger_schedules_run_envelope.py`).
- The public create and edit routes refuse `run_at`, `session_id`, `session_input` and `flags.is_hidden` (`api/oss/src/apis/fastapi/triggers/router.py:157-176`). The public create route also needs `EDIT_TRIGGERS` (`router.py:1376`).
- `TriggersService.create_session_schedule` creates a hidden one-time schedule that sends an input into an existing session (`api/oss/src/core/triggers/service.py:1968-2031`). It requires the request in `content` to name its agent. The only caller is `schedule_still_running`, the "child still runs" update (`api/oss/src/core/tools/session_writes.py:1186-1278`).
- `_normalize_timing` skips the cron checks for `run_at` (the 15-minute floor in `_validate_schedule`, `service.py:1733`) and rounds `run_at` up to the whole minute in UTC (`service.py:1838-1853`).

**The tick fires one-time schedules late rather than never.**

- `refresh_schedules` fires cron schedules, then calls `_refresh_one_time_schedules` (`service.py:2100-2192`, `2221-2299`).
- The one-time pass fires every active schedule with `run_at` at or before the tick time, so a `run_at` of 15:49 fires at the 15:49 tick. The cron pass instead checks the minute that just ended (the tick time minus the interval) with `croniter.match`; `refresh_schedules` adds the interval back before the one-time pass. The event id is `<schedule id>:<run_at in ISO form>`. The DAO leaves out a schedule that already has a delivery for that event id, unless the delivery is retryable (`api/oss/src/dbs/postgres/triggers/dao.py:1221-1272`). At most `env.triggers.one_time_schedules_max_per_tick` fire per tick (`api/oss/src/utils/env.py:2488-2496`).
- A hidden schedule whose first fire attempt is more than one hour old is purged (`service.py:97-99`, `dao.py:1369-1407`).

**The dispatcher already sends a schedule's input into an existing session.**

- `dispatch_schedule` checks `is_active`, checks the dedup, and calls `_fire_into_session` when `data.session_id` is set (`api/oss/src/tasks/asyncio/triggers/dispatcher.py:257-304`).
- `_fire_into_session` claims the delivery atomically (`claim_schedule_delivery`, `dao.py:1409`), then calls `SessionStartsService.enqueue_session_input` with the stored kind and content, the key `ag:schedule:<event id>`, the stored run envelope and the boundary `trigger_dispatch` (`dispatcher.py:306-440`).
- It maps outcomes to delivery statuses: missing session 404, access refused 403, bad input 400, agent needs setup "skipped", other errors 500 and retried (`dispatcher.py:384-422`). A hidden schedule is then purged with its delivery (`dispatcher.py:435-440`). A visible session schedule does not exist today, so no code deletes or pauses one.

**The session input queue and its checks.**

- `enqueue_session_input` writes a row with the policy `queue`. It runs the input at once when the session is idle and queues it when a turn runs (`api/oss/src/core/sessions/starts/service.py:507-680`). It raises `SessionStreamNotFound` only when no row exists; it reads the row including archived and ended sessions (`starts/service.py:578-585`).
- Every start and every queue promotion goes through `RunAdmission`. It checks `RUN_SESSIONS` for the run's principal on the session and `RUN_WORKFLOWS` on the agent that the request names (`api/oss/src/core/sharing/admission.py:1-11`, `242-330`). A queued row is admitted again at promotion with the boundary `queued_dispatch` (`api/oss/src/core/sessions/commands/delivery.py:21-38`). This is the existing fire-time permission check: no new code is needed for it.
- A server input (any `kind` other than `message`) waits in the queue when a person ended the session, when a person stopped its latest turn, or when no person sent any of its last `turns_without_person_limit` turns (default 20) (`api/oss/src/core/sessions/executions/senders.py:131-195`, `starts/service.py:604-627`, `env.py:829-834`). `PendingInputKind` has `message` and `child_update` (`api/oss/src/core/sessions/inputs/dtos.py:12-18`). The `kind` column is a string (`api/oss/src/dbs/postgres/sessions/inputs/dbes.py:31`).
- Chat channels use the same queue (`SessionQueue.admit`, key `channels:<trigger id>`, `api/oss/src/tasks/asyncio/channels/inbox.py:1105-1124`).

**Session rows.**

- `SessionStream.references` names what the session runs. It is "filled once, from the first beat that knows" (`api/oss/src/core/sessions/streams/dtos.py:95-98`). `archived_at` marks an archived session; `deleted_at` (from `Lifecycle`) marks an ended one (`dtos.py:99-100`). `get_by_session_id` leaves out ended rows but returns archived ones (`api/oss/src/dbs/postgres/sessions/streams/dao.py:388-404`).

**Sending into another session today.**

- `send_session_message` is the agent tool that sends a message now. Its target check is `message_target`: a session of this project that the run authority may see (`VIEW_SESSIONS`) and run (`RUN_SESSIONS`), not the calling session itself (`session_writes.py:802-855`). For a configured agent (any agent but the Builder), the target must also run the agent's own agent, or an agent its configuration allows it to start (`session_writes.py:1773-1790`).
- It builds the request content as `{session_id, references: keyed_references(target.references), data: {inputs: {messages: [{role: "user", content: text}]}}}` (`session_writes.py:1826-1840`). So it already takes the agent references from the target session row.
- Session write ops are handler-mode platform ops: the server reads the calling session and agent from the run credential (`SessionCaller`, `api/oss/src/core/tools/platform_handlers.py:1258-1267`), and the op binds only `tool_call_id` (`sdks/python/agenta/sdk/agents/platform/op_catalog.py:2957-2996`).
- An agent gets an Agenta tool only when its `agenta_tools` entry lists it (`sdks/python/agenta/sdk/agents/tools/models.py:318-374`).

**The `/m` Automations list.**

- The web parser for a schedule requires `data.schedule` as a string (`web/packages/agenta-entities/src/gatewayTrigger/core/types.ts:393-397`). `queryTriggerSchedules` parses the whole response and falls back to an empty list when parsing fails (`web/packages/agenta-entities/src/gatewayTrigger/api/api.ts:441-455`). So one schedule with no cron expression in the list response would empty the whole Automations list and the agent's "upcoming triggers" view.

## Goals / Non-Goals

**Goals**

- An agent sets a one-time wake-up with one tool call, by duration or by time.
- The message lands in the chosen session, and that session's agent answers with its full history.
- Nothing runs while the wake-up waits.
- The wake-up fires once, also after a server restart.
- A failed wake-up leaves a record and does not retry forever.
- Runaway use is bounded.

**Non-Goals**

- A badge or a `meta` field that marks the message as a wake-up in the UI (decision 3 puts it in a later change).
- A list of scheduled wake-ups on the session screen.
- A tool to list or edit wake-ups. The agent cancels one with the existing `remove_schedule` tool and the `schedule_id` from the result.
- Recurring wake-ups. Cron schedules already cover them.
- A wake-up that starts a new session. Cron schedules already do that.

## Decisions

### D1. Which sessions a wake-up may target (decided by Mahmoud)

Problem: an agent may want to leave work in its own conversation or in another one.

| Option | Trade-off |
| --- | --- |
| A. Only sessions of the same agent | Simple to reason about. The agent cannot hand work to another agent's conversation. |
| **B. Any session of the project** | One agent can leave work for another. An agent can write a prompt into a conversation it did not take part in. |

Choice: **B**. What it needs:

- At create time, the server checks that the target session exists in the project and that the run authority has `RUN_SESSIONS` on it.
- At fire time, `RUN_SESSIONS` is checked again. The existing `RunAdmission` does this on every start and every queue promotion, so the dispatcher adds nothing for it.
- The dispatcher reads the agent references from the target session row at fire time, so the message runs that session's own agent.
- The prefix line names the agent that set the wake-up.

See D11 for one rule from today's code that narrows B for configured agents. Mahmoud confirmed it.

### D2. What happens when the target session is gone at fire time (decided by Mahmoud)

| Option | Trade-off |
| --- | --- |
| **A. Fail the delivery, pause the schedule, record the error** | The failure is visible. Nothing runs. |
| B. Fall back to a new session | The agent wakes without its history and can do the wrong thing without anyone noticing. |

Choice: **A**. "Gone" means no row, an ended row (`deleted_at` set), or an archived row (`archived_at` set). The dispatcher checks this itself, because `enqueue_session_input` accepts ended and archived rows. The delivery gets status 404 and the error "The target session is gone."

### D3. How the conversation shows that a message came from a wake-up (decided by Mahmoud)

| Option | Trade-off |
| --- | --- |
| **A. A text prefix line** | The model and the person both see it. No UI work. |
| B. A `meta` field and a UI badge | Cleaner, but needs a frontend change. |

Choice: **A now, B later.** The line is:

```text
[Scheduled wake-up from agent "Release helper", set at 2026-12-05 14:12 UTC, sent at 2026-12-05 16:12 UTC]
Check if PR 8901 merged. If yes, post the release note draft here.
```

When the agent that set the wake-up has no name (no workflow row and no static catalog entry), the line names no agent and never shows its id:

```text
[Scheduled wake-up, set at 2026-12-05 14:12 UTC, sent at 2026-12-05 16:12 UTC]
```

"Set at" is the schedule's `created_at`. "Sent at" is the time the wake-up input is first stored in the session queue. A retry does not change it (see D9).

### D4. What happens when the server was down at the fire time (decided by Mahmoud)

| Option | Trade-off |
| --- | --- |
| **A. Fire late, on the first tick after restart** | The reminder arrives. The prefix shows the real time. |
| B. Skip when more than a few minutes late (Hermes does this) | No surprise late message, but the reminder is lost. |

Choice: **A**. The existing one-time pass already fires every schedule with `run_at` at or before the tick. The "sent at" time in the prefix tells the agent that it is late. OpenClaw also runs late jobs.

### D5. Limits (decided by Mahmoud)

Choice: at most **20 scheduled wake-ups for each target session and 500 for each project**. Two settings in `TriggersConfig`: `wakeups_max_per_session` (`AGENTA_TRIGGERS_WAKEUPS_MAX_PER_SESSION`) and `wakeups_max_per_project` (`AGENTA_TRIGGERS_WAKEUPS_MAX_PER_PROJECT`). A scheduled wake-up is a wake-up schedule that is active and not deleted. A paused (failed) wake-up does not count.

The count runs before the insert, without a lock. Calls at the same moment can pass the check together, and each one adds a wake-up, so N concurrent calls can go up to N - 1 over the limit. This is acceptable for a guard against runaway use.

### D6. Reuse the existing one-time session schedule

Problem: the design page proposed two new fields, `run_at` and `target_session_id`. Both already exist in the code as `data.run_at` and `data.session_id`.

| Option | Trade-off |
| --- | --- |
| New fields as on the design page | A second name for each concept; two destinations to validate. |
| **Reuse `run_at`, `session_id` and `session_input`** | No new destination field and no migration. The tick, the dedup, the delivery claim and the dispatcher branch already work. |

Choice: **reuse**. The wake-up adds only what is new: the input kind `wakeup` (D10) and the `set_by` block (D9).

### D7. A visible schedule, not a hidden one

Problem: the existing session schedules are hidden (`flags.is_hidden`). A hidden schedule is purged with its delivery after the fire, and the public routes cannot read it. Decision 2 needs the paused schedule and its delivery error to stay.

| Option | Trade-off |
| --- | --- |
| Hidden, and change the removal for wake-ups | Needs a third lifecycle inside the hidden rules (keep some hidden rows, skip the one-hour removal). No route can show the error. |
| **Visible (`is_hidden: false`)** | The existing soft delete (`delete_schedule`), the read by id, the delivery query and `remove_schedule` all work. The public lists need one filter (D8). |

Choice: **visible**. The rule in the dispatcher becomes: a hidden session schedule is purged after the fire, as today; a wake-up schedule (`_schedule_is_wakeup()`) is deleted (soft delete) after an admitted fire and paused after a failed fire. Every wake-up schedule is visible, and the public routes refuse `session_id`, so no other visible session schedule exists.

A wake-up holds text from its target session, and that session can be private. So the routes that read or change one schedule by id answer 404 when the caller may not read the target session (`VIEW_SESSIONS`), the same answer as for an unknown id. Deliveries hold no wake-up text, so the delivery routes need no such check.

The delivery outcome and the schedule change (delete or pause) are written in one database transaction, by one DAO function (`complete_wakeup_fire`). If they were two commits, a crash between them would leave an active schedule that holds a limit slot, and nothing would repair it.

### D8. Keep one-time schedules out of the public lists

Problem: a visible wake-up would appear in `GET /triggers/schedules/` and `POST /triggers/schedules/query`. The `/m` parser requires a cron string, so the whole Automations list would turn empty (see Context).

| Option | Trade-off |
| --- | --- |
| Make the web parser accept a missing cron, and filter wake-ups out in `/m` | Three web files change. Every other client (SDK users, older web builds) still gets rows without a cron. |
| Show wake-ups in the Automations list as one-time rows | New UI. Out of scope (the design puts UI later). |
| **The list routes return only recurring (cron) schedules (`run_at IS NULL`)** | One filter in `TriggersDAO.query_schedules`. No client changes. The public routes cannot create one-time schedules, so the lists keep showing what users create. A wake-up is still readable by id, removable by id, and its deliveries are queryable. |

Choice: **filter in the list query**. The filter and its comment use the word "recurring", as `fetch_active_recurring_schedules_with_project` does. The agent cannot list its scheduled wake-ups; it keeps the `schedule_id` from the tool result. A list is a later change.

### D9. Build the message at fire time, and store who set it

Problem: D1 wants the references read at fire time, and D4 wants the fire time in the prefix. So the message cannot be built in full at create time. The prefix also needs the name of the agent that set the wake-up.

| Option | Trade-off |
| --- | --- |
| Build the whole request at create time (as `schedule_still_running` does) | No dispatcher change, but the prefix cannot show the fire time and the references come from create time. |
| Store the agent's name in the schedule's `name` or `meta` | No new field, but a free-text label would drive the message text. |
| **Store `session_input.set_by = {agent_id, agent_name}`; store `content` without `references`; build the rest at fire** | One small typed block. The dispatcher reads the target row once, for the gone check (D2) and for the references. |

Choice: **the last option**. `content` holds `{session_id, data: {inputs: {messages: [{role: "user", content: <message>}]}}}`. At fire time the dispatcher adds `references` from the target row (the same `keyed_references` call as `send_session_message`) and puts the prefix line in front of the message text. `agent_name` is a copy taken at create time, so a renamed or deleted agent still reads as it was named when it set the wake-up. It is the workflow's name (or slug). A static catalog agent such as the Builder has no workflow row, so its name comes from the static catalog. It is empty only when neither source has a name; the prefix line then names no agent (D3).

Session references are filled once, so reading them at fire time gives the same value as at create time in nearly all cases. The difference is that the fire time read also covers a target session whose references were not yet filled at create time.

The message is built once. The queue accepts a repeated key only with the same content: `SessionInputsService.admit` raises `SessionInputIdempotencyConflict` for the same key with a different fingerprint (`api/oss/src/core/sessions/inputs/service.py:215-229`). A retry that built a new "sent at" line would turn a retryable failure (input stored, turn not yet dispatched) into a terminal 400. So the dispatcher first looks up the input by the key `ag:schedule:<event id>`. When no input exists, it reads the target row and builds the content. When one exists, it sends that input's stored content (prefix and references) through the existing retry path of `enqueue_session_input`. The gone check (D2) still runs on every attempt.

### D10. A new queued-input kind, `wakeup`

Problem: an agent can set a new wake-up from inside a woken turn. A loop of one-minute wake-ups would run 1440 turns a day, which also gets around the 15-minute floor of cron schedules. The limits on scheduled wake-ups do not stop a loop that keeps one wake-up scheduled at a time.

| Option | Trade-off |
| --- | --- |
| `kind: message` | No new value. No guard against a loop. The person can edit the queued text, as their own message. |
| `kind: child_update` | Wrong meaning; the transcript would read it as a child session's update. |
| **`kind: wakeup`** | The existing hold rule for server inputs applies: after 20 turns in a row that no person sent, a wake-up waits until the person's next message. It also waits when the person stopped the latest turn. `/m` already shows any kind other than `message` as a read-only row that the person can remove. One enum value, a text column, and a regenerated client enum. |

Choice: **`wakeup`**. The same value in the schedule's `session_input.kind` is the one test for "is a wake-up" (`_schedule_is_wakeup()`); the dispatcher uses it to build the message (D9). A validator ties `set_by` to this kind: `set_by` is present exactly when `kind` is `wakeup`.

### D11. The target check is the `send_session_message` check, with the calling session allowed

Problem: decision 1 allows any session of the project. Today's `send_session_message` adds a rule for configured agents: the target must run the agent's own agent or an agent it may start. If the wake-up skipped that rule, an agent could reach a session one minute later that it may not reach now.

| Option | Trade-off |
| --- | --- |
| `RUN_SESSIONS` only | Matches the decision text. Opens a way around the send rule. |
| **The same check as `send_session_message`** | One rule for "an agent writes into a session", now or later. The Builder, and any session that runs the agent's own agent, are not affected. |

Choice: **the same check**, with two differences. The calling session itself is a valid target (it is the default). The rule that a turn may not message the session that sent its message does not apply, because a later wake-up does not compete with the automatic reply. Mahmoud confirmed this narrowing on 2026-12-05.

### D12. The server parses `run_in` and checks `run_at`

Problem: the model should never compute a timestamp.

| Option | Trade-off |
| --- | --- |
| Parse `run_in` in the SDK or the runner | The runner clock and the server clock can differ. Two places to change the format. |
| **Parse `run_in` in the API handler** | One place. The server clock sets `run_at`. |

Rules:

- Exactly one of `run_in` and `run_at`.
- `run_in`: a whole number and one unit, `m`, `h` or `d` (pattern `^[1-9][0-9]{0,4}[mhd]$`). From 1 minute to 30 days.
- `run_at`: an ISO 8601 time with a time zone offset (`Z` or `+02:00`). After now, and at most 30 days ahead.
- The existing `_normalize_timing` rounds `run_at` up to the whole minute.
- A wrong value answers `wakeup_time_invalid` with a `next_step` that shows a valid example.

The names `run_in` and `run_at` match the stored and returned field `run_at`, and `run_in` avoids `in`, a Python keyword.

The 30-day bound is a constant, not a setting. It stops a typo such as the year 2062 from holding a limit slot for years.

### D13. One schedule per tool call

Problem: a retried tool call must not create a second wake-up.

Choice: the schedule id is derived from the project, the calling session, the calling execution and the `tool_call_id`, like `send_key` (`session_writes.py:1472`). The handler reads that id first. When the row exists, it returns the first result and skips the time check and the limit check, so a retry after `run_at` still answers the first result. When it does not, it checks the limits and inserts with "do nothing on conflict", as `create_hidden_schedule` does (`dao.py:1295-1339`). That DAO function is renamed `create_schedule_if_absent`, which says what it does. It takes the flags as given instead of forcing `is_hidden`, and its read after the insert drops the hidden-only filter (`_schedule_is_hidden()`), so it also returns a visible schedule.

### D14. The tool is off by default

| Option | Trade-off |
| --- | --- |
| On for every agent | Every agent can set wake-ups without the author's choice. |
| **Off; the author or the Builder turns it on in `agenta_tools`** | The same as `create_schedule` and the session tools (design D12 of the session tools). |

Choice: **off by default**. It is added to `AGENTA_TOOLS`, not to `DEFAULT_AGENTA_TOOLS`.

### D15. A one-time schedule cannot be resumed

Problem: a paused wake-up already has a non-retryable delivery, so the tick would never fire it again. Resuming it would only make it count toward the limits forever.

Choice: `set_schedule_active(is_active=True)` refuses a schedule with `run_at` (`TriggerScheduleInvalid`, "A one-time schedule cannot be resumed. Set a new one."). The text says "resumed" because the agent reads it after a `resume_schedule` call. Pausing stays allowed.

### D16. A retryable failure fires again, for one hour

Problem: a 500 (for example the queue store is down) leaves a retryable delivery. A visible wake-up is not covered by the one-hour removal of hidden schedules. Without a bound, a persistent server error would fire it every minute forever and hold a limit slot.

| Option | Trade-off |
| --- | --- |
| No cap | A late reminder still arrives after a long outage, but a broken wake-up never stops. |
| A window from `run_at` | Simple, but a server that was down past the window would never try once. |
| **A window from the first fire attempt** | Every wake-up gets at least one attempt after a restart (D4). A broken one stops. |

Choice: **one hour from the first fire attempt**, the same window as hidden schedules. The constant `_HIDDEN_SCHEDULE_FIRE_WINDOW` is renamed `_ONE_TIME_SCHEDULE_FIRE_WINDOW`, and its comment says that it bounds the retries of every one-time schedule: a hidden one is purged after it, a wake-up is paused. The window is measured from the `created_at` of the wake-up's first delivery row. Inside the window, the schedule stays active and the next tick fires it again with the same event id, so the dedup and the delivery claim still allow only one admitted fire. The stale pass in `_refresh_one_time_schedules` purges stale hidden schedules as today (`purge_stale_hidden_schedules`). A new DAO function beside it, `pause_stale_wakeup_schedules`, handles each stale wake-up schedule: it writes the final delivery status (500, "The wake-up failed for one hour and was paused.") and pauses the schedule, in one transaction.

A fire can store the wake-up input and then stop (the worker is killed) before `complete_wakeup_fire` writes its outcome. The delivery then stays `102 claimed`, and no tick re-claims it, but the message is in the session queue. So the stale pass first calls `complete_delivered_stale_wakeups`: for each active wake-up whose stale delivery is still claimed and whose input exists in `session_inputs` with the key `ag:schedule:<event id>`, it sets the delivery to `202 dispatched` and soft deletes the schedule, in one transaction, as an admitted fire does. `pause_stale_wakeup_schedules` leaves out every wake-up in that state, so a completion that fails or reaches its row limit leaves the wake-up active and claimed for a later tick; it is never paused. The completion takes only a delivery whose last claim is also older than the window (a retry re-claims the row and sets `updated_at`), so a fire that still runs is never completed under it. It locks the schedule row, then sets the delivery to dispatched only while it is still claimed by that same old claim (the same `updated_at` condition, checked again on the locked row), and deletes the schedule only when that update matched: a fire that wrote its own outcome meanwhile (for example a 500 that a later tick retries) keeps it. A delivery that failed with 500 keeps the pause: its fire saw the error.

### D17. Interface fields by role

Each new or reused field, classified by what it is, who sets it, and when it changes.

| Field | Role | Owner | Changes | Notes |
| --- | --- | --- | --- | --- |
| Tool `run_in` | input (when) | model | per call | Relative time; the server turns it into `run_at`. |
| Tool `run_at` | input (when) | model | per call | Absolute time, for "at 9:00 tomorrow". Exactly one of `run_in` and `run_at`. |
| Tool `text` | input (data) | model | per call | The instruction for the next turn. 1 to 8000 characters. Same name as in `start_session` and `send_session_message`. |
| Tool `session_id` | routing | model, default from the run credential | per call | Same name and schema as in `send_session_message`. |
| Tool `tool_call_id` | context (idempotency) | runner binding `$ctx.tool.call_id` | per call | Hidden from the model, as in the other session writes. |
| `data.run_at` | config (timing) | server | per schedule | Existing column. |
| `data.session_id` | routing | server | per schedule | Existing. The target session. |
| `data.session_input.kind` | protocol context | server | per schedule | `wakeup`. Also the queued row's kind. |
| `data.session_input.content` | input (data) | server, from `text` | per schedule | The request without `references`. |
| `data.session_input.set_by.agent_id` | metadata (provenance) | server, from the run credential | per schedule | Stable identity for a later badge. |
| `data.session_input.set_by.agent_name` | metadata (provenance) | server, copied at create | per schedule | Shown in the prefix line. |
| `data.event_key` | metadata (label) | server | per schedule | `wakeup`. Recorded on each delivery. |
| `flags.is_hidden` | policy (visibility) | server | per schedule | `false`. |
| `run_envelope` | credentials (stored authority) | server, from the calling run | per schedule | Authority and sender of the calling turn; origin `schedule`. |
| `env.triggers.wakeups_max_per_session`, `wakeups_max_per_project` | config | operator | per deployment | Defaults 20 and 500 scheduled wake-ups. |

`set_by` sits under `session_input` because it describes the input's author, next to the input's kind and content. `set_by` is not called `sender`, because `RunEnvelope.sender` already means the person or external key a run acts for.

The tool result is `{"schedule_id": ..., "session_id": ..., "run_at": ..., "note": ...}`. Refusals use the agent error envelope (`code`, `message`, `retryable`, `next_step`, `details`): the existing `session_not_found`, `session_not_writable` and `agent_not_allowed`, and three new codes: `wakeup_time_invalid`, `session_wakeup_limit_reached` and `project_wakeup_limit_reached`. None is retryable. Each limit code has `details.limit`, like `child_session_limit_reached` in `session_writes.py`. The op description and the result (`note`) both say: "Cancel it with `remove_schedule` and this `schedule_id`."

## Risks / Trade-offs

- **A wake-up from another agent is a prompt the receiving agent did not ask for.** Decision 1 accepts this. The prefix line names the agent. The run authority is still checked twice.
- **The hold rule can delay a wake-up.** After 20 turns in a row without a person, or after the person pressed Stop, a wake-up waits for the person's next message. This is the intended guard, but an agent that works alone overnight will stop after 20 turns.
- **A `schedule` run of a channel binding in its own channel session is checked as the binding's channel turn.** The agent rule (A2) lets a private agent's channel binding run the agent only on its own channel turn (origin `installation`). A wake-up runs with origin `schedule`, so without more its fire was refused with 403. The rule now reads the run as the binding's channel turn only when all three hold: the origin is `schedule`, the principal is a channel binding, and the target session is that binding's own channel session. One function, `agent_check_context` in `core/sharing/admission.py`, decides it for the admission (run start, queue promotion, heartbeat) and for the run credential's `run_agent_id` claim. The session check is unchanged. The existing "still running" schedule into the same session passes too. The rule does not check who set the wake-up: a child agent's wake-up into its parent channel session also passes, and it runs the parent session's own agent with the binding's authority. Mahmoud accepted this (option A of issue 8926). The owner's private drive rule (D2 of the sharing design) reads the same three conditions, with the run credential's `run_session_id` claim as the session: the woken turn signs the private drives that its agent lists, as the channel turn does. One method, `SharingService.is_own_channel_schedule_run`, holds the three conditions for both rules. Since AGE-4817 a session that the binding's own schedule started counts as the binding's own session too (see "The channel exception" in the drive sharing design).
- **A queued wake-up that loses access at promotion.** When the session is busy at fire time, the delivery reads "dispatched" and the schedule is deleted. If access is lost before the turn ends, the queue promotion refuses the row, as for any queued message. The delivery does not show that later refusal.
- **Cancel needs `EDIT_TRIGGERS`.** `remove_schedule` uses the public delete route. A person with `RUN_SESSIONS` but without `EDIT_TRIGGERS` can set a wake-up through the agent but cannot cancel it through the agent. They can remove it from the session queue only after it fires, while it is still pending: when the session is busy, or when the hold rule keeps it waiting. A wake-up that starts at once cannot be removed.
- **Deliveries of wake-ups are visible to the public delivery query** while their schedules are left out of the lists. A screen that lists all deliveries and looks up each schedule finds no row for them. The `/m` screens query deliveries for one automation at a time, so they are not affected.
- **Revision.** The message runs the references stored on the session row, which can include the revision of the session's first turn. `send_session_message` has the same behavior today.

## Migration

No database migration. `run_at` and `run_envelope` are existing columns, and every new field is a key inside the JSON `data` column or a new value in the text column `session_inputs.kind`.

Rollout order inside one release:

1. The API change (enum value, DTO validator, dispatcher, list filter, handler) ships first or together with the SDK. An API without the handler answers the op as unknown.
2. The SDK op and the platform instructions paragraph.
3. The web shipped tool name and labels, and the regenerated client enum.

Rollback: an older API cannot read a schedule whose `session_input.kind` is `wakeup`, because its enum lacks that value. The one-time pass would then fail to map its batch of due schedules. So before an API rollback, delete every scheduled wake-up with one statement: set `deleted_at` on the rows of `trigger_schedules` where `data->'session_input'->>'kind' = 'wakeup'` and `deleted_at IS NULL`. An older API also cannot read a row of `session_inputs` with kind `wakeup` (`mappings.py:32` builds the enum from the text). In the same step, set the pending ones to the state `removed`, and set `kind` to `message` on every row with kind `wakeup`.
