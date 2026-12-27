# One data key per organization for stored secrets

## Why

Postgres encrypts every stored secret of an install (model provider keys, custom secrets, sign-ins, channel and webhook secrets) with one value, `AGENTA_CRYPT_KEY`. The API, both workers and the migration job hold this value in their environment. This change gives each organization its own data key. A master key wraps (encrypts) the data keys. On an install with Google Cloud KMS, the master key never leaves KMS, so no container holds a value that opens the stored secrets, and each use of the master key leaves a record outside the application.

## What Changes

- A new table, `secret_data_keys`, holds one wrapped data key per organization. `secrets` gets a column `data_key_id`.
- The API and the workers encrypt and decrypt secret values themselves, with AES-256-GCM. Postgres no longer sees a key or a plain value.
- Without a new setting, the master key is derived from `AGENTA_CRYPT_KEY`, so a self-hosted install upgrades without a step by hand. With `AGENTA_SECRETS_KMS_KEY_NAME`, the master key is in KMS. A second setting, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED`, is on only while an install moves to KMS.
- The Redis cache of a project's secrets holds encrypted values. A process decrypts after it reads the entry.
- A queued webhook delivery names the subscription. The worker reads the address, the headers and the secret when it sends.
- Each request to KMS writes one log line with the organization.
- One command gives an organization a new data key, or returns it to the old format.
- The change ships in three releases: read both formats, move every row, stop writing the old format. The old reader stays, for installs that skip a release.

## What does not change

- No API route, no request or response field, and no screen changes.
- Who may read a secret does not change. The API still decrypts for each caller that has the right.
- `AGENTA_CRYPT_KEY` stays required. It keeps its other jobs (design.md, decision 8).

## Capabilities

### New Capabilities

- `organization-data-keys`: the data key per organization, the format of a stored value, the caches, the replacement of a data key, the deletion of an organization, and the move of existing rows.
- `secrets-master-key`: the local master key and the KMS master key, the behavior when KMS is unavailable, and the log line per unwrap.

### Modified Capabilities

None.

## Impact

- API: `core/secrets`, `dbs/postgres/secrets`, `core/account_choices` and `dbs/postgres/account_choices`, `core/webhooks`, `tasks/asyncio/webhooks`, `utils/env.py`, `utils/helpers.py`, three migrations in `core_oss`, `entrypoints/secret_data_keys.py`.
- Hosting: the two new settings in the Helm chart (`agenta.secretsKmsKeyName`, `agenta.secretsLocalKeyAllowed`), in Compose and in Railway. The KMS master key needs one service account per workload in the chart. That is a separate change and must come first for KMS installs only.
- Docs: the configuration page, the page about replacing the encryption key, and a new page about the KMS master key.
