## Context

A schedule submission carries one event to the queue. A pending submission is a stored row awaiting enqueue acknowledgment from the broker. Enqueue means passing the event to TaskIQ. Only recurring schedules need a pending row. One-time schedules, including hidden schedules and wake-ups, remain due until delivery (core/triggers/service.py:2786 and :2892). Both use the same enqueue interface.

Under api/oss/src, core/triggers/service.py:2712 and :2777 derive an event ID and enqueue directly. A failed publish leaves no recurring event for the next minute. tasks/taskiq/triggers/worker.py:264 reads current state and tasks/asyncio/triggers/dispatcher.py:761 and :790 check admission and claim delivery.

core/sessions/commands/service.py:997 and :1091 save answers and the continuation together. core/sessions/commands/delivery.py:59 checks authority before calling the interaction dispatcher. tasks/taskiq/sessions/interactions_worker.py:53 drops untrusted legacy messages.

## Goals / Non-Goals

Recover accepted work after process restart. Preserve existing approval commands, schedule matching, worker retries and delivery policy. Leave embedded storage and queue selection open.

## Decisions

| Option | Consequence |
| --- | --- |
| **Save pending schedule submissions in PostgreSQL** | Adds a table and retains the matched event through a queue outage. |
| Retry only inside TaskIQ | Cannot recover an event the broker never received. |

Use trigger_schedule_submissions keyed by project_id, schedule_id and event_id. The first two UUIDs route to a tenant and schedule. The service derives the text event_id from the occurrence. TriggerScheduleSubmission carries the event payload. TriggerScheduleSubmissionDBE stores it in the JSONB column event. Cascade project and schedule deletion through foreign keys. Order retries by queued_at with ix_trigger_schedule_submissions_queued_at. The timestamp records entry into the PostgreSQL retry queue. TaskIQ acceptance removes the row. Set the timestamp when inserting the row. Move a failed enqueue to the back by setting it again. Reading pending rows never changes their order. No creation history is needed because enqueue acknowledgment removes the submission. Store no authority. Commit before calling ScheduleEnqueuerInterface.enqueue. The TaskIQ adapter sends the existing keyword arguments. Keep the current refresh failure signal on enqueue failure.

Save all recurring matches before the first enqueue. Retry up to 2,000 older submissions per refresh, with up to ten concurrent enqueues. Stop a pass if an entire batch fails. Remove a row only after enqueue acknowledgment. Keep failures for later. The oldest queued submissions across projects come first. Repeated enqueue carries the same identity. The existing worker reads current schedule state and the dispatcher owns authorization and atomic delivery claims. A lost acknowledgment warrants a warning with identifiers. Never release a delivery claim on transport failure. Keep the existing terminal outcome when a start may have run.

## Risks / Trade-offs

A long outage can delay recovery across projects. Like existing queued messages, recovered events use the current schedule and principal at delivery, including edits and pauses. There is no new expiry rule. Concurrent refreshes can enqueue duplicates. Delivery claims protect execution. Broker acknowledgment transfers responsibility to the existing queue. Broker data loss after acknowledgment and missed ticks before acceptance are outside this change. A database failure before commit means the submission failed.

## Migration

Create the table before deploying API replicas. Old replicas ignore it. A rollback leaves pending rows for the next upgrade.
