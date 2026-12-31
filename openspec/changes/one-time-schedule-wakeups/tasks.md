# Tasks

Base: `release/v0.133.2`. Parentheses name the spec requirement or the design decision. Sections 1 and 2 run in order. After section 1, sections 3 and 4 can run in parallel with section 2.

## 1. API: schedule data, queue kind, limits

- [x] 1.1 Add `PendingInputKind.wakeup` (`core/sessions/inputs/dtos.py`). Check each reader of `kind` (the records service, `is_sent_by_person`, `_queued_from_caller`): a `wakeup` row counts as a server input and is not sent by a person. (D10)
- [x] 1.2 Add `TriggerScheduleSetBy {agent_id, agent_name}` and `TriggerScheduleSessionInput.set_by`, with a validator: `set_by` is present exactly when `kind` is `wakeup`. The public routes already refuse any `session_input`, so `set_by` needs no new refusal. (D9, D17)
- [x] 1.3 Add `wakeups_max_per_session` (default 20) and `wakeups_max_per_project` (default 500) to `TriggersConfig` in `utils/env.py`. (D5; Scheduled wake-up limits)
- [x] 1.4 DAO: `count_scheduled_wakeups(project_id, session_id=None)`, counting active, not deleted rows that match `_schedule_is_wakeup()`. Add that predicate next to `_schedule_is_hidden()` (`data.session_input.kind = 'wakeup'`), and one matching Python check in `core/triggers`. (D5)
- [x] 1.5 DAO: let `create_hidden_schedule` take the flags as given, and rename it to `create_schedule_if_absent`, in the DAO and in its interface (`core/triggers/interfaces.py`). Remove the hidden-only filter (`_schedule_is_hidden()`) from its read after the insert, so it returns visible schedules too. Update its one caller. (D13)
- [x] 1.6 DAO: `query_schedules` filters `run_at IS NULL`; the comment calls these recurring schedules. (D8; Public lists return only recurring schedules)
- [x] 1.7 Service: `TriggersService.create_wakeup(...)`: build `TriggerScheduleData` (event key `wakeup`, `run_at`, `session_id`, `session_input` with kind `wakeup`, `content` without `references`, `set_by`), normalize the time, store the run envelope with origin `schedule`, insert visible. (D6, D7, D9)
- [x] 1.8 Service: `set_schedule_active(is_active=True)` refuses a schedule with `run_at`, with the text "A one-time schedule cannot be resumed. Set a new one." (D15)
- [x] 1.9 DAO: `complete_wakeup_fire(...)` writes the delivery outcome and the schedule change (soft delete or pause) in one transaction. (D7)
- [x] 1.10 DAO and service: rename `_HIDDEN_SCHEDULE_FIRE_WINDOW` to `_ONE_TIME_SCHEDULE_FIRE_WINDOW` and fix its comment. Add `pause_stale_wakeup_schedules` beside `purge_stale_hidden_schedules`: each schedule that matches `_schedule_is_wakeup()` and whose first delivery is older than the window gets a final failed delivery status and is paused, in one transaction. Call it in the stale pass of `_refresh_one_time_schedules`. Hidden schedules are purged as today. (D16)

## 2. API: dispatcher and tool handler

- [x] 2.1 Dispatcher: give `TriggerDispatcher` the session streams DAO. In `_fire_into_session`, for a wake-up schedule (the Python check of `_schedule_is_wakeup()`): read the target row including archived; when it is missing, ended or archived, write 404 "The target session is gone."; otherwise look up the input by the key `ag:schedule:<event id>`. When none exists, add `references` from the row with `keyed_references` and put the prefix line in front of the message text. When one exists, send its stored content unchanged, so a retry keeps the same fingerprint and the same "sent at" time. Put the prefix builder in `core/triggers` as a pure function. (D2, D3, D9; Fire into the target session; Prefix line)
- [x] 2.2 Dispatcher: after the outcome, a hidden schedule is purged as today. For a wake-up schedule (the same check), call `complete_wakeup_fire`: soft delete (as its creator) after `202 dispatched`, pause after any other non-retryable status. A retryable 500 writes only the delivery and keeps the schedule active. (D7, D16; Schedule after the fire)
- [x] 2.3 Handler: `set_wakeup` in `core/tools/session_writes.py`, with the `send_session_message` target check, except that the calling session is allowed and the turn-origin rule is skipped. Read the calling agent's name from its workflow row. (D1, D11; Target session check at create)
- [x] 2.4 Handler: parse `run_in` and `run_at`; answer `wakeup_time_invalid` with a `next_step`. (D12; Time arguments)
- [x] 2.5 Handler: derive the schedule id from the project, the calling session, the calling execution and the tool call id. Read it first; when it exists, answer the first result. Otherwise check both limits (`session_wakeup_limit_reached` or `project_wakeup_limit_reached`, each with `details.limit`), then create. The result adds "Cancel it with `remove_schedule` and this `schedule_id`." (D13, D5)
- [x] 2.6 Register the handler in `PLATFORM_TOOL_HANDLERS` with `needs_session_caller` and `needs_session_writes`, beside the other session writes.

## 3. SDK (parallel with section 2)

- [x] 3.1 `op_catalog.py`: the `set_wakeup` op in handler mode, beside `_SESSION_WRITE_OPS`, with the `tool_call_id` binding, a closed input schema (`run_in`, `run_at`, `text` up to 8000 characters, `session_id`), and `read_only=False`. The description ends with "Cancel it with `remove_schedule` and this `schedule_id`." Add the handler ref to `_HANDLER_CALL_REFS`. The description says: the text is the instruction for your next turn, so write what to check and what to do, with every name and link it needs; the tool does not pause this turn; set one wake-up for the time the answer is likely ready, and never poll with a chain of short wake-ups. (Agent sets a wake-up)
- [x] 3.2 `tools/models.py`: add `set_wakeup` to `AGENTA_TOOLS`, not to `DEFAULT_AGENTA_TOOLS`. (D14)
- [x] 3.3 `platform_instructions.py`: no separate wake-up paragraph (the rules live in the tool description). Change the line "Cron, timers, and waiting in the background. Use a trigger in your configuration." to also name `set_wakeup` when the run has it. (Platform instructions)

## 4. Web (parallel with section 2)

- [x] 4.1 Add `set_wakeup` to `SHIPPED_TOOL_NAMES` (`web/packages/agenta-shared/src/shippedTools.ts`); the SDK parity test checks it.
- [x] 4.2 Add the tool's name and description to the build kit descriptors and the chat tool display ("Set a wake-up for 16:12"), with i18n strings.
- [x] 4.3 Regenerate the API client so `PendingInputKind` has `wakeup`. Check that the queue dock shows a `wakeup` row as a read-only server input that the person can remove.
- [x] 4.4 Run `pnpm lint-fix` in `web`.

## 5. Tests

API unit tests use the existing fakes in `api/oss/tests/pytest/unit/triggers/`. Postgres tests follow `test_triggers_one_time_due_postgres.py`. 5.1 to 5.8 can run in parallel once sections 1 and 2 exist.

- [x] 5.1 Tick fires once and deletes the schedule: a due wake-up is enqueued once, the delivery reads `202 dispatched`, and the schedule has `deleted_at` set in the same transaction as the delivery.
- [x] 5.2 Busy session queues: with a running turn, the input is stored `pending` with kind `wakeup` and promoted when the turn ends.
- [x] 5.3 Gone target fails and pauses: missing, ended and archived targets each give a 404 delivery, nothing queued, and `is_active` false.
- [x] 5.4 Duplicate tick does not fire twice: two dispatches with the same event id give one claim and one queued input.
- [x] 5.5 RBAC revoked between create and fire: revoke `RUN_SESSIONS` after create; the idle fire gives a 403 delivery and a paused schedule.
- [x] 5.6 Limits enforced: the 21st wake-up for one session answers `session_wakeup_limit_reached` and the 501st for one project answers `project_wakeup_limit_reached`; a paused wake-up does not count; an env override applies.
- [x] 5.7 `run_in` parsing: `1m`, `90m`, `2h`, `30d` accepted; `0m`, `30s`, `31d`, `1h30m`, `2 h`, both `run_in` and `run_at`, neither, and a past `run_at` refused.
- [x] 5.8 Prefix and references: the delivered content starts with the prefix line, keeps the message text, and carries the target row's references, also for a target that runs another agent.
- [x] 5.9 Hold rule: after 20 turns without a person, a fired wake-up stays `pending` until a person's message.
- [x] 5.10 Public lists return only recurring schedules; read and delete by id still work; resume of a paused wake-up is refused.
- [x] 5.11 Retry window: repeated 500s keep the schedule active for one hour from the first delivery, then the stale pass pauses it with a final failed delivery; a wake-up fired three hours late still gets its first attempt; a crash between delivery and schedule writes cannot happen (one transaction); an input stored before a failure in the workflow dispatch is sent again with the same content in a later minute, and the fire succeeds without a 400.
- [x] 5.12 Handler: a retried call returns the first `schedule_id`; a configured agent targeting a session outside its agent rule gets `agent_not_allowed`; the calling session is accepted.
- [x] 5.13 SDK: the op is in the catalog with a closed schema; the platform instructions name `set_wakeup` once, only with the tool, and have no separate wake-up paragraph.
- [x] 5.14 Run `ruff format` and `ruff check --fix` in `api` and `sdks/python`, then `py-run-tests` in both.

## 6. Follow-ups from review

- [x] 6.1 Stale pass: complete, not pause, a wake-up whose delivery is still claimed and whose input the session queue holds under `ag:schedule:<event id>` (`complete_delivered_stale_wakeups`, called before `pause_stale_wakeup_schedules`). (D16, "Schedule after the fire")
- [x] 6.2 Prefix line: `set_by.agent_name` comes from the workflow, or from the static catalog for an agent without a workflow row (the Builder). It is empty only when neither has a name, and the line then reads `[Scheduled wake-up, set at ..., sent at ...]`. No id is shown. (D3, D9, "Prefix line")
- [x] 6.3 A private agent's wake-up into its own channel session is admitted: a `schedule` run of a channel binding in that binding's own channel session is checked as the binding's channel turn for the agent rule (`agent_check_context`), at the admission and at the run credential's `run_agent_id` claim. The drive rule (D2 of the sharing design) reads the same three conditions, with the run credential's `run_session_id` claim as the session, so the woken turn signs the owner's private drives as the channel turn does. One method, `SharingService.is_own_channel_schedule_run`, holds the conditions for both rules. Every other case keeps its answer. (Risks, "Fire into the target session")
