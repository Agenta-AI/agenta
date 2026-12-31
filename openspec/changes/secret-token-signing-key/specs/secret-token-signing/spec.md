## ADDED Requirements

### Requirement: The key id selects the verification key
The API SHALL verify a secret token only with the key that its key id selects: no key id selects `AGENTA_AUTH_KEY`, and `secret-token-1` selects `AGENTA_SECRET_TOKEN_KEY`. The only accepted algorithm SHALL be HS256.

#### Scenario: A token signed with the new key
- **WHEN** a token has the key id `secret-token-1` and is signed with `AGENTA_SECRET_TOKEN_KEY`
- **THEN** the API accepts it

#### Scenario: The wrong key for the key id
- **WHEN** a token with the key id is signed with `AGENTA_AUTH_KEY`, or a token without a key id is signed with `AGENTA_SECRET_TOKEN_KEY`
- **THEN** the API refuses it

#### Scenario: An unknown key id
- **WHEN** a token has another key id, or a key id that is not a string
- **THEN** the API refuses it

#### Scenario: The key is not set
- **WHEN** a token has the key id and the API has no `AGENTA_SECRET_TOKEN_KEY`
- **THEN** the API refuses it

#### Scenario: Another algorithm
- **WHEN** a token uses the algorithm `none` or any algorithm other than HS256
- **THEN** the API refuses it

### Requirement: The key opens no admin route
`AGENTA_SECRET_TOKEN_KEY` SHALL NOT open an admin route.

#### Scenario: The key as an access key
- **WHEN** a request to an admin route sends `AGENTA_SECRET_TOKEN_KEY` as its access key
- **THEN** the API refuses the request

### Requirement: Release one accepts and does not sign
In release one, `AGENTA_SECRET_TOKEN_KEY` SHALL be optional, and the API and the workers SHALL sign with `AGENTA_AUTH_KEY` without a key id.

#### Scenario: An upgrade without the key
- **WHEN** an install upgrades to release one and does not set the key
- **THEN** the API and the workers start, and agent runs work as before

### Requirement: Release two signs the first token of a run with the new key
From release two, the API and the workers SHALL sign the first token of a run with `AGENTA_SECRET_TOKEN_KEY` and the key id `secret-token-1`.

#### Scenario: A new run
- **WHEN** a run starts that no other run called
- **THEN** its token has the key id and is signed with the new key

### Requirement: A run keeps its key
From release two, a token that continues a run SHALL be signed with the key of that run and SHALL NOT outlive the deadline of that run. This covers a renewal, a gateway exchange and a child run, also when a worker starts the child run later.

#### Scenario: Renewal of a run on the old key
- **WHEN** a run whose token has no key id renews its token, once or many times
- **THEN** each new token has no key id, is signed with `AGENTA_AUTH_KEY`, and ends at the deadline of the run at the latest

#### Scenario: A child run that a worker starts
- **WHEN** a run on the old key sends a message to a child run, and a worker delivers it later
- **THEN** the token of the child run has no key id and does not outlive the deadline of the parent run

#### Scenario: A run credential without a deadline claim
- **WHEN** a run credential has no `run_deadline_at` claim
- **THEN** its expiry is the deadline of the run, and a new token keeps the key of the run

### Requirement: Start checks
The API and both workers SHALL refuse to start when `AGENTA_SECRET_TOKEN_KEY` is set to the placeholder, starts or ends with white space, has fewer than 32 characters, or equals another platform key that the process has. From release two they SHALL also refuse to start without the key.

#### Scenario: A reused value
- **WHEN** the key has the value of `AGENTA_AUTH_KEY`
- **THEN** the process stops with a message that names both variables and shows no value

#### Scenario: A missing key in release two
- **WHEN** the API or a worker of release two starts without the key
- **THEN** the process stops with a message that names the variable

### Requirement: Only three workloads hold the key
Compose, Helm and Railway SHALL give the key to the API, the streams worker and the queues worker, and to no other container.

#### Scenario: Any other container
- **WHEN** an install sets the key
- **THEN** cron, the migration job, web, services, the runner and the third-party containers do not get it

#### Scenario: A sandbox
- **WHEN** a run binds a credential with the name `AGENTA_SECRET_TOKEN_KEY` for a sandbox
- **THEN** the runner refuses the run plan
