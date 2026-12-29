# Secrets master key

## ADDED Requirements

### Requirement: The local master key needs no setting

Without `AGENTA_SECRETS_KMS_KEY_NAME`, the API SHALL derive the master key from `AGENTA_CRYPT_KEY`.

#### Scenario: Upgrade of a self-hosted install

- **WHEN** an operator upgrades with an unchanged env file
- **THEN** the API starts, and every secret that was readable before is readable after

#### Scenario: Empty `AGENTA_CRYPT_KEY`

- **WHEN** a key user has an empty `AGENTA_CRYPT_KEY` or the placeholder
- **THEN** it derives no master key and stops with a message that names the variable

#### Scenario: `AGENTA_CRYPT_KEY` changed

- **WHEN** a data key was wrapped with the master key of another `AGENTA_CRYPT_KEY`
- **THEN** a read fails with a log line that says that `AGENTA_CRYPT_KEY` differs from the one that wrapped the data key

#### Scenario: Data keys move to a new `AGENTA_CRYPT_KEY`

- **WHEN** an operator changes `AGENTA_CRYPT_KEY` and runs `replace` with the former value in `AGENTA_CRYPT_KEY_FORMER`
- **THEN** every secret is readable with the new value

#### Scenario: The stored name of the local master key

- **WHEN** a data key is wrapped with the local master key
- **THEN** its `master_key_name` holds no part of a plain hash of `AGENTA_CRYPT_KEY`

### Requirement: With KMS, no container holds the master key

With `AGENTA_SECRETS_KMS_KEY_NAME` set, every key user (the API, the workers, the migration job and the command) SHALL accept only data keys that this KMS key wrapped, unless `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is on for the move.

#### Scenario: Environment and database copy

- **WHEN** all organizations have moved, and a test has the environment of every container, a copy of the database and a copy of Redis, but no right on the KMS key
- **THEN** it can open no secret in the new format

#### Scenario: The database names another KMS key

- **WHEN** a row of `secret_data_keys` names a KMS key that is not the configured one
- **THEN** the key user refuses it and sends no request to that key

#### Scenario: A local data key or an old value after the move

- **WHEN** `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is off and a row has a locally wrapped data key or a value in the old format
- **THEN** a read and a write with it fail, and one log line names the row

#### Scenario: Pods take the KMS setting one after the other

- **WHEN** some pods have the KMS setting with `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` on, others do not have it yet, and no data key is wrapped by KMS
- **THEN** every pod reads every secret, and no write creates a KMS-wrapped data key

#### Scenario: KMS set in the same deploy as release two

- **WHEN** the data migration runs with the KMS setting and `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` on, and no data key is wrapped by KMS
- **THEN** it wraps with the local master key, and pods without the KMS setting read every secret

#### Scenario: A running process without the KMS setting

- **WHEN** the database has a KMS-wrapped data key, and a running process without the KMS setting must create a data key or write the old format
- **THEN** the write fails with a message that names the setting

#### Scenario: Wrong KMS key name

- **WHEN** the database has KMS-wrapped data keys and none names the configured KMS key
- **THEN** every key user refuses to start with a message that names the setting

#### Scenario: The table does not exist yet

- **WHEN** a pod or the migration job starts before the table `secret_data_keys` exists
- **THEN** it starts, and the migration job creates the table

#### Scenario: A plain cache entry after the move

- **WHEN** `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is off, KMS is set, and a cache entry holds a plain row
- **THEN** the process deletes the entry and reads the database

#### Scenario: Back from KMS

- **WHEN** an operator turns `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` on, runs `replace --master-key local` and removes the KMS setting
- **THEN** every key user starts, and every secret is readable

#### Scenario: KMS turned on without the move

- **WHEN** the KMS setting is on, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is off, and the database has secrets but no data key that KMS wrapped
- **THEN** every key user refuses to start with a message that explains the move

#### Scenario: The setting is missing

- **WHEN** the database has a data key that KMS wrapped, and `AGENTA_SECRETS_KMS_KEY_NAME` is not set
- **THEN** every key user refuses to start with a message that names the setting

### Requirement: An unwrapped data key stays in memory for a limited time

A process SHALL keep an unwrapped data key only in its own memory, and SHALL unwrap it again after 5 minutes, except when KMS is unavailable.

#### Scenario: Many requests at once

- **WHEN** 50 requests of one organization reach a process that does not have the data key
- **THEN** the process sends one unwrap request

### Requirement: A short KMS outage does not stop active organizations

When KMS is unavailable, a process SHALL keep using a data key that it unwrapped less than 60 minutes ago. Unavailable means a connection failure, a timeout, a rate limit (429) or a server error (5xx) of KMS, or a timeout or a server error of the identity token service.

#### Scenario: Outage, active organization

- **WHEN** KMS times out and the process unwrapped the data key 20 minutes ago
- **THEN** the read succeeds, and a warning is logged

#### Scenario: Outage, organization not in memory

- **WHEN** KMS times out and the process does not have the data key
- **THEN** the request fails with status 503 and a text that asks the user to try again in a few minutes

#### Scenario: Outage longer than 60 minutes

- **WHEN** KMS is unavailable and the process unwrapped the data key 61 minutes ago
- **THEN** the process drops the data key and the read fails

#### Scenario: Any other failure

- **WHEN** KMS refuses access, the key or the identity is disabled, or the answer has a wrong checksum, a wrong length or an unknown error
- **THEN** the process drops the data key and the read fails, whatever the age of the data key

### Requirement: Each KMS request writes a log line

Each request to KMS, a failed one included, SHALL write one log line with the organization id, the data key id, the workload, the result and the duration, and without a key or a value.

#### Scenario: First read of an organization

- **WHEN** a worker unwraps the data key of an organization
- **THEN** one line names the organization and the worker
