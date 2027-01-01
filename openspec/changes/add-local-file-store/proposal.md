## Why

Personal installations need managed files and attachment originals to survive a restart without operating an S3 server. The API currently constructs an S3 client in api/entrypoints/routers.py:1286.

## What Changes

Add a Python adapter that a caller can pass directly to the mount service. Keep production construction unchanged. Exercise the file operations defined by [AGE-4833](https://linear.app/agenta/issue/AGE-4833) against real disk storage.

## Capabilities

### New Capabilities

- local-file-store stores managed bytes under a private storage root.

### Modified Capabilities

None.

## Impact

[AGE-4834](https://linear.app/agenta/issue/AGE-4834) affects API internals and tests only. Existing installations keep their configuration, permissions and storage.
