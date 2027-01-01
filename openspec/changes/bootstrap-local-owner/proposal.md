## Why

Personal setup needs a project before the owner can start a session. Remote signup depends on an identity provider. A request from the same machine proves nothing about who sent it.

## What Changes

A trusted installer can create an owner and receive a personal API key once. Requests use the existing authentication middleware and project permissions.

## Capabilities

### New Capabilities

- `local-owner` provisions an isolated personal installation.

### Modified Capabilities

None.

## Impact

The Python API shares initial organization creation between signup and local setup. No HTTP endpoint, startup hook, client change, device transport or database migration.
