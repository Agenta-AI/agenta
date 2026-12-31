# Automation and chat retries

## Why

An automation run or a chat message that fails to start is tried once and never again. The tasks carry `retry_on_error` and `max_retries`, but these labels only work with a TaskIQ retry middleware, and no broker adds one. An agent service that restarts for a moment loses the run or the message.

A middleware alone is not safe. It repeats a task after every error, also after a start whose answer was lost, and the agent then does its work twice.

## What Changes

- A run or a message is tried again only when the agent provably did not start: our database failed before the run was recorded, or the start request never reached the agent service.
- An automation run gets up to three more tries, after 10 seconds, 1 minute and 5 minutes. A chat message gets up to three more, after 5, 15 and 40 seconds.
- The run history shows "Trying again" on the row of the run during the wait. The chat gets a message only after the last try.
- A start whose answer was lost is final. The run history shows "May have run", and the session stays, so that the work of the agent can be found.
- The labels that did nothing are removed from these three tasks.

## Capabilities

### New Capabilities

- `automation-and-chat-retries`: when a failed run or message is tried again, and what the person sees.

### Modified Capabilities

None.

## Impact

- `api/oss/src/tasks/taskiq/shared/retries.py`: the retry store of the webhooks, now shared.
- `api/oss/src/tasks/{asyncio,taskiq}/{triggers,channels}/`: the outcome of each try.
- Query of trigger deliveries: `status.message` can be `retrying`, and `status.code` can be `504`. No field and no table changes.
