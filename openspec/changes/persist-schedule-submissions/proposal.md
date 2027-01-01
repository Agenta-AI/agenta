## Why

A queue outage during the matching minute can lose a recurring schedule occurrence. Approval answers already survive an outage in session commands.

## What Changes

Save a schedule submission for each matched recurring event before enqueue. Retry pending schedule submissions during refresh. Keep the existing approval command and its delivery checks.

## Capabilities

### New Capabilities

- schedule-submissions covers acceptance and recovery of recurring schedules.

### Modified Capabilities

None.

## Impact

The API needs an additive PostgreSQL table. Workers keep their current TaskIQ payload. No clock or matching changes.
