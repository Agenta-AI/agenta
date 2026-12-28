# Organization data keys

## ADDED Requirements

### Requirement: One data key per organization

Each organization SHALL have at most one data key, and every secret in the new format SHALL be encrypted with the data key of the organization it belongs to.

#### Scenario: Project, organization and personal secrets

- **WHEN** an organization has a project secret, an organization secret and a personal secret of one member, all in the new format
- **THEN** all three rows name the same data key

#### Scenario: Two first secrets at the same time

- **WHEN** two requests store the first secret of an organization at the same time
- **THEN** both succeed, and the organization has one data key that opens both

### Requirement: A stored value opens only in its own row

The API SHALL refuse to decrypt a value whose organization, secret id, owner or kind differs from the ones it was encrypted for.

#### Scenario: A value copied to another project

- **WHEN** the encrypted value and the data key id of a secret are copied to a row of another project
- **THEN** a read of that row fails, and no value is returned

#### Scenario: A cache entry copied to another project

- **WHEN** the cache entry of one project is copied to the key of another project
- **THEN** the process deletes the entry and reads the database

#### Scenario: A row that names the data key of another organization

- **WHEN** a secret names a data key of another organization
- **THEN** a read and a write of that secret fail

#### Scenario: A data key copied to another organization

- **WHEN** a wrapped data key is copied to the row of another organization
- **THEN** the unwrap fails

### Requirement: Postgres sees no key and no plain value

For a secret in the new format, no query SHALL carry a key or a plain secret value.

#### Scenario: Read and write

- **WHEN** a secret in the new format is created, read, listed, updated and deleted
- **THEN** no statement parameter holds the value, the data key, or `AGENTA_CRYPT_KEY`

### Requirement: Caches and queues hold no readable customer secret

Redis and the task queue SHALL hold a secret in the new format only as its encrypted value or as its id.

#### Scenario: Cached project secrets

- **WHEN** a project with secrets in the new format is read and the cache is filled
- **THEN** the cache entry has encrypted values and wrapped data keys, and no plain value and no unwrapped data key

#### Scenario: Webhook delivery

- **WHEN** a webhook delivery is queued
- **THEN** from release two on, the message and the subscription cache have no secret and no header value

#### Scenario: The address and the secret change before the delivery

- **WHEN** a customer changes the address and the secret of a subscription while a delivery waits in the queue
- **THEN** the delivery goes to the new address with the new secret, and the former address never gets the new secret

#### Scenario: The subscription is deleted before the delivery

- **WHEN** the subscription of a queued delivery is deleted or inactive
- **THEN** nothing is sent, and the delivery is recorded as not sent

#### Scenario: KMS is unavailable during a delivery

- **WHEN** the secret of a subscription cannot be opened because KMS is unavailable
- **THEN** from release two on, the worker tries again inside the task, and in every release a delivery that still fails has a delivery record, and the other subscriptions get their deliveries

### Requirement: Replacing a data key loses no write

The replacement of a data key SHALL create a new data key, encrypt every secret of the organization again, and delete the old data key in one transaction.

#### Scenario: An edit during the replacement

- **WHEN** a person edits a secret while the data key of the organization is replaced
- **THEN** the secret has the edited value afterwards and opens with the new data key

#### Scenario: A new secret during the replacement

- **WHEN** a process stores a secret with a data key that was just deleted
- **THEN** the database refuses the write, and the process stores the secret with the new data key

#### Scenario: A new secret during the first move

- **WHEN** a process stores a secret in the old format while the organization moves
- **THEN** the same run of the command moves that secret too

#### Scenario: A value in the new format does not open

- **WHEN** the replacement finds a value in the new format that the old data key does not open
- **THEN** nothing changes for that organization, the command reports the id of the secret, and the secret can be deleted

#### Scenario: A check fails

- **WHEN** one value differs after the encryption
- **THEN** nothing changes for that organization, and the command reports it

### Requirement: Deleting an organization deletes its data key

The deletion of an organization SHALL delete its secrets and its data key.

#### Scenario: Organization with secrets

- **WHEN** an organization with secrets in the new format is deleted
- **THEN** no row of that organization stays in `secrets` or `secret_data_keys`

### Requirement: Existing secrets move without a gap

Every release that can run next to another release during a deploy SHALL read each secret that the other release writes. In the old format, Postgres encrypts with `AGENTA_CRYPT_KEY`. In the new format, the API encrypts with the data key. Release one reads both, release two moves every row, and release three stops writing the old format.

#### Scenario: Release one, before a move

- **WHEN** release one runs without the KMS setting and no organization has a data key
- **THEN** all writes use the old format

#### Scenario: Release two during the deploy

- **WHEN** the data migration of release two has moved all rows and pods of release one still run
- **THEN** those pods read every secret

#### Scenario: Webhook delivery during the deploy

- **WHEN** pods of two neighbouring releases share the queue
- **THEN** each worker can send each delivery

#### Scenario: Unreadable row

- **WHEN** the move finds a row that `AGENTA_CRYPT_KEY` does not open
- **THEN** it leaves the row unchanged, reports its id without a value, and moves the other rows

#### Scenario: A row in the old format after release three

- **WHEN** a row in the old format is left after release three, on an install without KMS
- **THEN** it is readable, and its next write uses the new format

#### Scenario: Wrong `AGENTA_CRYPT_KEY` in the migration job

- **WHEN** the install has secrets but no data key yet, and the migration job can open none of them
- **THEN** the job fails with a message that names `AGENTA_CRYPT_KEY`, and creates no data key

#### Scenario: Second run

- **WHEN** the data migration runs again
- **THEN** it changes only organizations that still have a readable row in the old format

### Requirement: An organization can return to the old format

In release one, the command SHALL be able to return an organization to the old format.

#### Scenario: Restore the old format

- **WHEN** an operator of an install without KMS runs `restore-old-format` for an organization
- **THEN** each secret has the same value in the old format, and the data key is deleted
