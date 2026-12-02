## ADDED Requirements

### Requirement: Create-only template load
`POST /agent-templates/load` SHALL accept `create_only` (boolean, default `false`). With `true`, the load SHALL create the agent, its skills and its drive files as today, SHALL NOT start a session, and SHALL return `session_id`, `execution_id` and `input_id` as null.

#### Scenario: Create only
- **WHEN** the browser loads "pr-reviewer" with `create_only: true`
- **THEN** the agent PR reviewer exists with the template's instructions, skills, starter files and the tools of connected apps, no session exists for it, and the answer is 201

#### Scenario: Default
- **WHEN** a caller sends no `create_only`
- **THEN** the load behaves as today and starts the agent's first session

#### Scenario: Automation stays off
- **WHEN** the template has an automation recipe
- **THEN** the create-only load creates no schedule and no subscription

#### Scenario: Attachments
- **WHEN** a create-only load carries `attachment_ids`
- **THEN** the load is refused with 422 `attachments_need_session` and creates nothing

### Requirement: First message in the answer
A create-only load SHALL return `first_message` with `content` (the composed setup message for the builder) and `display_content` (the request's `initial_message`). `content` SHALL start with the initial message, then one line that says Agenta created the agent from this template and asks to finish its setup, then today's sections.

#### Scenario: Composed message
- **WHEN** "pr-reviewer" loads create-only and GitHub is not connected
- **THEN** `first_message.content` holds the builder message, the line that names "PR reviewer", the setup guidance, the open GitHub connection and the automation recipe "to discuss, not activate", and `display_content` is the builder message

### Requirement: Create-only replay
A retry of a create-only load with the same `Idempotency-Key` and the same body SHALL return the same agent with `replayed: true` and a `first_message` composed again (its `display_content` is the same; the setup sections reflect the connections at the retry), and SHALL NOT create a second agent. A retry that changes `create_only` SHALL be a conflict.

#### Scenario: Retry
- **WHEN** the browser sends the same create-only load twice
- **THEN** the second answer is 200 with the same `workflow_id` and `replayed: true`

#### Scenario: Flag changed
- **WHEN** a retry with the same key sends `create_only: false`
- **THEN** the answer is 409 and nothing changes

### Requirement: Fingerprint compatibility
The request fingerprint SHALL include `create_only` only when it is true, so retries of loads made before this change keep their fingerprint.

#### Scenario: Old retry
- **WHEN** a load made before the change is retried without `create_only`
- **THEN** its fingerprint matches and it replays
