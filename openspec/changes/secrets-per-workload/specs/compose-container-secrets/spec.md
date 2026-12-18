## ADDED Requirements

### Requirement: Each container names its own variables

Each container in the Compose files (`docker-compose*.yml` in the `oss` and `ee` folders under `hosting/docker-compose`) SHALL name the variables it reads. No container SHALL load the env file whole with `env_file`, and no container SHALL mount the env file, its folder or a folder that holds it.

#### Scenario: Cron

- **WHEN** the OSS stack starts from an env file that sets every key
- **THEN** the cron container holds `AGENTA_AUTH_KEY` and no database password, `AGENTA_CRYPT_KEY` or model provider key

#### Scenario: env_file comes back

- **WHEN** a change gives a container an `env_file` entry
- **THEN** the CI check fails

### Requirement: A CI check compares Compose with the chart key lists

A CI check SHALL parse every Compose file and fail when a container reads a key that is not on the chart key list of its workload, or gets a connection string without the password key on that list. A container with no workload in the chart SHALL have a fixed set of keys in the check. The check SHALL fail when a Compose file uses top-level `secrets`, `configs` or `include`, which it does not read.

#### Scenario: A key outside the list

- **WHEN** a change adds `SMTP_PASSWORD` to the cron container
- **THEN** the check fails and names the container and the key

#### Scenario: A key inside another value

- **WHEN** a container field other than `environment` holds `${AGENTA_CRYPT_KEY}` and the key is not on the list
- **THEN** the check fails

#### Scenario: A new container

- **WHEN** a Compose file adds a container that has no row in the table from container to workload
- **THEN** the check fails

#### Scenario: The chart list changes

- **WHEN** a change removes a key from a chart key list and a Compose container still reads it
- **THEN** the check fails

#### Scenario: The api container and a model provider key

- **WHEN** a change gives the api container `OPENAI_API_KEY`
- **THEN** the check fails

#### Scenario: A top-level section the check does not read

- **WHEN** a Compose file adds a top-level `include`
- **THEN** the check fails

#### Scenario: The runner's Daytona key

- **WHEN** the runner container reads `AGENTA_RUNNER_DAYTONA_API_KEY`
- **THEN** the check passes, because Compose reads this key from the env file and the chart reads it through a setting

### Requirement: The workers can reach the runner

In Compose, both worker containers SHALL get `AGENTA_RUNNER_TOKEN` and a runner address with a default that is not empty.

#### Scenario: A worker without the runner address

- **WHEN** a worker container has the runner address with an empty default
- **THEN** the check fails

### Requirement: Only the traefik container mounts the Docker socket

In every Compose file, only the traefik container SHALL mount `/var/run/docker.sock`.

#### Scenario: The SSL file

- **WHEN** the SSL Compose file is parsed
- **THEN** the api, both workers, cron and the migration job have no Docker socket mount

#### Scenario: A new mount

- **WHEN** a change mounts the Docker socket into another container
- **THEN** the check fails

### Requirement: The check refuses shared namespaces and added privileges

The CI check SHALL fail when a container shares the process, IPC or network namespace of the host or of another container, runs privileged, uses `volumes_from`, or, sets `cap_add`, `devices` or `security_opt`. The one exception is the runner container, with the fixed values that the check holds.

#### Scenario: Host process namespace

- **WHEN** a change sets `pid: host` on a container
- **THEN** the check fails

#### Scenario: An added capability outside the runner

- **WHEN** a change sets `cap_add` on the api container
- **THEN** the check fails

### Requirement: The check refuses host paths and shared volumes

The CI check SHALL fail when a container mounts a host path that is not a file or folder of the repository and is not on the check's fixed list, or a named volume that another container also mounts, that has any definition other than an empty one, or that the file does not define.

#### Scenario: A volume with two containers

- **WHEN** a change mounts one named volume into two containers
- **THEN** the check fails

### Requirement: Preserve file-only secrets

For secrets previously supplied only by service `env_file`, the file selected by `run.sh` or `--env-file` SHALL win. Before interpolation, reject conflicting exports. Never fill gaps from the shell. Missing or empty required entries SHALL fail. Absent optional entries SHALL stay absent. Diagnostics SHALL show names only, never values, derived strings or environment dumps.

#### Scenario: Two different dummy encryption keys

- **WHEN** the shell and selected file set different valid dummy values for `AGENTA_CRYPT_KEY`, or the shell exports an empty value against a valid file value
- **THEN** the launcher refuses to start any job or container and reports only the conflicting name

#### Scenario: Missing file entry

- **WHEN** the file lacks `AGENTA_CRYPT_KEY` and the shell supplies it
- **THEN** preflight rejects the shell substitution before migration

#### Scenario: Consistent sources

- **WHEN** the shell omits the key or matches the file
- **THEN** Alembic, API and both workers receive the file value under `AGENTA_CRYPT_KEY`

### Requirement: Verify the merged Compose configuration

CI SHALL check the merged model for every supported OSS and EE combination and profile, including inheritance and overrides. Use distinct dummy values to check allowed reads and required destinations against the workload-secret-keys matrix, including Turnstile, connections and aliases. Deployment SHALL check required inputs before migration or startup.

#### Scenario: Missing or misdirected value

- **WHEN** the API loses its encryption key, services loses the shared runtime key or SuperTokens gets another value as `API_KEYS`
- **THEN** the merged model check fails even if every source key is allowed

#### Scenario: Residual access

- **WHEN** payment, channel and license settings are present
- **THEN** acceptance SHALL record residual access by API, both workers, cron and Alembic by variable name only. The cron restriction covers platform keys only

### Requirement: Recover an upgrade

Helm and Compose upgrades SHALL follow the recovery procedure in the design. Operators SHALL verify the recovery point and previous configuration before migration and verify schema and encryption compatibility before reverting.

#### Scenario: Failure before migration

- **WHEN** preflight finds a changed encryption key
- **THEN** stop writes, keep the previous release and verify the original key and an existing encrypted record before resuming

#### Scenario: Failure after migration

- **WHEN** migration writes are incompatible with the previous release
- **THEN** stop writes, restore compatible data, reconcile later writes and verify recovery before reopening traffic
