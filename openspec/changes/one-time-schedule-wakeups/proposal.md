# One-time agent wake-ups

## Why

An agent often has to come back to a task later. For example: "check in two hours whether PR 8901 merged, and if it did, post the release note draft here". Today the agent has two poor choices:

- It can create a trigger schedule with `create_schedule`. A trigger schedule is a stored row with a cron expression; the server fires it on a clock. Each fire starts a new session, so the woken agent does not see the conversation that created the schedule. The row also stays behind after its one useful fire.
- It can wait inside its turn. This keeps a sandbox running, and the wait ends when the turn's time limit ends.

Most of the parts for a better path already exist in the code. A schedule can fire once at a fixed time (`data.run_at`). A schedule can send an input into an existing session (`data.session_id` and `data.session_input`). The session input queue holds a message while the session runs a turn, and runs it when the turn ends. Only server code uses these parts today: the "child still runs" update that `send_session_message` and `start_session` set up. No agent tool reaches them.

This change gives the agent a tool for a one-time wake-up. When the wake-up fires, a message lands in a chosen chat session. That session's agent then continues the conversation with its full history. Nothing runs while the wake-up waits: it is one schedule row, and the existing minute tick reads it.

## What Changes

- A new agent tool, `set_wakeup`. Its arguments are `run_in` (a duration such as `30m`, `2h` or `1d`) or `run_at` (an ISO 8601 time), `text`, and an optional `session_id`. The default target is the session the agent runs in. The target can be any session of the project that the person behind the agent may run.
- The server stores a wake-up as a visible, one-time schedule that targets a session. It reuses the existing fields `data.run_at`, `data.session_id` and `data.session_input`. It adds one small block, `data.session_input.set_by`, that names the agent that set the wake-up.
- A new queued-input kind, `wakeup`. The existing rule for server inputs then applies: a wake-up waits for a person after 20 turns in a row that no person sent.
- At fire time, the dispatcher reads the target session row. It takes the agent references from that row, puts a prefix line in front of the message, and queues the message into the session.
- After the message is queued or started, the schedule is deleted (soft delete, `deleted_at` set), in the same database transaction that records the delivery outcome. When the fire fails (session gone, access lost, agent not runnable), the schedule is paused and the error stays on its delivery row. A fire that keeps failing with a server error is retried for one hour from its first attempt, then paused.
- Limits: at most 20 scheduled wake-ups for each target session and 500 for each project. Both are set in `env.triggers`.
- The public schedule lists return only recurring (cron) schedules. Without this, the `/m` Automations list would fail to read the whole response, because its parser requires a cron expression on every schedule.
- A one-time schedule cannot be resumed after it is paused.
- The agent's platform instructions name the tool once, in the line about cron and timers, when the run has it. The usage rules live only in the tool description.

## Capabilities

### New Capabilities

- `agent-wakeups`: an agent sets a one-time wake-up that sends a message into a chosen session later, and the server delivers it once, with the target session's own agent and history.

### Modified Capabilities

None. No spec in `openspec/specs/` covers trigger schedules yet.

## Impact

- API: `core/triggers` (DTO, service, DAO), the schedule dispatcher, `core/tools` (the new handler beside the session writes), `core/sessions/inputs/dtos.py` (one enum value), `utils/env.py` (two limits).
- SDK: `agents/platform/op_catalog.py`, `agents/tools/models.py` (`AGENTA_TOOLS`), `agents/platform_instructions.py`.
- Web: the shipped tool name list, the tool's label in the build kit and in the chat tool display, and the regenerated API client enum. No screen changes.
- Database: no migration. `trigger_schedules.run_at` and `trigger_schedules.run_envelope` already exist (migrations `oss000000065` and `oss000000066`). Every new field lives in the JSON `data` column. `session_inputs.kind` is a text column.
- Version skew: the tool needs the API and the SDK of this release. A runner with an older SDK does not list the op, so the agent does not get the tool.
