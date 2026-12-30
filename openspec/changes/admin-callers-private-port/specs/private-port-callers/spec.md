## ADDED Requirements

### Requirement: Scheduled jobs use the private port
Each cron script SHALL call `AGENTA_API_PRIVATE_URL` (default `http://api:8001`) and SHALL send `AGENTA_MAINTENANCE_KEY` as the access key.

#### Scenario: A scheduled job runs
- **WHEN** supercronic starts one of the eight scripts
- **THEN** the script calls its maintenance route on the private address with `Authorization: Access <maintenance key>`

#### Scenario: No key
- **WHEN** `AGENTA_MAINTENANCE_KEY` is empty or `replace-me`
- **THEN** the script names the variable, sends no request and exits with an error

#### Scenario: Process arguments
- **WHEN** a script sends its request
- **THEN** the key is in the arguments of no process

### Requirement: The server owns the refresh window
`POST /admin/triggers/schedules/refresh` and `POST /admin/evaluations/runs/refresh` SHALL run the minute before the current minute of the server's UTC clock and SHALL ignore a window that the caller sends.

#### Scenario: Old cron container
- **WHEN** a caller sends `trigger_interval` and `trigger_datetime`
- **THEN** the route ignores both and runs the window of the server clock

### Requirement: A refresh window runs once
Each refresh route SHALL run at most once for each minute, across all API processes.

#### Scenario: Second call in the same minute
- **WHEN** a route is called again in a minute it already ran
- **THEN** it does nothing, answers `{"status": "skipped"}` and logs the job and the minute, without a key

#### Scenario: Next minute
- **WHEN** the route is called in the next minute
- **THEN** it runs the next window

#### Scenario: Redis does not answer
- **WHEN** the route cannot claim the minute because Redis does not answer
- **THEN** it does not run, logs an error and answers 500

### Requirement: Holders of the maintenance key
In Compose, Helm and Railway, only the `api` and `cron` containers SHALL receive `AGENTA_MAINTENANCE_KEY`, only `api` SHALL receive `AGENTA_ADMIN_KEY`, and `cron` SHALL NOT receive `AGENTA_AUTH_KEY` by default.

#### Scenario: Default install
- **WHEN** a stack starts with the default settings
- **THEN** the cron container holds the maintenance key and the private address, and no other platform key that opens an admin route

#### Scenario: A Helm install with its own cron list
- **WHEN** an operator's `secretAccess.keys.cron` holds only `AGENTA_AUTH_KEY`
- **THEN** the chart refuses to render and names the list and the missing key

#### Scenario: Cron on Railway
- **WHEN** `configure.sh` or the preview script has run
- **THEN** the cron service holds the private address and the maintenance key, and no other name that the template gives to a service

### Requirement: Cron has an API to call
The Helm chart SHALL refuse to render an enabled cron without `AGENTA_API_PRIVATE_URL` in `cron.env` or `cron.extraEnv` when the release has no API, or when one of the two sets `AGENTA_API_INTERNAL_URL`.

#### Scenario: A release without an API
- **WHEN** `api.enabled` is false, cron is enabled and cron has no private address of its own
- **THEN** the render fails and names `cron.env.AGENTA_API_PRIVATE_URL` and `cron.enabled=false`

#### Scenario: The old address
- **WHEN** `cron.env` sets `AGENTA_API_INTERNAL_URL` and not `AGENTA_API_PRIVATE_URL`
- **THEN** the render fails and names the new setting

### Requirement: Tests use the admin key
The test runners and fixtures SHALL read `AGENTA_ADMIN_KEY` to create accounts and SHALL NOT fall back to `AGENTA_AUTH_KEY`.

#### Scenario: Only the old key is set
- **WHEN** a live test run has `AGENTA_AUTH_KEY` and no `AGENTA_ADMIN_KEY`
- **THEN** the run stops with a message that names `AGENTA_ADMIN_KEY`
