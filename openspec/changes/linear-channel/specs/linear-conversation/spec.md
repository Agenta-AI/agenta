# Linear conversation

## Purpose

Turn Linear agent session events into Agenta conversations, once each, for the people who may use the agent.

## ADDED Requirements

### Requirement: Events route
`POST /channels/linear/events/` SHALL receive the events of every Linear app, SHALL be public in the four path forms that the other channels have, and SHALL answer 200 when it accepts an event.

#### Scenario: Accepted event
- **WHEN** a valid event is stored and enqueued
- **THEN** the answer SHALL be 200, not 202

#### Scenario: Queue not available
- **WHEN** the event is stored but cannot be enqueued
- **THEN** the answer SHALL be 503, so that Linear sends the event again

### Requirement: Signature check
The adapter SHALL select the connection by `organizationId` and `appUserId` from the body, and SHALL accept the request only when `Linear-Signature` equals the hex HMAC-SHA256 of the raw body with that connection's signing secret, compared in constant time.

#### Scenario: Wrong signature
- **WHEN** the signature is missing or does not match
- **THEN** the answer SHALL be 401 with no detail, and nothing SHALL be stored

#### Scenario: Unknown workspace or app user
- **WHEN** no connection has this `organizationId` and `appUserId`, or the connection is disconnected
- **THEN** the answer SHALL be the same 401

#### Scenario: Connection turned off
- **WHEN** a signed event arrives for a connection that is turned off
- **THEN** the answer SHALL be 200 and no turn SHALL start, so that Linear does not disable the webhook

### Requirement: Duplicate events
The `external_id` SHALL be `created:<agent session id>` for a `created` event and the agent activity ID for a `prompted` event.

#### Scenario: Linear sends an event again
- **WHEN** Linear sends the same event again after a minute or after 6 hours, with a new `webhookTimestamp` and a new signature
- **THEN** Agenta SHALL answer 200, and the agent SHALL NOT run a second time for it

### Requirement: One session, one conversation
Each Linear agent session SHALL be one private space, keyed on `linear_organization_id` and `agent_session_id`, and every message in it SHALL continue the same Agenta conversation.

#### Scenario: Follow-up
- **WHEN** a person writes again in the Linear session
- **THEN** the agent SHALL answer with the memory of the earlier messages

#### Scenario: Follow-up while the agent works
- **WHEN** a person writes while a turn runs
- **THEN** the message SHALL wait in the queue and run as the next turn

#### Scenario: Two sessions on one issue
- **WHEN** a second agent session starts on the same issue
- **THEN** it SHALL be a new conversation

### Requirement: Text for the agent
For a `created` event the agent SHALL receive `promptContext` alone, or the issue's title and description when `promptContext` is empty. Agenta SHALL NOT add `comment`, `previousComments` or the body of the activity, because `promptContext` already holds them. For a `prompted` event it SHALL receive `agentActivity.content.body`.

#### Scenario: Delegated issue
- **WHEN** a person delegates the issue "ENG-12 Fix the login error"
- **THEN** the agent SHALL receive the issue, its comments and the workspace's guidance as Linear formats them, and the space SHALL be named "ENG-12 Fix the login error"

#### Scenario: Mention in a comment
- **WHEN** a person mentions the agent in a comment, and the event holds the comment in `comment`, `previousComments` and `promptContext`
- **THEN** the agent SHALL receive the text of `promptContext` once, and nothing from the other two fields

### Requirement: Sender
The sender SHALL be `agentSession.creator` for a `created` event and `agentActivity.user` for a `prompted` event, with the Linear user ID, the name and the platform "Linear". For a `prompted` event, `sent_at` SHALL be the `createdAt` of the activity.

#### Scenario: Automation delegates an issue
- **WHEN** an automation delegates an issue that has an assignee
- **THEN** the assignee that Linear names as the creator SHALL be the sender

#### Scenario: Another agent starts the session
- **WHEN** a `created` event has no creator
- **THEN** Agenta SHALL answer 200, SHALL store nothing and SHALL start no turn

### Requirement: Who can start the agent
Everyone in the workspace SHALL be able to message the agent by default. When the owner sets a people list, only those people SHALL be able to message it, answer its approvals and stop it.

#### Scenario: Person not on the list
- **WHEN** a person who is not on the list writes in a session for the first time that day
- **THEN** no turn SHALL start, and the session SHALL show the existing text "This agent only answers chosen people. Ask its owner in Agenta to add you."

#### Scenario: Choose people
- **WHEN** the owner opens the people picker of a Linear connection
- **THEN** it SHALL list the active members of the workspace, without app users

#### Scenario: Owner of a private agent left the project

- **WHEN** a private agent is connected to Linear and its owner is no longer an active member of the project
- **THEN** a mention, a reply and an approval answer SHALL NOT start or continue a run, the session SHALL show the error text for a run that could not be started, and a stop SHALL still work

#### Scenario: Place rules
- **WHEN** the owner opens the settings of a Linear connection
- **THEN** the screen SHALL NOT show rules for direct messages or channels

### Requirement: Status in an event
Agenta SHALL NOT use `agentSession.status` of an event to decide if an approval is open or if a turn runs.

#### Scenario: Answer to an open question
- **WHEN** a person selects "Approve" and the event has the status `pending`
- **THEN** Agenta SHALL use the open approval that it stored, and the answer SHALL count under the rule of `channel-approval-answers`

### Requirement: Stop signal
A `prompted` event with the signal `stop` SHALL run the shared stop command (`channel-stop`) and SHALL NOT post "Stopping the current run." The session SHALL end with exactly one `response`, because Linear itself shows that a stop was requested.

#### Scenario: Stop a running turn
- **WHEN** a person stops the agent in Linear during a turn
- **THEN** the turn SHALL be cancelled, and the session SHALL end with the text that the current run wrote so far, or with "Stopped." when there is none

#### Scenario: Stop during an approval
- **WHEN** a person stops the agent in Linear while it waits for an approval
- **THEN** the session SHALL end with "Stopped."

#### Scenario: Nothing runs
- **WHEN** a stop arrives after the turn has ended
- **THEN** the session SHALL end with "Stopped."

### Requirement: Ignored events
The adapter SHALL ignore every event whose type is not `AgentSessionEvent` or whose action is neither `created` nor `prompted`.

#### Scenario: Other resource type
- **WHEN** a user added the `Issue` type to the app's webhook
- **THEN** its events SHALL store nothing and start nothing
