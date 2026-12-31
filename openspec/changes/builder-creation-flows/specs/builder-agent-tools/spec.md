## ADDED Requirements

### Requirement: Schedule on another agent
The builder SHALL have the tool `create_agent_schedule` with permission `ask`. It takes `agent` (slug or id from `list_agents`) and the payload of `create_schedule` (`name`, `description`, `data`). The handler SHALL resolve the agent with the rules of `edit_agent_config`, require `EDIT_TRIGGERS`, and create the schedule on that agent's variant as the person.

#### Scenario: Schedule created
- **WHEN** the person approves `create_agent_schedule` for "Email Summary" with `data.schedule` "0 8 * * *"
- **THEN** a schedule exists whose target is Email Summary, it runs as the person, and the result names the agent and the schedule

#### Scenario: The builder itself
- **WHEN** `agent` names the builder
- **THEN** the call is refused with `agent_is_self` and nothing is created

#### Scenario: Another agent calls it
- **WHEN** an agent other than the builder calls `create_agent_schedule`
- **THEN** the call is refused with `agent_not_allowed`

#### Scenario: No right
- **WHEN** the person lacks `EDIT_TRIGGERS`
- **THEN** the call is refused before the handler runs and nothing is created

#### Scenario: Hidden agent
- **WHEN** `agent` names an agent the person cannot see
- **THEN** the answer is the same as for an unknown agent

### Requirement: Trigger on another agent
The builder SHALL have the tool `create_agent_subscription` with permission `ask`. It takes `agent` and the payload of `create_subscription` (`name`, `description`, `connection_id`, `data`). The handler SHALL apply the same agent rules and right as `create_agent_schedule` and create the subscription on that agent's variant as the person.

#### Scenario: Trigger created
- **WHEN** the person approves `create_agent_subscription` for "PR reviewer" with the GitHub event "pull request opened" and a ready connection
- **THEN** a subscription exists whose target is PR reviewer, and the result names the agent and the subscription

#### Scenario: Unknown connection
- **WHEN** `connection_id` names no connection of the project
- **THEN** the call is refused with the triggers service's not-found error and nothing is created

### Requirement: File in another agent's drive
The builder SHALL have the tool `write_agent_file` with permission `ask`. It takes `agent`, `path` (relative to the drive root) and `content` (text, at most 64 KiB). The handler SHALL resolve the agent, find the drive created with the agent (`MountsService.fetch_agent_drive`), require `EDIT_MOUNTS` on that drive, and write the file, replacing a file at the same path.

#### Scenario: File written
- **WHEN** the person approves `write_agent_file` for "Job Hunt Research Assistant" with `path` "job-hunt/profile.md"
- **THEN** the agent's drive holds the new text at that path and the result names the agent, the `drive_id` and the path

#### Scenario: Agent with no drive
- **WHEN** no drive was created with the agent (for example, it only uses a configured drive)
- **THEN** the call is refused with `agent_drive_not_found` and the text "This agent has no drive created with it."

#### Scenario: Path outside the drive
- **WHEN** `path` is absolute, contains `..` or names a hidden path
- **THEN** the call is refused with the path error of `read_drive` and nothing is written

#### Scenario: Too large
- **WHEN** `content` is larger than 64 KiB
- **THEN** the call is refused with `file_too_large` and nothing is written

### Requirement: Secret request for another agent
The builder's tool list SHALL include `request_secret` with one more required field, `agent` (slug or id). Every other agent's `request_secret` SHALL stay unchanged and SHALL NOT accept `agent`.

#### Scenario: Builder asks for a key
- **WHEN** the builder needs a Tavily key for "Job Hunt Research Assistant"
- **THEN** it calls `request_secret` with `agent`, `name`, `env_var` and `reason`, and the chat shows the secret card for that agent

#### Scenario: Ordinary agent
- **WHEN** an ordinary agent calls `request_secret` with an `agent` field
- **THEN** the harness refuses the call because the schema does not allow the field

### Requirement: Next steps tool
The builder SHALL have the tool `suggest_next_steps` with permission `allow`. It takes `agent` and `steps` (at most 3; each `{kind, detail}`, `kind` one of `connect_channel`, `share_access`, `connect_app`, `detail` at most 80 characters). The handler SHALL resolve the agent with the read rules of `read_agent_config` and return `{agent, steps}` without a change.

#### Scenario: Steps returned
- **WHEN** the builder calls `suggest_next_steps` for "Email Summary" with one step `connect_channel` "Talk to it from Slack"
- **THEN** the result holds the agent summary and that step, and no approval card shows

#### Scenario: Unknown kind
- **WHEN** a step has the kind `deploy`
- **THEN** the call is refused with the list of allowed kinds

#### Scenario: No extra step
- **WHEN** `steps` is empty
- **THEN** the call succeeds

### Requirement: MCP server through the configuration edit
The builder SHALL add an MCP server to another agent with `edit_agent_config` on `parameters.agent.mcps`. No new tool is added for it.

#### Scenario: Server added
- **WHEN** the person approves an `edit_agent_config` call that adds a Tavily MCP server whose header refers to the agent's Tavily secret
- **THEN** the agent's new version holds the server and the secret value is not in the configuration

### Requirement: Builder tool map
The builder's tool map SHALL add `create_agent_schedule: ask`, `create_agent_subscription: ask`, `write_agent_file: ask`, `suggest_next_steps: allow` and `discover_triggers: allow`. The new handler ops SHALL be in the SDK allowlist and registered with `EDIT_TRIGGERS`, `EDIT_MOUNTS` and `VIEW_WORKFLOWS`. None SHALL be in `AGENTA_TOOLS`.

#### Scenario: Builder revision
- **WHEN** the builder agent revision is built
- **THEN** its tools include the five entries with those permissions, `request_input`, `request_connection` and the builder's `request_secret`

#### Scenario: Agent tools list
- **WHEN** the settings UI lists the Agenta tools an agent can turn on
- **THEN** none of the four new ops is listed

### Requirement: Builder instructions
The builder instructions and the skill `builder-manage-project-agents` SHALL drop "You cannot create schedules yet" and the limits on schedules and secrets, and SHALL say: create a schedule or trigger after the test and the person's ok; ask a secret with `request_secret` and `agent`; add MCP servers with `edit_agent_config`; write drive files with `write_agent_file`; call `suggest_next_steps` last.

#### Scenario: Schedule request
- **WHEN** a person asks for an agent that runs every morning
- **THEN** the plan names the time, and after a passed test the builder calls `create_agent_schedule` and never says it cannot create schedules

#### Scenario: Ready
- **WHEN** a turn finished building or changing an agent and its test completed
- **THEN** the builder calls `suggest_next_steps` once, after its report, and writes nothing after it

#### Scenario: Small request
- **WHEN** the person asks a question or a small change
- **THEN** the builder does not call `suggest_next_steps`

### Requirement: Template setup in the builder
The instructions SHALL tell the builder that a first message which says Agenta created an agent from a template asks it to finish that agent: never create a second agent, ask one connection at a time, propose the automation recipe and create it only after the person's ok.

#### Scenario: Template first message
- **WHEN** the first message names PR reviewer as created from a template and carries the setup guidance
- **THEN** the builder reads PR reviewer's configuration, asks for GitHub, and calls no `create_agent`
