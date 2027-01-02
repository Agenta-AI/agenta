## Why

Starting a conversation currently initializes billing, evaluations and tracing. Developers need to test agent sessions without running those products.

## What Changes

Allow the operator to start the same API with only the services needed for agents. Report supported API operations to authenticated clients. Preserve current startup by default.

## Capabilities

### New Capabilities

- `agent-api` selects API services at process start.

### Modified Capabilities

None.

## Impact

The API entrypoint, worker configuration and self-hosting instructions change. Chat checks the operation list before it requests feedback or trace details. The database schema stays the same.
