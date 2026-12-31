# Linear connection

## Purpose

Let a user connect one Linear app to one Agenta agent, check its values with Linear, show the state of the connection, and disconnect.

## ADDED Requirements

### Requirement: Prefilled app link
`build_setup_document` SHALL return the app manifest as JSON in `content` and, in `link`, the address `https://linear.app/settings/api/applications/new` with the manifest in the `manifest` parameter. The manifest SHALL hold `schemaVersion` `1.0.0`, the agent's name and description, the webhook address `{AGENTA_API_URL}/channels/linear/events/`, the resource type `AgentSessionEvent`, and the grant types `authorization_code` and `client_credentials`.

#### Scenario: Link for an agent
- **WHEN** a user starts the Linear setup of the agent "Triage helper"
- **THEN** the link SHALL open Linear's form with the name "Triage helper", the webhook address of this deployment, and client credentials turned on

#### Scenario: Name that Linear refuses
- **WHEN** the agent's name is "Linear triage"
- **THEN** the manifest SHALL use the name "triage", and the setup screen SHALL show that name before the user opens the form

#### Scenario: Word that contains "linear"
- **WHEN** the agent's name is "Linearity helper"
- **THEN** the manifest SHALL use the name "helper"

#### Scenario: No usable name
- **WHEN** fewer than 2 characters of the agent's name stay after the word "Linear" and URLs are removed
- **THEN** the manifest SHALL use the name "Agenta agent"

#### Scenario: Owner who is not a Linear admin
- **WHEN** the owner sends the link to a Linear admin who has no Agenta account
- **THEN** the admin SHALL be able to open it days later, and it SHALL contain no secret and no ID of the Agenta project

### Requirement: Public address check
When `AGENTA_API_URL` does not start with `https://` or names a loopback host, the setup document SHALL have no `link`, and the setup screen SHALL show the title "Linear cannot reach this Agenta" and the text "Linear sends messages only to a public https address. This one is {address}. Ask the person who runs Agenta to set a public address, then try again." in place of the setup steps. `{address}` SHALL be the scheme and host of `webhook.url` in the manifest. The text SHALL NOT name the setting.

#### Scenario: Local deployment
- **WHEN** `AGENTA_API_URL` is `http://localhost/api` and a user starts the Linear setup
- **THEN** the screen SHALL show the message with the address `http://localhost`, and no link and no fields

### Requirement: Setup fields
The Linear capability declaration SHALL declare three required fields in this order: `client_id` with the label "Client ID", `client_secret` with the label "Client secret" and `secret: true`, and `signing_secret` with the label "Webhook signing secret" and `secret: true`.

#### Scenario: Missing signing secret
- **WHEN** a create request has no `signing_secret`
- **THEN** Agenta SHALL refuse it before any call to Linear and SHALL store nothing

#### Scenario: Update of one secret
- **WHEN** a user of a connected agent enters only a new webhook signing secret
- **THEN** Agenta SHALL store it, SHALL keep the client secret and SHALL make no call to Linear

#### Scenario: Signing secret alone after a refusal
- **WHEN** Linear refused the client secret and the user enters only a signing secret
- **THEN** the form SHALL ask for the client secret, and the connection SHALL stay off

### Requirement: Check with Linear
`verify_connection` SHALL request a client credentials token, read the app user and the workspace with it, and return `linear_organization_id`, `linear_organization_name`, `linear_url_key`, `app_user_id`, `application_name` and `webhook_url`. Agenta SHALL store nothing when a step fails.

#### Scenario: No install step
- **WHEN** the app was created and nobody approved an install in a browser
- **THEN** the check SHALL work, and the setup SHALL show no install step and no install link

#### Scenario: Valid values
- **WHEN** Linear returns a token and the workspace "Acme"
- **THEN** the connection SHALL be stored as active and verified, with "Acme" as the workspace name

#### Scenario: Wrong client ID or secret
- **WHEN** Linear answers the token request with `invalid_secret`, or with `invalid_client` in the first setup
- **THEN** the error SHALL be "Linear rejected this client ID or client secret. Copy both again from the app's page in Linear."

#### Scenario: New secret for a deleted app
- **WHEN** a user enters a new client secret for an existing connection, and Linear answers with `invalid_client`
- **THEN** the error SHALL be "This app no longer exists in Linear. Connect a new app.", and Agenta SHALL store nothing

#### Scenario: New secret of another app
- **WHEN** new credentials for an existing connection work, but Linear names another workspace or another app user
- **THEN** the error SHALL be "This client secret belongs to another Linear app. Connect that app as a new connection.", and Agenta SHALL store nothing

#### Scenario: Client credentials turned off
- **WHEN** Linear answers the token request with `unauthorized_client`
- **THEN** the error SHALL be "Turn on client credentials for this app in Linear, then try again."

#### Scenario: Agent scopes refused
- **WHEN** Linear refuses the agent scopes for this app
- **THEN** the error SHALL be "Linear did not let this app act as an agent. Ask a Linear admin to approve the app, then try again."

#### Scenario: Any other failure
- **WHEN** Linear does not answer or returns another error
- **THEN** the error SHALL be "Could not check these values with Linear. Try again."

#### Scenario: App connected to another project
- **WHEN** the same Linear app is connected to another project of this deployment
- **THEN** Agenta SHALL refuse the connection with the existing conflict error

### Requirement: Credential storage
Agenta SHALL store `client_secret` and `signing_secret` in the project vault under `ChannelSecretKind.LINEAR`, SHALL store `client_id` in the connection data, and SHALL key the connection on `linear_organization_id` and `app_user_id`.

#### Scenario: Secrets in responses
- **WHEN** a client reads the connection
- **THEN** the response SHALL contain neither secret and no access token

### Requirement: Access token
The adapter SHALL request a client credentials token with the scopes `read,write,app:assignable,app:mentionable`, always in this order. It SHALL keep the token in process memory only and SHALL request a new one near the expiry or after a 401.

#### Scenario: Two worker processes
- **WHEN** two processes each request a token for the same connection
- **THEN** both tokens SHALL work, because both requests have the same scopes

#### Scenario: Token refused once
- **WHEN** Linear answers a call with an authentication error
- **THEN** the adapter SHALL request one new token and repeat the call once

### Requirement: Refused credentials
When Linear refuses the stored client ID or client secret, or refuses a new token, while the outbox posts an indicator or an answer, Agenta SHALL turn the connection off, and the settings screen SHALL offer to enter a new client secret and SHALL say that the app may be deleted in Linear.

#### Scenario: App deleted in Linear
- **WHEN** an API call gives 401 and the next token request gives `invalid_client`
- **THEN** Agenta SHALL turn the connection off

#### Scenario: Token request fails for another reason
- **WHEN** the token request gets no answer, or an error that is not `invalid_secret`, `invalid_client` or `unauthorized_client`
- **THEN** the connection SHALL stay on, and the shared retry rules SHALL apply

#### Scenario: Client secret changed in Linear
- **WHEN** an admin rotates the client secret in Linear and the current token stops working
- **THEN** the next indicator or answer SHALL turn the connection off and SHALL NOT be retried

#### Scenario: New secrets
- **WHEN** a user enters a new valid secret on any channel
- **THEN** the connection SHALL be active again with the same conversations and the same people list

#### Scenario: New secrets that the platform refuses
- **WHEN** the check of the new secrets fails
- **THEN** the connection SHALL stay off with the old secrets

### Requirement: Connected but nothing received
While an active Linear connection has no space, and after each save of its secrets, the settings screen SHALL ask the user to mention the agent in Linear, and SHALL name a wrong webhook signing secret as the likely cause when no answer comes.

#### Scenario: First event
- **WHEN** the first agent session event of the connection is routed
- **THEN** the screen SHALL show the connection as connected on its next load

### Requirement: Disconnect
Archiving a Linear connection SHALL stop routing its events, SHALL make no call to Linear, and SHALL show "Disconnected. The agent still appears in Linear until an admin deletes its app in Linear's settings."

#### Scenario: Mention after disconnect
- **WHEN** someone mentions the agent after the disconnect
- **THEN** Agenta SHALL start no turn
