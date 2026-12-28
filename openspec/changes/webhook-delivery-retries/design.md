# Design

## Context

`TrimOnAckRedisStreamBroker` has no retry middleware (`tasks/taskiq/shared/broker.py`), and a Redis stream cannot delay a message. TaskIQ's own middlewares write the label `_retries`, not the `_taskiq_retry_count` that the worker reads, and count `max_retries` as tries. With `SimpleRetryMiddleware` added, a receiver that answers 500 got five requests with no wait and no "failed" record.

`webhooks.deliver_event` carries only the subscription id and the event, and every worker since v0.133.10 accepts it.

## Goals / Non-Goals

Goals: a short outage of a receiver loses no event; a receiver that is down does not hold back the deliveries of other customers; a repeated event is easy to detect.

Non-goals: retries for other queues, a new screen, a manual "send again", a retry policy per subscription.

## Decisions

### D1. Waiting deliveries live in a sorted set

| Option | Trade-off |
| --- | --- |
| Sleep inside the task | Least code. Each wait holds one of the 50 slots that all customers share, and a wait over 10 minutes makes Redis hand the message to a second worker. |
| TaskIQ scheduler with its Redis source | No own store. Each worker replica would send the same try, so it needs one more process or a lock. |
| **Sorted set beside the queue** | A small own store. A waiting delivery holds no slot and survives a restart. One script moves the due entries to the queue, so no two workers move the same one. |

### D2. A new try is a `webhooks.deliver_event` message

The first message has the address and the encrypted secret inline. A try two hours later must not use an address that the user changed or a webhook that they stopped. `deliver_event` already reads the subscription when it sends and already records a stopped webhook as `skipped`.

### D3. The task plans the next try itself

The task gets a function that plans the next try, or none on the last try. It plans before it writes the record, so a record that cannot be written loses no try. It does not raise for a failed request, because nothing reads that error. When the request succeeded and only the record fails, nothing is sent again.

### D4. The same try gives the same entry

The entry has the task id `<delivery id>:<try>`. When a worker stops between the plan and the acknowledgement, Redis hands the message to another worker, which plans the same entry again.

### D5. The label keeps its name

`_taskiq_retry_count` stays, so workers of the release before read the try number during a deploy or a rollback.

## Risks / Trade-offs

- A receiver can get an event twice when it did the work but answered late or with a 5xx. Every try has the same `Idempotency-Key`. The docs explain it.
- The sorted set has no size limit. A receiver that stays down while its project makes many events fills Redis for up to 2 hours 36 minutes.
- A host name that does not resolve is still final, as today, because it takes the same path as a refused address.
- When the record of the last try cannot be written, the record stays at `retrying`.

## Migration

None. Deliveries that failed before the deploy are not sent again.
