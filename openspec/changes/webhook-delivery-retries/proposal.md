# Webhook delivery retries

## Why

A webhook delivery that fails is sent once and never again. The worker sets `retry_on_error` and `max_retries` on its tasks and raises "so TaskIQ retries", but these labels only work with a TaskIQ retry middleware, and no broker adds one. The "failed" record is written only on the last of six tries, so it is never written. A receiver that is down for a moment loses the event, and nothing shows it. The public docs promise a retry.

## What Changes

- A delivery that gets a 5xx answer, a timeout or a connection error is sent again up to five times, after 10 seconds, 1 minute, 5 minutes, 30 minutes and 2 hours.
- The delivery record appears after the first failure with the status message `retrying`. The same record becomes `success`, `failed` or `skipped` at the end.
- A new try reads the subscription again, so it follows an edit, a stop or a delete.
- The docs say which answers are sent again and how a receiver detects a repeated event.

## Capabilities

### New Capabilities

- `webhook-delivery-retries`: when a delivery is sent again, and what its record shows.

### Modified Capabilities

None.

## Impact

- `api/oss/src/tasks/taskiq/webhooks/`: the retry store and the delivery outcome.
- `GET` and query of webhook deliveries: `status.message` can be `retrying`. No field and no table changes.
- Automations and incoming channel messages have the same missing middleware. They are not part of this change, because a repeated try there can run an agent twice.
