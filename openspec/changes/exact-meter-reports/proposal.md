## Why

The usage report job sends each organization's new traces to Stripe and then saves how far it got in `meters.synced`. When Stripe counts an event but the save does not happen, the next run sends a larger amount under the same event identifier. Stripe refuses it as a duplicate, the job takes the refusal as success, and the difference is never billed.

## What Changes

- The job saves the amount it is about to send before it calls Stripe, in a new nullable column `meters.reporting`.
- A later run that finds a saved amount sends that same amount again under the same identifier, so "already exists" means delivered. It then reports the rest as a new event.
- An amount that cannot be saved is not sent.

## Capabilities

### New Capabilities

- `meter-reporting`: how the usage report job delivers each counted unit to Stripe.

### Modified Capabilities

None.

## Impact

- `api/ee/src/core/meters/`, `api/ee/src/dbs/postgres/meters/`.
- Migration `ee0000000011` on the EE core chain: one nullable column, no backfill.
- One more small write per event sent. No API, SDK or frontend change.
