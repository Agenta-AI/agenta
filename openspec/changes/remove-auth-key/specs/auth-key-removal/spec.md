## ADDED Requirements

### Requirement: The public port serves no admin route
The public port SHALL serve no admin route and no maintenance route. It SHALL answer every admin path with `404 {"detail":"Not Found"}`, whatever credential the request carries, and SHALL read no credential for it.

#### Scenario: The old key on the public port
- **WHEN** a request calls an `/admin/` path on the public port with the former value of `AGENTA_AUTH_KEY`
- **THEN** the answer is `404 {"detail":"Not Found"}` and no handler runs

#### Scenario: No credential
- **WHEN** a request calls an `/admin/` path on the public port without a credential, or with a valid user session or API key
- **THEN** the answer is `404 {"detail":"Not Found"}`

#### Scenario: The private port
- **WHEN** a request calls an admin route on the private port with `AGENTA_ADMIN_KEY`, or a maintenance route with `AGENTA_MAINTENANCE_KEY`
- **THEN** the route handles the request, as before this change

#### Scenario: A test stack
- **WHEN** both test-stack settings are on and a request on the public port calls an admin route with `AGENTA_ADMIN_KEY`
- **THEN** the route handles the request, as before this change

### Requirement: A leftover old key stops the start
The API and both workers SHALL refuse to start while `AGENTA_AUTH_KEY` is set to a value that is not empty. The message SHALL say to remove the variable and which keys replace it, SHALL name each new key that has the same value, and SHALL show no value.

#### Scenario: The key is still set
- **WHEN** the API or a worker starts with `AGENTA_AUTH_KEY` set
- **THEN** it stops with a message that names the variable and says what to do

#### Scenario: The old value was copied into a new key
- **WHEN** the old key is still set and `AGENTA_ADMIN_KEY` has the same value
- **THEN** the message names `AGENTA_ADMIN_KEY` and says to create a new value for it

#### Scenario: An empty value
- **WHEN** `AGENTA_AUTH_KEY` is set to an empty value
- **THEN** the process starts

#### Scenario: A leftover line in a Compose env file
- **WHEN** an operator starts the stack with `run.sh` and the env file still sets `AGENTA_AUTH_KEY`
- **THEN** `run.sh` stops before it changes a container, and the message names the variable

### Requirement: Only the secret token key signs and verifies
The API and the workers SHALL sign every secret token with `AGENTA_SECRET_TOKEN_KEY` and the key id `secret-token-1`, and the API SHALL refuse a token without a key id.

#### Scenario: A token without a key id
- **WHEN** a token has no key id, whichever key signed it
- **THEN** the API refuses it

#### Scenario: A stored child run of a run on the old key
- **WHEN** a worker delivers a stored message whose envelope has the deadline of a parent run and no key id
- **THEN** no token is signed and the message ends like one whose parent run has expired

### Requirement: No component holds the old key
Compose, Helm and Railway SHALL give `AGENTA_AUTH_KEY` to no container. The runner SHALL still refuse to pass a credential with that name to a sandbox.

#### Scenario: Helm values that still set it
- **WHEN** `agenta.authKey`, or its older name `secrets.agentaAuthKey`, has a value, from a values file or from the saved values of the release
- **THEN** the chart refuses to render, and the message says how to remove it and does not show the value

#### Scenario: Helm values that empty it
- **WHEN** `agenta.authKey` is empty or null
- **THEN** the chart renders

#### Scenario: An upgrade with run.sh of a release that saved it
- **WHEN** an operator runs `hosting/kubernetes/run.sh` on a release whose saved values hold `agenta.authKey`
- **THEN** the upgrade empties that value, keeps the other values of the release and saves no old default as a value of the operator

#### Scenario: An upgrade with run.sh and a leftover in a values file
- **WHEN** the operator's own values file still sets the key
- **THEN** the chart refuses the upgrade

#### Scenario: A Railway environment that still has it
- **WHEN** `configure.sh` or the preview script runs on an environment whose services have the variable
- **THEN** the script empties or removes it on each service, and starts no deploy of an image that needs it

### Requirement: The bundled database reads its own password only
The chart SHALL set `postgresql.auth.usePasswordFiles` to `false` by default, and SHALL refuse `true` when the database uses the platform Secret or the Secret of the admin key.

#### Scenario: A shared Secret and password files
- **WHEN** `secrets.existingSecret` and `global.postgresql.auth.existingSecret` name the same Secret, the bundled PostgreSQL is on, and `postgresql.auth.usePasswordFiles` is `true`
- **THEN** the chart refuses to render, and the message names the setting

#### Scenario: A Secret of its own
- **WHEN** `global.postgresql.auth.existingSecret` names neither the platform Secret nor the Secret of the admin key
- **THEN** the chart renders with either value of the setting
