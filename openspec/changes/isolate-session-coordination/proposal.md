## Why

When a runner disappears, the user can retry a turn. A late stop for the lost turn must leave the retry running. Today the services depend directly on Redis helpers, which makes the guarantees hard to test independently of the storage commands.

## What Changes

Test the current behavior against Redis. Inject session coordination into the start, stream and command services. Keep the existing Redis implementation and runner protocol.

## Capabilities

### New Capabilities

- `session-coordination` documents the existing ownership and replay guarantees.

### Modified Capabilities

None.

## Impact

API service constructors and the entrypoints that construct them change. Clients, jobs, runner, storage schema and deployments stay unchanged.
