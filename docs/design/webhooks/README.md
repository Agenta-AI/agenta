# Webhooks (Current Design)

## Overview
Webhooks are project-scoped subscriptions stored in core Postgres. Delivery records are stored in core Postgres (`webhook_deliveries`).

Current flow:
1. Internal events land in `streams:events` (Redis durable stream).
2. `worker_events` ingests events into Postgres and, in the same batch loop, fans out TaskIQ tasks to `queues:webhooks` — one task per matching `(event, subscription)` pair.
3. `worker_webhooks` (TaskIQ) picks up each task and attempts HTTP delivery. It plans a new try when the request fails.
4. One `webhook_deliveries` row exists per `(subscription_id, event_id)`. Each try updates it.

## Data Model

### `webhook_subscriptions` (core)
- `id` (UUID, PK)
- `project_id` (FK -> projects)
- `name`, `description` (header fields)
- `data` (JSON): `url`, `event_types`, `headers`
- `flags` (JSONB): `is_active`, `is_valid`
- `meta` (JSON), `tags` (JSONB)
- lifecycle: `created_at`, `updated_at`, `deleted_at`, `created_by_id`, `updated_by_id`, `deleted_by_id`
- `secret_id` (FK -> secrets): signing secret reference

### `webhook_deliveries` (core)
- `id` (UUID, PK)
- `subscription_id` (UUID)
- `event_id` (UUID)
- `status` (JSONB, shared Status shape: `{code, message}`)
- `data` (JSON): `url`, `event_type`, `payload`, `duration_ms`, `response` (code + body), `error`
- lifecycle: `created_at`, `updated_at`, `deleted_at`, `created_by_id`, `updated_by_id`, `deleted_by_id`

## Signing
- Subscription creation generates a vault secret and stores its `secret_id`.
- The secret is not cached and is not in the queue.
- The TaskIQ delivery task `webhooks.deliver_event` carries the subscription id and the event. The worker also accepts `webhooks.deliver` of the former release, which carries `encrypted_secret` inline (see [DESIGN.md](DESIGN.md#security)).
- The worker opens the secret and signs the body with HMAC SHA-256:
  - `X-Agenta-Signature: t=<timestamp>,v1=<hex_digest>`
  - `X-Agenta-Event-Type`

No secret identifiers or secret values are sent to webhook receivers.

## Retry Semantics
- TaskIQ does not retry these tasks. The worker plans each new try itself (`tasks/taskiq/webhooks/retries.py`).
- A new try waits in the Redis sorted set `queues:webhooks:retries` until it is due. A webhook worker then moves it to the queue as a `webhooks.deliver_event` message.
- The waits are `WEBHOOK_RETRY_DELAYS`: 10 seconds, 1 minute, 5 minutes, 30 minutes, 2 hours.
- The label `_taskiq_retry_count` counts the tries after the first request.
- **2xx**: the record says `success`.
- **1xx / 3xx / 4xx** and a refused address: the record says `failed`, no new try.
- A host name that does not resolve: the record says `failed`, no new try. A lookup that times out, or that fails while the request connects, is first repeated up to five times inside the task.
- **5xx / timeout / error**: the record says `retrying`, or `failed` on the last try.

## Workers

### `worker_events` (asyncio)
- Consumes `streams:events` (Redis durable stream, consumer group `worker-events`).
- Ingests events into Postgres.
- Runs a **dispatch parenthesis** per batch: fetches/caches subscriptions per project, enqueues one TaskIQ task per `(event, subscription)` match onto `queues:webhooks` (consumer group `worker-events-webhooks-dispatcher`).
- Acks messages after both ingestion and dispatch complete.

### `worker_webhooks` (TaskIQ)
- Consumes `queues:webhooks` (TaskIQ Redis Stream broker).
- Executes HTTP delivery and plans new tries.
- Writes the `webhook_deliveries` record after each try.

## Worker Topology Options

Three deployment topologies were considered. **Option C is implemented.**

### Option A — Single container
The asyncio events worker and TaskIQ delivery worker share the same process/event loop.

- Simpler to deploy (one container).
- Cannot scale delivery independently from ingestion.
- Mixing asyncio and TaskIQ lifecycles is fragile.

### Option B — Two separate containers
A standalone asyncio dispatcher process reads `streams:events` and fans out to `queues:webhooks`. A separate TaskIQ worker handles HTTP delivery.

- Clean separation; each scales independently.
- More operational surface area for early-stage feature.

### Option C — Augmented events worker (implemented)
The events worker runs webhook dispatch as a parenthesis in its batch loop. Dispatch logic is isolated in `tasks/asyncio/webhooks/dispatcher.py` (`WebhooksDispatcher`), importable standalone.

- One fewer process to operate today.
- Migration to Option B requires only removing the import and standing up a second asyncio loop — no logic changes.

## API
- `/webhooks` — subscription CRUD, query, and test endpoints.
- `/events` — event query endpoints (project-scoped).
