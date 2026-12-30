# Tasks

Each numbered group is one pull request. Groups 1, 2 and 3 can be built at the same time.

## 1. Webhook worker reads the subscription when it sends (release one)

- [x] 1.1 The worker accepts a message with the subscription id and the event. It reads the subscription and its secret in one statement. It still accepts the message of today, which the dispatcher still sends.
- [x] 1.2 An edit of a subscription writes the address and the secret in one transaction. It clears the cache key of today and the one of release two.
- [x] 1.3 The test delivery passes the value in memory, without encryption.
- [x] 1.4 The dispatcher, the worker and the test delivery tell "no secret" apart from "could not open".
- [x] 1.5 Tests, against the real worker loop: a secret that does not open and KMS unavailable, each with a delivery record and with deliveries for the other subscriptions; address and secret changed together, deleted and inactive subscription, both messages.

## 2. Sign-in readiness decided in the API (release one)

- [x] 2.1 `account_choices/dao.py` returns the value of the person's sign-ins, and the service decides whether each one is ready. Still one query for the choices. A row in the old format is decrypted as in decision 3.
- [x] 2.2 Tests with the cases of today: no expiry, expired, malformed expiry, refresh token, no name.

## 3. Data keys, both formats readable (release one)

- [x] 3.1 Migration: table `secret_data_keys`, column `secrets.data_key_id`.
- [x] 3.2 Rename the `data_encryption_key` helpers to `crypt_key`.
- [x] 3.3 The functions that open and close a stored value, with the AAD of decision 2 and fixed test vectors.
- [x] 3.4 Master key interface, local and KMS. The refusals, the rule for a new data key and the start check of decision 4, in all key users.
- [x] 3.5 Data keys in process memory, with the answer table of decision 5.
- [x] 3.6 DAO reads both formats. A write uses the new format when the organization has a data key, and creates one by the rule of decision 4.
- [x] 3.7 Cache entry with the encrypted value for a row in the new format, in the namespace of today. A delete works for a secret in the new format that does not open.
- [x] 3.8 Log line per KMS request. Both settings in `env.py` (`env.agenta.secrets_kms_key_name`, `env.agenta.secrets_local_key_allowed`), Helm (all key users, `alembic` included), Compose and Railway.
- [x] 3.9 Tests against Postgres and Redis: AAD, both races of decision 7, organization deletion, no key in statement parameters, no plain value in Redis, a row that moves and a row that is edited between the two queries of the old reader, a moved cache entry, a plain cache entry with KMS set and `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` off, a local data key and an old value refused with KMS, each row of the answer table, a data key older than 60 minutes, the local master key id is no plain hash, the start check in each key user, an upgrade and a new install with the migration job before and after the pods, each row of the table for a new data key, a wrong KMS key name, each read path against each write path.

## 4. The command (release one, after 3)

- [x] 4.1 `entrypoints/secret_data_keys.py` with `status`, `replace` (`--master-key local`, `AGENTA_CRYPT_KEY_FORMER`) and `restore-old-format`, with the check before each commit.
- [x] 4.2 Tests: second run, unreadable row in each format, a write during the first move, a failure in the middle, a damaged value that is deleted and then a second run, mixed rows after a changed `AGENTA_CRYPT_KEY`, the same values after `restore-old-format`.
- [x] 4.3 Docs: configuration, the KMS master key with its steps and alarms, and the pages about replacing the encryption key and upgrading. They say that `replace` does not change `AGENTA_CRYPT_KEY`.

## 5. Move every row (release two, after 1, 2 and 4)

- [x] 5.1 A write creates a missing data key by the rule of decision 4. Remove `restore-old-format`.
- [x] 5.2 Data migration for organizations with a readable row in the old format. It fails when no row opens. Tests: empty and wrong `AGENTA_CRYPT_KEY`, KMS set in the same deploy.
- [x] 5.3 The dispatcher sends the new message and uses a new cache key without a secret and without header values.
- [x] 5.4 Test with a pod of release one next to the moved rows. Update the release test tool that edits a secret row with SQL (`.agents/skills/agent-release-gate`).

## 6. Stop writing the old format (release three, after 5)

- [ ] 6.1 The data migration once more.
- [ ] 6.2 Remove the old writer from `src`, the old webhook message, the clearing of the two webhook cache keys of release one, and the cache entry of a plain row. Older migrations get a frozen copy of `PGPString`.
- [ ] 6.3 The API warns at start with the count of rows in the old format.
- [ ] 6.4 Tests: a new install runs all migrations, a row in the old format after the migration is readable and moves at its next write, no query in `api/*/src` except the old reader gets `AGENTA_CRYPT_KEY`.
