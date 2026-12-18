## ADDED Requirements

### Requirement: One key list per workload

The chart SHALL hold one key list per workload in `secretAccess.keys.<workload>`, for `api`, `services`, `workerStreams`, `workerQueues`, `cron`, `alembic`, `webMobile`, `agentRunner` and `supertokens`.

#### Scenario: Unknown workload name

- **WHEN** an operator sets `secretAccess.keys.worker` (a name that is not a workload)
- **THEN** the render fails on the values schema

#### Scenario: A list is missing

- **WHEN** the values hold no list for a workload that the chart renders
- **THEN** the render fails with a message that names `secretAccess.keys.<workload>`

#### Scenario: An operator list replaces the default

- **WHEN** an operator sets `secretAccess.keys.cron` to two keys including `AGENTA_AUTH_KEY`
- **THEN** the cron workload may read those two keys and no key of the default list that is not among them

### Requirement: A workload gets no key outside its key list

The chart's own templates SHALL leave out of every container of a workload, init containers included, every variable that reads a key of the platform Secret that is not on the key list of that workload. An operator setting is the subject of the requirement "The render fails for a key outside the list". The value of such a key SHALL NOT appear anywhere else in a container of the workload. The one exception is the certificate volume of the next requirement.

#### Scenario: Shared template, short list

- **WHEN** the chart renders cron with the default lists
- **THEN** no container of the cron pod has a variable that reads a key other than `AGENTA_AUTH_KEY`

#### Scenario: The switch does not widen a list

- **WHEN** `secretAccess.enforce` is `false`
- **THEN** each workload still gets only the keys on its key list from the chart's own templates

#### Scenario: The bundled database Secret

- **WHEN** a variable reads the password from the bundled database Secret and the connection is optional and the key list has no `POSTGRES_PASSWORD`
- **THEN** the chart leaves that variable out

#### Scenario: A value outside a variable

- **WHEN** the chart renders with a known test value for each key
- **THEN** the value of an unlisted key is in no variable value, command, argument, probe or hook of the workload

### Requirement: No workload mounts the platform Secret as a volume

The chart's own templates SHALL NOT mount the platform Secret as a volume into a workload, with one exception: the single key `REDIS_DURABLE_CA_CERT`, a public certificate that is on no key list.

#### Scenario: Default render

- **WHEN** the chart renders with every optional secret on
- **THEN** the only volume of the platform Secret in a workload is the one item `REDIS_DURABLE_CA_CERT`

### Requirement: A connection string follows its password

A workload SHALL get `POSTGRES_URI`, `POSTGRES_URI_CORE`, `POSTGRES_URI_TRACING`, `POSTGRES_URI_SUPERTOKENS` or `POSTGRESQL_CONNECTION_URI` only when its key list has `POSTGRES_PASSWORD`, `REDIS_URI` or `REDIS_URI_VOLATILE` only with `REDIS_VOLATILE_PASSWORD`, and `REDIS_URI_DURABLE` only with `REDIS_DURABLE_PASSWORD`.

#### Scenario: Cron has no database password

- **WHEN** the chart renders cron with the default lists
- **THEN** the cron pod has none of the eight connection strings

#### Scenario: An operator address with a password inside

- **WHEN** an operator sets a full external Postgres address with a password in it
- **THEN** only the workloads whose key list has `POSTGRES_PASSWORD` get that address

### Requirement: The render fails for a key outside the list

The render SHALL fail when an operator setting gives a workload a key that is not on its key list. The settings are `extraEnv`, `envFrom`, `agentRunner.providers.daytona.apiKeySecretRef`, and a connection string in `env` or `extraEnv`.

#### Scenario: extraEnv reads an unlisted key

- **WHEN** `cron.extraEnv` reads `AGENTA_CRYPT_KEY` from the platform Secret and the cron list does not have it
- **THEN** the render fails, and the message names the setting, the key and `secretAccess.keys.cron`

#### Scenario: envFrom loads the whole Secret

- **WHEN** a workload's `envFrom` names the platform Secret
- **THEN** the render fails, and the message says to read single keys with `extraEnv`

#### Scenario: The runner's Daytona key setting

- **WHEN** `agentRunner.providers.daytona.apiKeySecretRef` names a key of the platform Secret that is not on the `agentRunner` list
- **THEN** the render fails

#### Scenario: A connection string in env

- **WHEN** `cron.env` or `cron.extraEnv` sets `POSTGRES_URI_CORE` and the cron list has no `POSTGRES_PASSWORD`
- **THEN** the render fails

#### Scenario: The bundled database Secret in an operator setting

- **WHEN** `cron.extraEnv` or `cron.envFrom` reads the bundled database Secret and the cron list has no `POSTGRES_PASSWORD`
- **THEN** the render fails

#### Scenario: Another Secret

- **WHEN** `extraEnv` reads a key from a Secret that is not the platform Secret and not the bundled database Secret
- **THEN** the render passes

### Requirement: One switch turns the operator-setting failure off

`secretAccess.enforce` SHALL default to `true`. Required inputs always take precedence. When it is `false`, the render SHALL NOT fail solely for a key outside the list in an operator setting, and the chart install notes SHALL show a warning.

#### Scenario: One release of time

- **WHEN** an operator sets `secretAccess.enforce: false` and `api.envFrom` names the platform Secret
- **THEN** the render passes and the install notes show the warning

#### Scenario: Required keys stay

- **WHEN** `secretAccess.enforce` is `false` and the `supertokens` list has no `POSTGRES_PASSWORD`
- **THEN** the render fails

### Requirement: Required keys

For each enabled workload the render SHALL reject a replacement list missing any applicable key below, with either value of `secretAccess.enforce`. Conditions depend on the selected features and migration path before filtering. Disabled workloads impose no list requirement. Compose SHALL deliver the same required inputs to the corresponding enabled containers.

#### Scenario: Enabled workloads

- **WHEN** the deployment selects workloads and features
- **THEN** each enabled consumer receives the applicable inputs in this matrix

| Consumer | Required inputs and conditions |
| --- | --- |
| api | `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, `AGENTA_SERVICES_INTERNAL_KEY`, PostgreSQL and both Redis connections. Require `SUPERTOKENS_API_KEY` for authenticated SuperTokens, including bundled core. |
| workerStreams | `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, PostgreSQL and both Redis connections |
| workerQueues | `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, PostgreSQL and both Redis connections |
| services | `AGENTA_SERVICES_INTERNAL_KEY` matching the API for write-only grants |
| cron | `AGENTA_AUTH_KEY` matching the API for admin calls |
| alembic (migration) | PostgreSQL and `AGENTA_CRYPT_KEY` for upgrades that can process encrypted records (including c3b2a1d4e5f6). Require volatile Redis for EE paths including ee0000000007. Assume these paths apply if migration history is unknown for the edition. PostgreSQL is always required. |
| supertokens init (bundled `check-api-key`) | `SUPERTOKENS_API_KEY` as `API_KEYS` for key validation only. The separate `wait-for-postgres` port probe receives no credentials. |
| supertokens main (bundled) | `POSTGRES_PASSWORD` for `POSTGRESQL_CONNECTION_URI` and `SUPERTOKENS_API_KEY` as `API_KEYS` matching the API |
| api and webMobile | With Turnstile, `CLOUDFLARE_TURNSTILE_SECRET_KEY` on both lists and `CLOUDFLARE_TURNSTILE_SITE_KEY` on web |
| agentRunner, api, services, workerStreams, workerQueues | The configured token key (default `AGENTA_RUNNER_TOKEN`) for each client when a runner is set and for the bundled runner itself |
| agentRunner | When Daytona is enabled, the configured Daytona key, including the actual platform key selected by `agentRunner.providers.daytona.apiKeySecretRef` |

PostgreSQL, volatile Redis and durable Redis SHALL require the respective list entries `POSTGRES_PASSWORD`, `REDIS_VOLATILE_PASSWORD` and `REDIS_DURABLE_PASSWORD` for chart connection strings. A supported complete external URI or passwordless connection needs no separate password value if no password reference is used. A supported reference to another Secret SHALL satisfy the input without adding that external key to the platform list. The bundled database Secret still counts as `POSTGRES_PASSWORD`.

#### Scenario: One omission

- **WHEN** a single applicable key is removed from one enabled consumer's list with enforcement on or off
- **THEN** rendering fails and names that workload and key, even if another consumer still has it

#### Scenario: Bundled SuperTokens

- **WHEN** the chart runs SuperTokens
- **THEN** the key-check init and main containers both receive the same nonoptional `API_KEYS` from `SUPERTOKENS_API_KEY`
- **AND** preflight rejects malformed keys before migration even though init checks again at startup

#### Scenario: Disabled dependency

- **WHEN** the install uses an external SuperTokens core
- **THEN** the bundled init and main requirements do not apply and the API still needs its configured authentication input

#### Scenario: A worker list without the runner token

- **WHEN** a runner is set, the runner token is `AGENTA_RUNNER_TOKEN` of the platform Secret, and `secretAccess.keys.workerStreams` does not have it
- **THEN** the render fails with "secretAccess.keys.workerStreams must list AGENTA_RUNNER_TOKEN"

#### Scenario: An external runner

- **WHEN** `agentRunner.externalUrl` is set and the `api` list lacks the configured platform token key
- **THEN** the render fails

#### Scenario: A runner token under another key

- **WHEN** `agentRunner.auth.tokenSecretRef` names another key of the platform Secret
- **THEN** that key is the one each of these lists must have

### Requirement: The workers get the runner token

The default key lists of `workerStreams` and `workerQueues` SHALL have `AGENTA_RUNNER_TOKEN`, and both workers SHALL get the runner address when a runner is set.

#### Scenario: Default render with a runner

- **WHEN** the chart renders with the default lists and a runner is set
- **THEN** both worker containers read `AGENTA_RUNNER_TOKEN` and have the runner address

### Requirement: Services and web have short default lists

The default `services` list SHALL hold only `AGENTA_SERVICES_INTERNAL_KEY`, `AGENTA_RUNNER_TOKEN`, `DAYTONA_API_KEY` and the model provider keys. The default `webMobile` list SHALL hold only `SENDGRID_API_KEY`, `COMPOSIO_API_KEY`, `CLOUDFLARE_TURNSTILE_SECRET_KEY` and the sign-in provider keys.

#### Scenario: Services

- **WHEN** the chart renders services with the default lists
- **THEN** services reads no `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, `SUPERTOKENS_API_KEY`, object store key, database password or Redis password, and has no connection string

#### Scenario: Web

- **WHEN** the chart renders web with the default lists
- **THEN** web reads no `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY` or `SUPERTOKENS_API_KEY`

### Requirement: Model provider keys stay with the workload that reads them

Among the default key lists, only the `services` list SHALL have the model provider keys.

#### Scenario: A self-hosted install with a provider key

- **WHEN** an operator sets `llm.openai`
- **THEN** services reads `OPENAI_API_KEY`, and the api, the workers, cron, the migration job, web and the runner do not

#### Scenario: API code starts to read a provider key

- **WHEN** code under the API reads a model provider key from the environment
- **THEN** a test fails

### Requirement: Cron and the migration job

The default `cron` list SHALL hold only `AGENTA_AUTH_KEY`. The default `alembic` list SHALL hold only `POSTGRES_PASSWORD`, `REDIS_VOLATILE_PASSWORD` and `AGENTA_CRYPT_KEY`.

#### Scenario: The migration job

- **WHEN** the chart renders the migration job with the default lists
- **THEN** the job reads those three keys and no `AGENTA_AUTH_KEY`

### Requirement: A legacy map does not widen a list

A key list entry `secrets.oauth` or `secrets.llmProviders` SHALL stand for the keys of that map, except a map key that has the name of a key the chart writes for another purpose.

#### Scenario: A map key with the name of another key

- **WHEN** `secrets.oauth` has an entry named `AGENTA_CRYPT_KEY` and the `webMobile` list has `secrets.oauth`
- **THEN** web does not read `AGENTA_CRYPT_KEY`

### Requirement: The chart gives no workload a way to read Secrets through the Kubernetes API

The chart's own templates SHALL NOT hold a Role, a ClusterRole or a binding for the service account of a workload. The service account that the chart creates SHALL have `automountServiceAccountToken: false` unless the operator sets `serviceAccount.automountServiceAccountToken: true`.

#### Scenario: No permission from the chart

- **WHEN** the chart renders with every optional secret on
- **THEN** the chart's own templates hold no Role, ClusterRole or binding for a workload's service account

#### Scenario: The chart's service account mounts no token

- **WHEN** the chart renders with every optional secret on
- **THEN** the chart's service account has `automountServiceAccountToken: false`

### Requirement: A test pins the result

A chart test SHALL render the chart with every optional secret on and compare the keys that each pod reads, through variables and through volumes, with an exact expected set. The bundled Redis and object store SHALL have an expected set too.

#### Scenario: A new key in a shared template

- **WHEN** a change adds a key to a shared template and to no key list
- **THEN** no workload gets it and the test passes

#### Scenario: A default list changes

- **WHEN** a change adds a key to a default key list without a change to the expected set
- **THEN** the test fails

#### Scenario: A new pod without an expected set

- **WHEN** a change adds a pod from the chart's own templates that reads the platform Secret and has no expected set
- **THEN** the test fails

### Requirement: Resolve required inputs before migration

Before hooks, automatic migrations or rollout, preflight SHALL check final variables including init containers against planned Secret data and live existing or external Secrets in the target namespace. Reject inaccessible or missing Secrets, missing or empty entries, optional required references, unresolved URI components and inconsistent shared values. Offline render alone is insufficient. Report workload, reference and key names only.

#### Scenario: Listed but absent

- **WHEN** a list contains a required key but the selected existing Secret lacks its value
- **THEN** preflight stops before migration with enforcement on or off

#### Scenario: External source

- **WHEN** the runner token comes from another Secret and all clients and the runner resolve the same nonempty value
- **THEN** preflight accepts that source without requiring a platform token entry

#### Scenario: Daytona would be filtered

- **WHEN** Daytona is enabled and enforcement is off and the configured platform key is unlisted
- **THEN** rendering fails before an upgrade can drop the key

### Requirement: Turnstile works on both sides

The chart and Compose SHALL treat either configured Turnstile input as a request for the pair. Web SHALL publish the public site key exactly when the API verifies tokens. The current web entrypoint SHALL receive the same nonempty secret as the API. Neither reference may be optional when configured. Only the site key may reach the browser.

#### Scenario: Incomplete pair

- **WHEN** only the site key or only the secret is configured, either list omits the secret, or either existing Secret reference fails to resolve
- **THEN** deployment stops before migration with either switch value

#### Scenario: Enabled

- **WHEN** both inputs resolve
- **THEN** web publishes the site key and the API accepts a valid token and rejects missing or invalid tokens

#### Scenario: Disabled

- **WHEN** neither input is configured
- **THEN** web publishes no site key and the API requires no token

### Requirement: Approved defaults and effective reads

Tests SHALL pin every default list independently of chart values and separately pin effective reads per container, including aliases. Both workers SHALL have exactly the following grants. The API SHALL have the same grants plus the API rows.

#### Scenario: Default grants

- **WHEN** no operator replaces the API or worker lists
- **THEN** the lists match the following consumer table exactly

| Consumers | Keys | Use |
| --- | --- | --- |
| API and both workers | `POSTGRES_PASSWORD`, `REDIS_VOLATILE_PASSWORD`, `REDIS_DURABLE_PASSWORD` | Database, cache and durable jobs |
| API and both workers | `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, `AGENTA_RUNNER_TOKEN` | Internal authentication, stored credentials and runner commands |
| API and both workers | `AGENTA_STORE_ACCESS_KEY`, `AGENTA_STORE_SECRET_KEY`, `AGENTA_STORE_SIGNING_KEY`, `AGENTA_STORE_JWT_PRIVATE_KEY` | Session file access and signing |
| API and both workers | `SENDGRID_API_KEY`, `SMTP_PASSWORD` | Mail delivery |
| API | `AGENTA_SERVICES_INTERNAL_KEY`, `SUPERTOKENS_API_KEY` | Runtime grants and session authentication |
| API | `AGENTA_AI_SERVICES_API_KEY`, `AGENTA_AI_SERVICES_REFINE_PROMPT_KEY` | AI services and prompt refinement |
| API | `LOOPS_API_KEY`, `COMPOSIO_API_KEY`, `DAYTONA_API_KEY` | Messaging, integrations and sandbox operations |
| API | `CLOUDFLARE_TURNSTILE_SECRET_KEY`, sign-in provider keys including `secrets.oauth`, `GITLAB_BASE_URL` and `GOOGLE_WORKSPACES_HD` | Token verification and provider sign-in |

#### Scenario: An unused permission

- **WHEN** a default list gains a key that no template reads
- **THEN** the independent list comparison fails even though effective reads are unchanged

### Requirement: Scope of the database exception

The workload guarantee SHALL exclude bundled PostgreSQL. Upgrade guidance SHALL warn that the subchart can mount the whole existing platform Secret. It SHALL describe the dedicated database Secret where supported and external PostgreSQL for isolation otherwise.

#### Scenario: Shared existing Secret

- **WHEN** the database mounts the existing platform Secret
- **THEN** acceptance records the full mount separately from workload reads
