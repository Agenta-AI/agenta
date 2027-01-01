## Context

Line references describe the baseline at 14d8d22405 and start in api/oss/src. SessionStartsService serializes starts and input writes with a 60 second lease and token checked release (core/sessions/starts/service.py:115-152). PostgreSQL separately claims dispatch with a boolean (dbs/postgres/sessions/inputs/dao.py:35-65). AGE-4434 tracks fencing that claim by attempt. We add no new releaser or retry policy.

A competing start sees the existing owner's liveness (core/sessions/streams/service.py:1574-1599). Redis checks the owner during cleanup (dbs/redis/sessions/locks.py:309-339,413-431). The database transaction promotes queued input. The command service releases the old turn before delivering that input (core/sessions/commands/service.py:2338-2356). Watch publishers signal changes (core/sessions/watch/interfaces.py:15-28). A reconnect reads committed sequences (api/oss/tests/pytest/integration/sessions/test_records_replay_postgres.py:106-117).

## Goals / Non-Goals

Preserve the server's behavior and exercise ownership transitions against real Redis. Leave alternative storage, job submission, runner code and database migrations out of scope.

## Decisions

| Option | Tradeoff |
| --- | --- |
| Keep importing Redis functions in core | Fewer edits, but every service still needs a Redis engine. |
| **Inject a typed session coordination protocol** | Requires updating callers. The API can test the same behavior without exposing keys, scripts or clients to core. |

Use the watch publisher's Python Protocol pattern. Construct RedisSessionCoordination with the existing lock engine at the API and worker entrypoints. Move start lock acquisition and token checked release behind the protocol. Preserve the existing semantic operations for claiming a turn with its start time, heartbeat guards, owner reads and renewal, watcher replacement and detach, binding, recording a turn admission, displacement and reconciling a stopped turn. Keep each Lua operation intact. The services still decide when to retry, authorize, admit and promote work.

Project and session identify the resource. Services map the public execution_id to turn_id. The interface uses turn_id for one run and watcher_id for a watching client. The adapter owns lease tokens, TTLs and Redis time. Keep ControlDeliveryPort for delivery and SessionsWatchPublisherInterface for live changes. Leave transcript reads in the records service.

The protocol is SessionCoordinationInterface in core/sessions/coordination/interfaces.py. Move TurnBinding, TurnAdmission, SessionHeartbeatGuardLease and SessionHeartbeatGuardLost to the core coordination package along with the common validator and service constants. The clock_ms operation reads Redis time. Keep existing database reconciliation names and columns.

The service supplies lock_id for an execution start, a session input or a calling session counting and dispatching child work (core/sessions/starts/service.py:166,589,769). Preserve 100 attempts for starts and inputs, 200 for calling sessions, with a 50 ms delay.

The interface covers command recovery including repair_terminal_redis. The orphan sweep continues calling release_watchdog_turn directly. The sessions router keeps its owner reads and sharing keeps its batched admission reads. All three are outside the services being changed.

## Risks / Trade-offs

A stale cleanup could delete a new owner if an atomic comparison becomes a separate read and delete. Verify the replacement owner after delayed cleanup. A lost notification can delay refresh. Replay must work without the notification.

## Migration

Deploy with the same Redis keys, values and expiry rules. Roll back by redeploying the previous API.
