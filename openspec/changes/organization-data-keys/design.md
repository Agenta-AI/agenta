# Design: one data key per organization

## Words

- **Stored secret**: one row of the table `secrets`.
- **Data key**: 32 random bytes that encrypt the stored secrets of one organization.
- **Master key**: the key that encrypts data keys. It never encrypts a stored secret.
- **Wrap, unwrap**: to encrypt or decrypt a data key with the master key.
- **KMS**: Google Cloud Key Management Service. A caller sends a small value to KMS and gets it back encrypted or decrypted. The key itself never leaves KMS.
- **Local master key**: the master key of an install without KMS.
- **KMS is unavailable**: a connection failure, a timeout, a rate limit (429) or a server error (5xx) of KMS, or a timeout or server error of the service that gives the identity token. Every other failure is not "unavailable".
- **KMS record**: the entry that KMS writes for each request. **Log line**: what the application writes.
- **Key users**: the four processes that handle data keys: the API, the workers, the migration job and the command.
- **`data_encryption_key`** in today's code means `AGENTA_CRYPT_KEY`. The first release renames these helpers to `crypt_key`, so that nobody confuses them with a data key.
- **Old format**: a value that Postgres encrypted with `AGENTA_CRYPT_KEY`.
- **New format**: a value that the API encrypted with a data key.

## Context

Code references are to `main` at `24966bcec2`.

### What is encrypted today

- The one encrypted column of the core database is `secrets.data` (`api/oss/src/dbs/postgres/secrets/dbas.py`, type `PGPString`). It holds the whole JSON of a secret: the value, the provider settings and the write-only mark.
- Postgres does the work. Writes call `pgp_sym_encrypt(value, key)` (`dbs/postgres/secrets/custom_fields.py:42`). Reads call `pgp_sym_decrypt` (`custom_fields.py:63`, `dbs/postgres/secrets/dao.py:71`, `dbs/postgres/account_choices/dao.py:124`).
- The key and the plain value travel to Postgres as parameters of the query.
- Four workloads hold the key: `api`, `workerStreams`, `workerQueues` and `alembic` (`hosting/kubernetes/helm/values.yaml`, `secretAccess.keys`).

### Who owns a stored secret

`ck_secrets_single_owner` (`dbs/postgres/secrets/dbes.py`) allows three owners: a project, an organization, or a person inside one organization (`organization_id` and `user_id` set). `projects.organization_id` is required. So each row belongs to exactly one organization, a person's rows included. No code moves a project to another organization.

### Copies of the values outside the table

- **Redis, plain text.** `SecretsService._effective_entry` (`core/secrets/services.py:956`) caches every secret of a project as plain JSON, 5 minutes per entry (`utils/caching.py:15`, `_serialize` at `:212`).
- **Redis, encrypted with `AGENTA_CRYPT_KEY`.** The webhook subscription cache and each queued webhook delivery hold the customer's signing secret (`tasks/asyncio/webhooks/dispatcher.py:166,315`).
- **Redis, plain text.** The same two places hold the values of a subscription's custom headers. The subscription row holds them too (`core/webhooks/types.py:123`).
- **Memory of the services process.** The SDK keeps the secrets of a run for a short time (`sdks/python/agenta/sdk/middlewares/running/vault.py:57`).
- **Postgres, outside `secrets`.** The one-time verifier of an open MCP sign-in (`dbs/postgres/gateways/mcps/dbas.py:69`), until the sign-in ends. This change leaves it as it is.

A design that changes only the table leaves both copies open.

### Other uses of `AGENTA_CRYPT_KEY`

| Use | Where | Lifetime |
| --- | --- | --- |
| Signs the state of an OAuth sign-in | `core/gateway/connections/utils.py`, `apis/fastapi/channels/router.py:738`, `apis/fastapi/tools/router.py:1338` | 1 hour |
| Signs the folder access token of an agent app | `core/apps/scope_token.py:82` | 30 minutes |
| Encrypts the platform's own Composio webhook secret in Redis | `core/triggers/utils.py` | 1 hour |
| Encrypts customer webhook secrets in Redis and in the queue | `tasks/asyncio/webhooks/dispatcher.py`, `core/webhooks/service.py`, `core/webhooks/delivery.py:143` | 5 minutes, or until delivery |
| Fingerprint of a secret value in a saved gateway connection. It can confirm a guess of a weak value | `core/gateways/secret_destinations.py:62` | stored |
| Hash of the e-mail of a deleted account (EE) | `api/ee/src/core/accounts/types.py:22` | stored, 365 days in use |
| Names an e-mail or an API key prefix in a log line | `core/auth/helper.py:60` | logs |

## What this protects, and what it does not

The KMS column applies when all organizations have moved, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is off (decision 4) and release two runs.

| Someone has | With KMS | With the local master key |
| --- | --- | --- |
| A copy of the database only | No stored secret | No stored secret |
| The environment of a container and a copy of the database | No stored secret | Every stored secret, because the master key comes from the environment |
| The environment and a copy of Redis | No stored secret | Every stored secret in the copy |
| The log or the statistics of the database | No key and no value | No key and no value |
| Write access to the database | A value copied to another row does not open. Write access can still change who may read a secret, or where the API sends it | The same |
| Control of a running API or worker | Every stored secret. KMS records each unwrap if the operator turned its log on | Every stored secret, with no outside record |
| A platform credential for which the API decrypts on purpose | Every secret that this credential opens. The log line names the organization | The same |
| Code that runs in an agent's sandbox | The values that the run uses | The same |

This change does not decide who may ask the API for a value. Webhook header values are not stored secrets. They stay readable in the subscription row, but leave Redis (decision 6).

## Goals / Non-Goals

**Goals**

- With KMS, the environment of all containers plus a copy of the database and of Redis opens no customer secret.
- KMS records every unwrap outside the application. An operator can alarm on an unwrap that the application did not log, and on an unusual number of organizations.
- A self-hosted install upgrades without a new setting and without a step by hand.
- No downtime, and a way back from each release.

**Non-Goals**

- A master key that a customer owns.
- Another cloud's key service. The interface has two methods, so another one can follow.
- A new audit page for customers.
- New keys for the other uses of `AGENTA_CRYPT_KEY`.

## How other products do it

| Product | Keys | Unwrapped key in memory | Taken from it |
| --- | --- | --- | --- |
| [Infisical](https://github.com/Infisical/infisical/blob/6d2043bf134500ea5dcf1e602c2b90759a259932/backend/src/domains/platform/kms-core/AGENTS.md) | One data key per organization and per project. The master key is an env variable, an HSM, or an outside KMS (paid) | None found | The same split of keys. |
| [Grafana](https://github.com/grafana/grafana/blob/135da22061b1e665b8e7871186b179b2923ca87d/pkg/services/secrets/manager/manager.go) | One data key per day. An outside KMS is a paid feature | 15 minutes | A new key is not used for writes before its transaction commits. |
| [Windmill](https://github.com/windmill-labs/windmill/blob/3dd789021b8c57d58f4513199a0b024ddc6d6214/backend/windmill-api-workspaces/src/workspaces.rs) | One key per workspace, not wrapped | 5 minutes | The replacement runs in one transaction with a lock. |
| [n8n](https://docs.n8n.io/deploy/host-n8n/configure-n8n/security/rotate-encryption-keys.md) | One set of data keys per install. The instance key cannot be replaced | Wrapped only | The former release must read the new format before anybody writes it. |
| [GitLab](https://docs.gitlab.com/development/application_secrets/) | One set of keys per install | Not checked | The move takes several releases, and a command checks that each value opens. |

## Decisions

### 1. Which keys exist

| Option | Trade-off |
| --- | --- |
| **One data key per organization, one master key per install** | One KMS request opens one organization for 5 minutes. A record of many requests means many organizations. |
| One KMS key per organization, no data key | The KMS record names the organization, and the destruction of a key also ends old backups. Each secret read calls KMS. The API needs the right to create and destroy KMS keys. The price grows with each sign-up. |
| One KMS key per organization that wraps a data key | As above, with fewer calls. It still needs the right to create keys, and thousands of KMS keys cost more than all requests together. |
| Every secret encrypted by KMS directly | No key in memory at all. A project with 8 secrets needs 8 requests per read, and KMS becomes part of every model call. |
| Keep one key, but fetch it from KMS or Secret Manager at start | Small change. The container still holds one value that opens everything. |

A person's secrets use the data key of the organization that the row names. A key per person adds keys and requests, and protects against nothing new, because the same processes open both.

### 2. How the value is encrypted

AES-256-GCM from the `cryptography` package, which the API already uses. A stored value is a 12-byte random nonce, then the ciphertext with its tag.

Each value is bound to its place with additional authenticated data (AAD). A value that somebody copies to another row does not open. The AAD is UTF-8 text with `|` between the parts, and ids are lower-case UUIDs:

- A value: `agenta:secret:v1|<organization_id>|<secret_id>|<owner>|<kind>`. The owner is `project:<id>`, `organization` or `user:<id>`. The kind is the column `secrets.kind`, as the value of `SecretKind`, for example `provider_key`. It also decides whether the value may be shown. A write that changes the kind encrypts again.
- A wrapped data key: `agenta:data-key:v1|<organization_id>|<data_key_id>`.

The process sets the secret id before it encrypts. A fixed test vector for each of the two protects the format.

One function in `core/secrets` opens a stored value, and one closes it. The DAO, the project cache, the sign-in check and the webhook worker all use them. The project, the person and, for an organization row, the organization come from the request of the caller. For a project row in a cache entry, the organization comes from the entry, and the project of the request still binds the value. The secret id and the kind come from the row.

| Option | Trade-off |
| --- | --- |
| **Encrypt in the API** | Postgres sees no key and no value. A local test with 8 secrets took 0.2 ms, against 1.4 ms today. |
| Keep `pgp_sym_encrypt`, with the data key as the password | Less code changes. The data keys then travel to Postgres with each query, and the slow password step stays. |

### 3. The table

`secret_data_keys`:

| Column | Meaning |
| --- | --- |
| `id` | The id of the data key |
| `organization_id` | Unique. Deleted with the organization |
| `wrapped_key` | The data key, encrypted with the master key |
| `master_key_name` | Which master key wrapped it: the KMS key name, or `local:` and the id of the local master key |
| `created_at` | |

`secrets.data_key_id` points to it. `NULL` means the old format. The foreign key is `DEFERRABLE INITIALLY DEFERRED`, so the replacement of a key can change both tables in one transaction.

One query reads the secret and its wrapped data key, so a read needs no extra trip to the database. It returns the stored bytes. Only when a row is in the old format does a second query send `AGENTA_CRYPT_KEY`, together with the stored bytes that the first query returned. It decrypts these bytes and does not read the row again. A read or a write refuses a data key of another organization. The memory of a process finds a data key by organization id and data key id together.

The id of the local master key is 8 bytes of HKDF-SHA256 with the label `agenta:secrets-master-key-id:v1` (decision 4). A plain hash of `AGENTA_CRYPT_KEY` is never stored or logged, because the code uses that hash as a key today.

### 4. The master key

| Option | Trade-off |
| --- | --- |
| **KMS when its name is set, otherwise derived from `AGENTA_CRYPT_KEY`** | An upgrade of a self-hosted install needs no action. Such an install gains the binding of values, the encrypted cache and simple data key replacement, but not the protection of the first goal. |
| A new required variable for self-hosted installs | A separate value, but in the same env file, so it falls into the same hands. Every operator must act, and an operator who loses it loses the secrets. |
| A key file | The same as a new variable, with one more mount in Compose and Helm. |

The local master key comes from `AGENTA_CRYPT_KEY` in two steps: scrypt once per process, with a fixed salt, and then HKDF-SHA256 with the label `agenta:secrets-master-key:v1`. The value can be any text, and scrypt keeps a short one as slow to guess as today. A key user refuses an empty value and the placeholder, and warns below 32 characters.

**With KMS, only KMS counts.** When `AGENTA_SECRETS_KMS_KEY_NAME` is set, a key user accepts only data keys that this KMS key wrapped. It refuses a locally wrapped data key and a value in the old format. Otherwise a person with the environment and write access to the database could give an organization a data key that they know. A KMS key that only the database names is never called.

**The move is an explicit state.** `AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true` lets key users also accept locally wrapped data keys and the old format next to KMS. The operator turns it on for the move and off when `status` shows zero of both. The default is off. Each read under this setting that does not use KMS writes a warning.

**Which master key wraps a new data key.** One rule serves every write and every data migration. The first row that matches applies:

| Settings | A KMS-wrapped data key exists | A new data key |
| --- | --- | --- |
| No KMS | No | Local. In release one, a write stays in the old format instead |
| No KMS | Yes | Refused, with the text of the start check |
| KMS, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` on | No | As without KMS |
| KMS, either value of `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` | Yes, and none names the configured KMS key | Refused, with the text of the start check |
| KMS, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` on | Yes | KMS |
| KMS, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` off | Either | KMS |

So on an install with secrets, only the command makes the first KMS-wrapped data key. The pods can take the settings one after the other, also together with a new release. When the operator runs `replace`, every pod can read the result.

| Alternative | Trade-off |
| --- | --- |
| Accept local keys always | No second setting. The gap above stays open for good. |
| Turn the acceptance off automatically at zero | No step for the operator. The database would then decide about its own protection. |

**The start check.** All key users run it, and it sits in the shared master key code. It refuses to start in three cases, and when the database gives an error:

- The database has data keys that KMS wrapped, and the KMS setting is missing.
- The KMS setting is on, `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is off, and the database has secrets but no data key that KMS wrapped. The operator forgot the move.
- The database has data keys that KMS wrapped, and none of them names the configured KMS key. The name is wrong.

A table that does not exist yet counts as "no data key", so the pods can start before the migration job. The job runs the check after the schema migrations and before the data migration. When only some data keys have a `master_key_name` that the process cannot use, it starts and warns with counts, so that one bad row does not stop an install.

The key users call KMS over HTTPS with `httpx` and `google-auth`. Both are dependencies today. After a key user wraps a new data key, it unwraps the result once and compares, before it stores anything.

### 5. How long a data key stays in memory

Each process keeps an unwrapped data key for 5 minutes. It never goes to Redis, to disk or to a log. Several requests that need the same key at once share one KMS request.

| When KMS is unavailable | Trade-off |
| --- | --- |
| Stop using the key after 5 minutes | A KMS outage stops every run that uses a stored secret within 5 minutes. |
| **Keep using a key that this process already has, up to 60 minutes** | A short outage goes unnoticed for active organizations. If we disable the master key, KMS answers "refused", and this rule does not apply. |
| Keep it until the process ends | An outage never matters for active organizations. A key can then stay in memory for days. |

| Answer | What the process does |
| --- | --- |
| A data key of 32 bytes with a correct checksum | Uses it for 5 minutes |
| KMS is unavailable (see Words) | Keeps a data key that it unwrapped less than 60 minutes ago. Waits 10 seconds before the next try for this key |
| Anything else: refused, disabled, a disabled identity, a wrong checksum, a wrong length, an unknown error | Drops the data key. The read fails |

A request has a limit of 2 seconds, the identity token included, and one retry. The token request runs outside the event loop, because the library blocks. A write loads the data key before it opens its database transaction, so no row stays locked while KMS answers.

Cost: with 100 organizations active all day and 12 processes, about 350,000 KMS requests a day, which is about 1 US dollar a day.

### 6. Caches and queues

- The cache of a project's secrets keeps its namespace, so pods of two releases still clear each other's entries. For a row in the new format, the entry holds the encrypted value and the wrapped data key, and the process decrypts after it reads the entry. A row in the old format keeps the entry of today until it moves. `replace` and `restore-old-format` clear the cache of the organization after the commit.
- The request memo keeps plain values for one request, as today.
- A process that opens a cache entry builds the AAD from the project of the request. It refuses an entry with a row of another project or of another organization than the entry names. With KMS set and `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` off, it also refuses an entry with a plain row. A refused entry, or one that does not open, is deleted, and the process reads the database.
- The webhook subscription cache and a queued delivery hold no secret and no header value. The message names the subscription and the event. The worker reads the subscription and its secret in one statement when it sends, so the address, the headers and the secret always belong together. A deleted or inactive subscription ends the delivery with a recorded status. An edit of a subscription writes the address and the secret in one transaction. Today it uses two (`core/webhooks/service.py:413`).
- Pods of two releases share the queue. So in release one the worker accepts the new message, and the dispatcher still sends the old one. Release two sends the new message and uses a new cache key. An edit in release one and two clears both cache keys.
- "The secret does not open" and "KMS is unavailable" are not "no secret". Neither one is cached, and neither one stops the other subscriptions of the project. No retry runs today behind the dispatcher or the delivery task, so this change does not rely on one. In release one, the dispatcher writes a failed delivery record for that subscription and goes on. In the new message path, the worker tries again inside the task when KMS is unavailable, three times within 30 seconds, and then writes a failed delivery record. A secret that does not open gets the record at once. A test delivery returns 503.
- The query that says whether a person's sign-in is ready (`account_choices/dao.py`) returns the encrypted value of that person's sign-ins. The API decrypts and decides.

### 7. Replacing a data key

One operation does every kind of replacement:

1. Create, wrap and check a new data key, and load the old one. No transaction is open yet, so no row waits for KMS.
2. In one transaction per organization: lock the data key row, read the secrets `FOR UPDATE`, encrypt every value again, delete the old data key. If the data key row is not the one from step 1, start again.
3. After the commit, repeat if a write added a readable row in the old format.

If an organization has rows and not one of them opens, the operation creates no data key and reports the organization. A wrong `AGENTA_CRYPT_KEY` looks like this.

It serves the move from the old format, the move from the local master key to KMS, and the case that a data key may be known.

| Option | Trade-off |
| --- | --- |
| **Always a new data key** | One operation. An old backup with the old master key opens nothing that was written later. |
| Wrap the same data key with a new master key | Faster. But an old backup and the old master key then give a data key that still opens today's rows. |

Two rules keep a write that happens at the same time safe. A local test showed both:

- An update encrypts with the data key that the locked row names.
- A write with a data key that no longer exists fails on the foreign key. The DAO loads the new key and tries once more.

A process puts a new data key in its memory only after the transaction that created the key commits. Otherwise a rollback would leave a key in memory that no row holds.

KMS makes a new version of the master key each year. Old versions stay usable, so this needs no work on our side.

### 8. The other uses of `AGENTA_CRYPT_KEY`

Customer webhook secrets move to the vault path (decision 6). The other uses stay as they are.

| Option | Trade-off |
| --- | --- |
| **Leave the other uses on `AGENTA_CRYPT_KEY`** | No new variable. With KMS, this value opens no stored secret. Whoever holds it can still use it for the other jobs in the table above. |
| A new variable per use | Smaller damage per value. The same containers hold all of them, so a copy of the environment has them all. The two stored uses would break. |

### 9. Deleting an organization

The delete removes the secrets and the wrapped data key with it. Database backups still hold both until they expire, and the master key can still open them. So a deletion is complete when the last backup expires, as today. A master key per organization would end this at once (decision 1); the price is not worth it now.

### 10. The record and the alarm

The application writes one log line per request to KMS, retries and the check after a wrap included: the organization, the data key, the workload, the result and the time it took. KMS writes its own record, which names the calling identity but not the organization. The KMS record exists only when the operator turns on the Data Access log, which [is off by default](https://docs.cloud.google.com/logging/docs/audit). The docs name it as a step before the KMS setting.

A limit on the number of unwraps alone is not precise. The docs recommend three alarms:

- KMS has more records than the application has log lines, per identity. Somebody unwraps outside the application, at any speed.
- The number of different organizations in 10 minutes, from the log lines, is far above normal.
- The rights on the key, its state or its logging change.

The alarms compare the KMS record with what the application writes, so they rely on correct log lines.

## Risks / Trade-offs

- **The loss of the master key is the loss of every stored secret.** In KMS, a key version is destroyed only after a waiting period. KMS accepts this period [only when the key is created](https://docs.cloud.google.com/kms/docs/destroy-restore), so the docs tell the operator to set the longest value then. The identities of the application have no right to destroy.
- **The KMS right follows the identity of the workload.** Give each workload its own service account before KMS is turned on, and give the right only to the key users. An alarm on unknown caller addresses covers the use of an identity from elsewhere.
- **KMS becomes part of the path.** The first use of an organization per process and per 5 minutes waits for one KMS request. An organization that nobody used in the last hour cannot read its secrets while KMS is down. This includes a company sign-in (SSO), because its client secret is a stored secret.
- **The way to stop all use at once.** Remove the KMS right from the identities. This works [within seconds, while disabling a key version can take longer](https://docs.cloud.google.com/kms/docs/consistency). A process keeps a data key for 5 minutes after that, or up to 60 while KMS is unavailable. A restart of the processes ends this at once.
- **A row that nobody can read today** (written with a former `AGENTA_CRYPT_KEY`) cannot move. The move leaves it, reports its id and moves the other rows of the organization. It stays unreadable, as today, also after the old reader is gone. A row in the new format that does not open is different: it stops the operation for that organization, because the old data key must not be deleted. The report names the secret. A delete works also for such a secret, so the operator can remove it and run the command again. A row in the old format that does not open cannot be deleted through the API, as today: Postgres gives the same error for a damaged value and for another `AGENTA_CRYPT_KEY`, so the value may be intact, and the mark of a managed secret is inside it.

## Migration

### Three releases

1. **Read both.** The migration adds the table and the column. The code reads both formats. A write uses the new format only for an organization that has a data key. No organization has one, so nothing changes until somebody runs the command. After the first move to KMS, a write creates a missing data key already in this release, so an organization that signs up later needs no second move.
2. **Move.** A write creates a missing data key by the rule of decision 4. A data migration runs the operation of decision 7 for each organization that has a readable row in the old format. Pods of release one can read the result, so a rolling deploy has no gap. The migration fails, and names `AGENTA_CRYPT_KEY`, in two cases: the install has no data key yet and not one of its rows opens, or it has local data keys and none has the id of its own local master key. If the rows are truly lost, the operator deletes these secrets and runs the job again. The upgrade page gives the SQL for this, to run after a backup.
3. **Finish.** The data migration runs once more, for rows that pods of release one wrote during the last deploy. The old writer and the old webhook message go away, and a plain row is no longer cached.

**The old reader stays.** Three normal paths can leave a readable row in the old format after release three: the Helm job that runs after the pods, an install that skipped release two, and the documented `docker rollout` path. Such a row stays readable, moves at its next write, and the start of the API warns with the count. With KMS the reader is refused anyway (decision 4). Its removal is a separate, later cleanup.

### The command

`python -m entrypoints.secret_data_keys`, with one of:

- `status`: counts per format and per master key, and how many rows in the old format are readable. No values. The counts do not depend on `AGENTA_SECRETS_LOCAL_KEY_ALLOWED`.
- `replace [--organization <id>] [--master-key local]`: the operation of decision 7. Every selected organization gets a new data key, also one that has moved before. It uses the configured master key, or the local one with `--master-key local`. It prints which one.
- `restore-old-format [--organization <id>]`: back to `AGENTA_CRYPT_KEY`. It exists in release one only, because release two creates a data key at the next write. It refuses to run while the KMS setting is on.

The data migration calls the same operation, but only for organizations with a readable row in the old format.

`replace` does not change `AGENTA_CRYPT_KEY`. An operator who changes that value on an install with the local master key gives the command the former value in `AGENTA_CRYPT_KEY_FORMER`. Only the command reads this variable, and only to open. For a data key it chooses by the id in `master_key_name`. For a value in the old format it tries the current value, then the former one. Reads fail from the change until the command ends, so the docs say to stop the API and the workers first.

To change the KMS key: turn `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` on, run `replace --master-key local`, change the KMS setting, run `replace`, and turn it off again. In between, the data keys depend on `AGENTA_CRYPT_KEY`, and so does each database backup from that time. The command refuses `--master-key local` when KMS is set and `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` is off.

On Kubernetes, the docs run the command as a job of its own with the identity of the migration job, so its log lines reach the log store.

Before it commits an organization, the command unwraps the new key through the master key, decrypts every value and compares it with the value it read.

### Order for an install with KMS

1. Before: one service account per workload, the KMS right for the key users only, the Data Access log, the alarms.
2. Release one runs everywhere.
3. Set the KMS key name on all key users, with `AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true`. The chart sets both from one place.
4. Run `replace` for one organization of your own, then for all.
5. When `status` shows zero local data keys and zero readable rows in the old format, turn `AGENTA_SECRETS_LOCAL_KEY_ALLOWED` off.

The release that moves the rest then finds nothing to do. So the start of KMS and a release are two separate events.

### Way back

| Point | Way back |
| --- | --- |
| Release one, nothing moved | Deploy the former release. |
| KMS is the problem | Set `AGENTA_SECRETS_LOCAL_KEY_ALLOWED=true`, run `replace --master-key local` until `status` shows no KMS-wrapped data key, then remove both settings. This needs KMS to answer. |
| After a move, in release one, without KMS | `restore-old-format`, then deploy the former release. |
| Release two | Deploy release one. It reads the new format and both webhook messages. |
| Release three | Deploy release two. After that, the way back of release two. |

The upgrade page says that each of the first two releases must run on every pod before the next one starts. An install that skips release one has a gap during a rolling deploy: the old pods cannot read the rows that moved, until they stop. An install that skips release two can lose queued webhook deliveries. No stored secret is lost in either case. `run.sh` stops the old containers first and has no gap. The `docker rollout` path has the same gap as a rolling deploy.
