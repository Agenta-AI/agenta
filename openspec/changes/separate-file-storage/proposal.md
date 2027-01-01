## Why

Agenta stores drive files and attachment originals in S3. A personal installation needs a way to provide file operations without also signing S3 credentials.

## What Changes

Define the Python operations used by the mount service. Inject the credential signer separately. Build the existing S3 implementation in one place for the API and workers.

## Capabilities

### New Capabilities

- `mount-storage` defines the internal file contract and regression suite.

### Modified Capabilities

None.

## Impact

Only API internals and tests change. Operators keep their settings. A separate change will add local storage.
