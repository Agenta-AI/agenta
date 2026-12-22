## ADDED Requirements

### Requirement: Private port
The API process SHALL listen on a private port (`AGENTA_API_PRIVATE_PORT`, default `8001`) that serves only the admin routes and the maintenance routes.

#### Scenario: A public route on the private port
- **WHEN** a request for a public route (for example `/health`) arrives on the private port with a valid key
- **THEN** the answer is `404 {"detail":"Not Found"}`

#### Scenario: Any other port
- **WHEN** a request arrives on the public port, or on a connection with no known local port
- **THEN** the public app answers it, as before this change

#### Scenario: A WebSocket on the private port
- **WHEN** a client opens a WebSocket on the private port
- **THEN** the API closes it and logs the refusal

#### Scenario: An install that binds one port
- **WHEN** the API runs with one port (the dev Compose stacks, Railway)
- **THEN** the private routes are reachable only when both test-stack settings are on, and the dev Compose stacks turn both on

#### Scenario: No description of the private routes
- **WHEN** a client asks the private port for the API description or the docs pages
- **THEN** the answer is `404 {"detail":"Not Found"}`

### Requirement: One key for each route class
On the private port, `AGENTA_ADMIN_KEY` SHALL open only the admin routes and `AGENTA_MAINTENANCE_KEY` SHALL open only the maintenance routes, sent as one `Authorization: Access <key>` header.

#### Scenario: The admin key on an admin route
- **WHEN** a request with the admin key calls `POST /admin/simple/accounts/` on the private port
- **THEN** the route handles the request

#### Scenario: The maintenance key on a maintenance route
- **WHEN** a request with the maintenance key calls `POST /admin/telemetry/heartbeat` on the private port
- **THEN** the route handles the request

#### Scenario: A key on a route of the other class
- **WHEN** a request with the maintenance key calls an admin route, or a request with the admin key calls a maintenance route
- **THEN** the answer is `404 {"detail":"Not Found"}`, also for a wrong method or a bad body

### Requirement: One answer without a valid key
A request on the private port without a valid key SHALL get `404 {"detail":"Not Found"}` before any route is matched and before the body is read.

#### Scenario: Missing, wrong or old key
- **WHEN** a request on the private port has no `Authorization` header, a wrong key, another scheme, two `Authorization` headers, or `AGENTA_AUTH_KEY`
- **THEN** the answer is `404 {"detail":"Not Found"}` with no `Allow` and no `WWW-Authenticate` header

#### Scenario: Wrong method or bad body without a key
- **WHEN** a request without a valid key uses a method that the route does not have, or sends a body that the route would refuse
- **THEN** the answer is the same 404, not 405 and not 422

#### Scenario: The refusal is logged
- **WHEN** the private port refuses a request for its key, or a valid key asks for a path that its class does not have
- **THEN** the API writes a log event with the path, the method and a fixed reason, and never the key

### Requirement: The public port keeps today's behaviour
In this release the public port SHALL keep serving every `/admin/` route with `AGENTA_AUTH_KEY`, and SHALL NOT accept the two new keys.

#### Scenario: The old key on the public port
- **WHEN** a scheduled job or an operator script calls an `/admin/` route on the public port with `AGENTA_AUTH_KEY`
- **THEN** the route handles the request, as before this change

#### Scenario: A null dry run
- **WHEN** an account delete request sends a null `dry_run`, or an account create request sends a null `options.dry_run`, on either port
- **THEN** the API answers 422 and does not run the request. The public port accepted this before, and a null counted as `false`

#### Scenario: A new key on the public port
- **WHEN** a request with the admin key or the maintenance key calls an `/admin/` route on the public port, and the test-stack setting is off
- **THEN** the answer is `404 {"detail":"Not Found"}`

### Requirement: Start checks for the two keys
The API SHALL refuse to start when `AGENTA_ADMIN_KEY` or `AGENTA_MAINTENANCE_KEY` is unset, the placeholder `replace-me`, shorter than 32 characters, or has white space around it.

#### Scenario: A missing key
- **WHEN** the API starts without `AGENTA_ADMIN_KEY`
- **THEN** it stops with a message that names the variable and never a value

### Requirement: A new key has a value of its own
The API SHALL refuse to start when one of the two new keys equals the other, or equals `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, `AGENTA_SERVICES_INTERNAL_KEY` or `AGENTA_RUNNER_TOKEN`.

#### Scenario: The old key copied into a new key
- **WHEN** the API starts with `AGENTA_ADMIN_KEY` equal to `AGENTA_AUTH_KEY`
- **THEN** it stops with `AGENTA_ADMIN_KEY must not have the value of AGENTA_AUTH_KEY.`

### Requirement: Test-stack setting
With both `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED` and `AGENTA_TEST_STACK_ENABLED` on, the API SHALL also serve the private routes on the public port, with the same key rules, and SHALL refuse to start when `STRIPE_API_KEY` is a live key.

The test-stack marker `AGENTA_TEST_STACK_ENABLED` SHALL default to false.

#### Scenario: Missing test-stack marker
- **WHEN** `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED` is on and `AGENTA_TEST_STACK_ENABLED` is off or unset
- **THEN** the API refuses to start with a message that names both variables

#### Scenario: A new key on the public port of a test stack
- **WHEN** both settings are on and a request with the admin key calls an admin route on the public port
- **THEN** the route handles the request

#### Scenario: The old key on a test stack
- **WHEN** both settings are on and a request with `AGENTA_AUTH_KEY` calls an `/admin/` route on the public port
- **THEN** the public app handles it, as with the setting off

#### Scenario: A live Stripe key
- **WHEN** the API starts with both settings on and `STRIPE_API_KEY` starts with `sk_live_` or `rk_live_`
- **THEN** it stops with a message that names the setting

#### Scenario: The Helm chart
- **WHEN** an operator sets either test-stack variable in `api.env` or `api.extraEnv`
- **THEN** the chart refuses to render, and a rendered api container always has `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED=false`

### Requirement: Only the api holds the keys
In Compose, Helm and Railway, only the `api` container SHALL receive `AGENTA_ADMIN_KEY` and `AGENTA_MAINTENANCE_KEY`.

#### Scenario: Compose
- **WHEN** a Compose stack of the release starts
- **THEN** the `api` container requires both keys, every other container that loads the env file has both names blank, and no stack publishes the private port or routes a proxy to it

#### Scenario: Helm
- **WHEN** the chart renders
- **THEN** only the api Deployment references the two keys, and the admin key comes from a Secret of its own (`<release>-admin-key`, or `secrets.existingAdminKeySecret` with `secrets.existingSecret`)

#### Scenario: Shared Secret with the bundled PostgreSQL
- **WHEN** `secrets.existingSecret` is used with the bundled PostgreSQL and `postgresql.auth.usePasswordFiles` is not `false`
- **THEN** the PostgreSQL pod mounts the whole shared Secret, which includes `AGENTA_MAINTENANCE_KEY` but never `AGENTA_ADMIN_KEY`. This is a documented limit of this step, and the docs tell operators to set the value to `false`

#### Scenario: Runner sandbox
- **WHEN** a credential binding names `AGENTA_ADMIN_KEY` or `AGENTA_MAINTENANCE_KEY`
- **THEN** the runner refuses to pass it to a sandbox

### Requirement: Reach of the private port in Kubernetes
The chart SHALL expose the private port only through the ClusterIP Service `<release>-api-private`, SHALL never name that Service in an Ingress, and with `networkPolicy.enabled` SHALL allow connections to the private port only from the cron pods of the release.

#### Scenario: Ingress values name the private Service
- **WHEN** the ingress values contain the name of the private Service
- **THEN** the chart refuses to render

#### Scenario: Equal ports
- **WHEN** `api.privatePort` equals `api.port`
- **THEN** the chart refuses to render

#### Scenario: NetworkPolicy on
- **WHEN** `networkPolicy.enabled` is true
- **THEN** the policy of the api pods keeps the public port open to every source and opens the private port only to pods with the cron component label

### Requirement: Access line of the private port
The private app SHALL write one access line for every HTTP request, with `listener_kind`, and `AGENTA_LOGGING_ACCESS_ENABLED` SHALL NOT turn that line off.

#### Scenario: A served admin call
- **WHEN** the admin key calls an admin route on the private port
- **THEN** the line has `listener_kind=private`, `credential_kind=admin` and the route template, and no key value

#### Scenario: A refused call
- **WHEN** the private port refuses a request without a valid key
- **THEN** the line has `listener_kind=private`, `credential_kind=none`, `refusal_reason=invalid_credential` and status 404

#### Scenario: A served maintenance call
- **WHEN** the maintenance key calls a maintenance route on the private port
- **THEN** the line has `listener_kind=private` and `credential_kind=maintenance`

#### Scenario: The old key on the public port
- **WHEN** `AGENTA_AUTH_KEY` calls an `/admin/` route on the public port
- **THEN** the line has `credential_kind=auth_key`
