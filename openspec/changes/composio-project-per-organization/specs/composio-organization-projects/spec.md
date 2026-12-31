## ADDED Requirements

### Requirement: One Composio project for each organization
When `COMPOSIO_ORG_API_KEY` is set, the API SHALL send each Composio call that carries tenant data with the key of the calling organization's own Composio project, and SHALL make that project on first use.

#### Scenario: First connection of an organization
- **WHEN** a member connects an app and the organization has no Composio project
- **THEN** the API makes one project, stores its key in the vault, and makes the connection in that project

#### Scenario: Two first calls at the same time
- **WHEN** two API processes need the project of one organization at the same moment
- **THEN** one project is made and both use it

#### Scenario: The project name is taken
- **WHEN** Composio answers that a project with the organization's name exists
- **THEN** the call is refused, an error is logged for the operator, and the existing project is not used

### Requirement: Default installs do not change
When `COMPOSIO_ORG_API_KEY` is not set, the API SHALL use `COMPOSIO_API_KEY` for new and existing connections, and SHALL NOT mark any connection for reconnect.

#### Scenario: Self-hosted install with one key
- **WHEN** only `COMPOSIO_API_KEY` is set
- **THEN** connections, tools, search and automations use that key

### Requirement: A project key is never readable
The project key SHALL be stored encrypted in the vault as the kind `composio_project`, and no vault route, secret list, agent run or cache entry SHALL contain a row of that kind.

#### Scenario: Any vault reader
- **WHEN** a person, an agent run or a worker reads secrets by id, by slug, by owner or as the effective set of a project
- **THEN** the answer contains no `composio_project` row

#### Scenario: A person tries to write the kind
- **WHEN** a request creates or updates a secret with the kind `composio_project`
- **THEN** the request is refused as invalid

### Requirement: A call stays inside its organization
The API SHALL refuse a Composio call that names a user, a project or an account outside the calling organization before a request leaves, and SHALL log the refusal.

#### Scenario: The connection names a project of another organization
- **WHEN** the stored project of the calling organization differs from the project the connection names
- **THEN** no request leaves and the refusal is logged

### Requirement: Old connections ask for a reconnect
When `COMPOSIO_ORG_API_KEY` is set, a connection that was made in the shared project SHALL be shown as "Needs reconnect" and SHALL NOT be used until its owner links it again.

#### Scenario: The setting is turned on
- **WHEN** the API starts with the setting on
- **THEN** each connection with an account in the shared project is marked, and the app shows "Needs reconnect"

#### Scenario: A sign-in that began before the setting was on
- **WHEN** the callback names an account in the shared project
- **THEN** the connection is marked and does not become valid

#### Scenario: An automation is edited during the reconnect
- **WHEN** a person saves an automation while its trigger is set up again
- **THEN** the saved edit stays, and the trigger is set up from it

#### Scenario: The owner reconnects
- **WHEN** the owner completes the sign-in again
- **THEN** the connection works in the organization's project, the mark is gone, and its automations are set up on the new account

#### Scenario: An app without sign-in
- **WHEN** the connection has no account at Composio
- **THEN** it keeps working and is not marked

### Requirement: Events come from the right project
An automation event SHALL run only when it came to the address that its trigger's account sends to, with a signature of that project.

#### Scenario: An event at another address
- **WHEN** a verified event of one project names a trigger whose account lives in another project
- **THEN** the event is refused and logged
