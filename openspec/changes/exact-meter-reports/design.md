## Context

`MetersService.report` (`api/ee/src/core/meters/service.py`) reads rows where `synced != value`. For a counter it sends `delta = value - synced` under the identifier `<organization>:<key>:<year>:<month>:<synced>`, and after the batch `bump` sets `synced = value`.

The identifier holds the start of the range but not its end. If the event reaches Stripe and `synced` is not saved, `value` can grow before the next run. The next event then has the same identifier and a larger amount. Example: 361 is delivered from 44,472, the save fails, and 720 is refused as a duplicate. The job sets `synced` as if 720 had been delivered, and 359 traces are lost.

This state is reached when `bump` fails, when Stripe accepts the event but the response is lost for longer than the client retries, or when the process stops between the Stripe calls and the save.

Only `traces_ingested` is in `REPORTS` today, and its value never decreases.

## Goals / Non-Goals

**Goals:** every unit counted on a reportable counter is sent to Stripe once, whichever step of a run fails.

**Non-Goals:**
- The billing period in which late usage is counted. Events carry no `timestamp` today, and that stays the same.
- Gauges. They set an absolute quantity, so a repeat is harmless.

## Decisions

### Save the amount before sending it

| Option | Trade-off |
| --- | --- |
| **A nullable `reporting` column on `meters`** | One migration and one write per event. The amount survives a crash. |
| Put the end of the range in the identifier | No migration, but the larger retry is accepted as a new event, so the first part is billed twice. |
| Save `synced` before sending | No new column, but a failed send is never retried, so usage is lost. |
| Keep the amount in Redis | No migration, but the amount can be evicted, which brings the loss back. |

`reporting` is the `value` the event in flight reports up to. It is pending when it is greater than `synced`.

1. A row with no pending `reporting`: set `reporting = value` with a compare-and-set on `synced` that also refuses a row with a pending `reporting`. If the row does not match, or the write fails, do not send.
2. Send `reporting - synced` under the unchanged identifier.
3. On success or "already exists", `bump` sets `synced = reporting` and clears `reporting`.
4. Usage above `reporting` leaves the row unsynced, so the next pass of the loop reports it under a new identifier.

### Save one row at a time

The save runs right before each send, inside the existing per-meter error handling. A batch write would need a second pass over the eligibility rules. The job sends a few events per run, so the extra round trip does not matter.

## Risks / Trade-offs

- Stripe keeps identifiers unique for "at least 24 hours". If an event was delivered and the save keeps failing for longer than that, a retry can be counted twice. This limit exists today.
- An event delivered by the previous release and not saved before the upgrade has no stored amount. The first run after the upgrade treats it as the previous release did.

## Migration

`ee0000000011` adds the nullable column with no default, so Postgres does not rewrite the table. Migrations run before the new code. The previous release ignores the column; if it advances `synced` past a stored `reporting`, the stored amount is no longer pending. A rollback needs no data step.
