# Design: secrets per workload

## Words

- **Workload**: one of the nine parts of the chart that have a key list: `api`, `services`, `workerStreams`, `workerQueues`, `cron`, `alembic` (the migration job), `webMobile` (web; the Compose container `web-mobile`), `agentRunner` (the runner; the Compose container `runner`) and `supertokens`. The bundled data stores (the database, Redis and the object store) are not workloads in this sense.
- **Platform Secret**: the Kubernetes Secret that holds the platform's credentials. It is the chart's own Secret, or the one that `secrets.existingSecret` names.
- **Key**: one key of the platform Secret, for example `POSTGRES_PASSWORD`. The bundled database has its own Secret with the same password (the bundled database Secret). In every rule, a read of that Secret counts as a read of `POSTGRES_PASSWORD`.
- **Variable**: one environment variable of a container. A variable can read a key under another name. In Compose there is no Secret: a variable reads a key when it takes its value from the env file entry with the name of that key.
- **Model provider keys**: the keys that `llm.*` writes, and the keys of the legacy map `secrets.llmProviders`.
- **Sign-in provider keys**: the keys that `identity.*` writes, and the keys of the legacy map `secrets.oauth`.
- **A runner is set**: the chart runs the runner, or `agentRunner.externalUrl` names one.
- **Key list**: the keys that one workload may read, in `secretAccess.keys.<workload>`. It holds keys, not variables.
- **Connection string**: one of eight variables that hold an address with a password in it. The requirement "A connection string follows its password" names them.
- **Operator-setting failure**: the render failure for an operator setting that gives a workload a key outside its key list. `secretAccess.enforce: false` (the switch) turns only this failure off.
- **Required-key failure**: the render failure for a key list that leaves out a required key. No switch turns it off.

## Context

Before this change, the chart renders one shared environment block into the api, both workers, cron and the migration job, and web reads three keys that its entrypoint does not use. Services already has its own list of variable names (`agenta.servicesCommonEnv`). The chart does not compare an operator's `extraEnv` or `envFrom` with any list. In Compose, most containers load the whole env file, and services and the runner already name their variables.

## Goals / Non-Goals

**Goals**

- Each workload gets the keys on its key list and no other key of the platform Secret, apart from the public certificate key that the chart mounts as a volume. Bundled PostgreSQL is outside this guarantee and can mount the whole existing platform Secret. Use a database-only Secret where supported or external PostgreSQL for isolation.
- A mistake in an operator's values fails the render. It does not pass silently.
- Compose follows the same key lists, and a CI check keeps the two in step.

**Non-Goals**

- The split of the platform Secret into one Secret per workload. Later change.
- One service account per workload. Later change.
- A list per workload for credentials outside the platform Secret (payment, chat channels, the license key in Compose).
- A change to how any workload uses a key. Web still gets the values of keys that its entrypoint only tests for presence. Flags in their place are a later change.

## Decisions

### 1. The lists hold keys, not variables

| Option | Trade-off |
| --- | --- |
| **A list of keys of the platform Secret per workload** | A variable under another name cannot go around the list. The chart's shared templates can stay shared, because a filter applies the list after them. |
| A list of variable names per workload | A variable with a new name that reads an unlisted key passes. |
| One template per workload, no list | No filter needed, but nothing stops an operator setting, and the block is copied nine times. |

The filter (`agenta.secretAccess.filter`) takes the environment that a shared template built and drops each entry that reads a key outside the key list.

### 2. A connection string follows its password

A connection string can hold the password as plain text when the operator gives a full address. The rule therefore looks at the variable name, not at the value.

### 3. The operator-setting failure is on by default, with one switch

| Option | Trade-off |
| --- | --- |
| **On by default (`secretAccess.enforce: true`), with a switch for one release** | An upgrade fails for an operator whose values give a workload a key outside its list. The message names the setting, the key and the list to change. |
| Off by default for one release | The same mistake passes silently, and most operators never turn the check on. |

The switch does not widen a list. The filter and the connection-string rule always apply to the chart's own templates, and the required-key failure always applies. With the switch off, a connection string that the operator sets in `env` or `extraEnv` passes, and a key that `extraEnv` or `envFrom` reads passes too. When Daytona is enabled, a missing or filtered credential is a required-key failure. Otherwise the key that `agentRunner.providers.daytona.apiKeySecretRef` names does not: a chart template renders it, so the filter still leaves it out. When the switch is off, the chart install notes (`NOTES.txt`) show a warning. The switch is meant to give an operator one release of time. This change does not decide when the switch goes away.

### 4. Some keys are required on a list

The "Required keys" matrix in workload-secret-keys applies to enabled workloads in Helm and Compose. Render checks use the unfiltered configuration. Both switch settings reject missing list entries. Before hooks, automatic migrations or rollout, check the final variable mappings and resolve nonempty values from planned data and live existing or external Secrets. Stop if resolution fails. Report names only.

API and each worker need authentication, encryption, PostgreSQL and both Redis connections. API needs the runtime key and services needs the same key for write-only grants. Cron uses the API authentication key. Alembic needs PostgreSQL, the original encryption key for encrypted data migrations and volatile Redis for EE migration ee0000000007. The bundled SuperTokens key-check init and main containers need the API's SuperTokens key as `API_KEYS`. Only main needs the database connection. The port probe needs no credentials. Check the actual runner token reference on every client and the bundled runner. Check Daytona when enabled.

Either Turnstile input requires the pair. The API verifies tokens and the current web entrypoint needs the same secret to expose the site key. Reject either omission, including optional references. With neither input, disable both sides. Replace presence checks with public flags in a follow-up and remove raw web grants then.

### 5. Compose reads the chart key lists

| Option | Trade-off |
| --- | --- |
| **The chart key lists are the one source. A CI check compares each Compose file with them.** | One place to change a list. The check holds one table from Compose container to workload. |
| A second set of lists for Compose | Two sources that drift apart. |
| A script that splits the env file into one file per container | Generated copies of secret values on disk. |

For secrets previously supplied only by service `env_file`, preserve the selected file. Read it independently of shell overrides. Reject differing exports (including empty overrides) before migration or startup. Never fill a missing entry from the shell. Reject missing or empty required values. Pass only selected values to Compose and report names only. Check the merged model against distinct dummy inputs for each edition and profile. Compare approved chart lists separately from actual reads and required destinations.

The check has two fixed exceptions to "the chart key lists are the one source". The Compose runner also reads `AGENTA_RUNNER_DAYTONA_API_KEY`, which the chart reads through a setting. A container with no workload in the chart (for example a data store or traefik) has a fixed set in the check.

### 6. The bundled Redis and object store have no key list

The chart's own templates for Redis and the object store take no operator `extraEnv` and read only their own fixed keys. A list would add a setting that nobody should change. The chart test pins their exact keys.

### 7. The legacy maps are named as a whole

`secrets.oauth` and `secrets.llmProviders` have key names that the operator chooses. A key list names the map (`secrets.oauth`) and gets its keys. A map entry with the name of a key that the chart writes for another purpose does not count, so a map cannot widen a list.

## Risks / Trade-offs

- A key list that is too short makes a workload start without a key it needs. The matrix covers startup and the named feature paths. For other keys, the operator adds the key to the list and deploys again.
- The bundled database comes from a subchart. The key lists, the filter and the operator-setting failure do not cover the subchart's own settings. With `secrets.existingSecret`, the bundled database pod mounts that Secret as files. An install that needs the lists to hold for the database too uses an external database.
- In Compose, the traefik container has the Docker socket on purpose, and the runner container has an added capability, a device and a relaxed security profile for its sandbox. The check allows those fields only on the runner container, with fixed values.
- With `serviceAccount.create: false`, or with objects in `extraObjects`, the workloads use a service account and permissions that the operator owns. The chart does not check them.
- The rules look at the platform Secret, the bundled database Secret and the eight connection-string names. They do not see a copy of a secret value in another Secret, or a password in a variable with another name.
- The Compose check covers keys of the platform Secret and connection strings. Other credentials in the env file are outside it (see Non-Goals).
- The api no longer gets model provider keys. A test fails when API code starts to read one, so the list and the code cannot drift apart silently.

## Migration

- Helm: an operator whose values read a platform Secret key through `extraEnv`, `envFrom` or `agentRunner.providers.daytona.apiKeySecretRef` adds that key to the key list of the workload, or reads single keys in place of `envFrom`. An operator who sets a connection string in `env` or `extraEnv` adds its password key to the list. A list that an operator sets replaces the default list as a whole, so the operator copies the default and adds to it. To get time, the operator sets `secretAccess.enforce: false` for one release. The switch does not cover the runner's Daytona setting or a required key. An operator with `agentRunner.providers.daytona.apiKeySecretRef` on a key of the platform Secret adds that key to the `agentRunner` list before the upgrade. An operator whose `agentRunner.auth.tokenSecretRef` names another key of the platform Secret adds that key to the `agentRunner`, `api`, `services`, `workerStreams` and `workerQueues` lists before the upgrade.
- Compose: an operator who relied on the env file to pass an extra variable to a container names it in an override file.
- Operators with their own values files keep their own key lists there. The cloud's own values list their keys.
- The upgrade page of the docs describes these steps.

### Recovery

Before hooks or Compose migration, record the previous Helm revision and values, Compose files, profiles, overrides, image versions and secure references to original secret versions. Protect saved configuration. Verify a restorable database recovery point. If preflight fails, leave the prior release in place. Stop writes on key mismatch or failure after migration. Check schema compatibility and decrypt an existing record with the original key before reverting.

If writes are incompatible, preserve later changes, restore the recovery point and reconcile later writes against the compatible schema and keys. Roll back Helm to the recorded revision or recreate Compose containers with the saved configuration, images and secret versions. Reversion can restore broad credential access and SSL Docker socket mounts. Review that exposure before restart. Verify an existing encrypted record, sign-in, jobs on both workers and authenticated cron calls before resuming traffic.
