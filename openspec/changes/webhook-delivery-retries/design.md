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

A try two hours later must not use an address that the user changed or a webhook that they stopped. The first message is a `deliver_event` too. Only the dispatcher of the former release sends the address and the encrypted secret inline. `deliver_event` already reads the subscription when it sends and already records a stopped webhook as `skipped`.

### D3. The task plans the next try itself

The task gets a function that plans the next try, or none on the last try. It writes the record first, so a slow write never replaces the record of the next try. It plans the try also when the record cannot be written. When Redis refuses the entry, the task waits and stores it again, because TaskIQ removes the message of a task that ends with an error. It also removes the message of a task that is cancelled, which happens when the worker process ends after an error. The webhook broker keeps that message, so another worker claims it. A secret that cannot be opened right now, and a subscription that cannot be read, take the same path. When the request succeeded and only the record fails, nothing is sent again.

### D4. The same try gives the same entry while it waits

The entry has the task id `<delivery id>:<retry count>`, so a try that is planned twice waits once. When a worker stops after the entry moved and before the acknowledgement, the event can be sent more than six times. The receiver detects this with the `Idempotency-Key`. A lasting marker for each try is not worth its state for this short window.

### D5. The label keeps its name

`_taskiq_retry_count` stays, so workers of the release before read the retry count during a deploy or a rollback.

## Risks / Trade-offs

- A receiver can get an event twice when it did the work but answered late or with a 5xx, or when a worker stops during a delivery. Every try has the same `Idempotency-Key`. The docs explain it.
- The sorted set has no size limit. A receiver that stays down while its project makes many events fills Redis for up to 2 hours 36 minutes. When Redis is full, it refuses new writes for all queues and streams.
- A host name that does not resolve is final, as today. A lookup that times out, or that fails while the request connects, is first repeated up to five times inside the task.
- When the events worker queues an event twice, one copy can succeed while the other waits for a new try. The receiver then gets the event again, and the record shows the result of the later try.
- When the last try cannot read the subscription, or when a try that plans no new one cannot write its record, the record stays at `retrying`.

## Migration

None. Deliveries that failed before the deploy are not sent again.

After a rollback to a release without these tries, the waiting tries stay in `queues:webhooks:retries`. The next upgrade sends them at once. Delete the key before that upgrade to drop them.

While workers of two releases run, or after a rollback, an older worker can take a new try. It sends the request, but it plans no more tries, and the record stays at `retrying` when that request fails. This lasts only while older workers run, and before this change the event was lost after the first request. A second queue for the new tries is not worth it.
