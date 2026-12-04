## ADDED Requirements

### Requirement: Approval rules live in the agent configuration
The system SHALL decide whether a tool call needs approval only from the agent's configuration, for every agent including the builder, and SHALL NOT store or read per-person approval choices.

#### Scenario: A rule applies to everyone who uses the agent
- **WHEN** one member sets `start_session` to `allow` on an agent
- **THEN** every later run of that agent, by any member or trigger, starts sessions without a card

#### Scenario: The approval choices routes are gone
- **WHEN** a client calls the approval choices API
- **THEN** the API answers 404, because the routes no longer exist

### Requirement: The checkbox writes the field the runner reads
The approval card's "Always auto-approve" checkbox SHALL write `allow` into the configuration field that holds the approved tool's own permission, matched by the canonical tool name.

#### Scenario: An Agenta tool on any harness
- **WHEN** a person approves `start_session` with the box ticked, on Pi, Claude or Codex
- **THEN** the agent's `agenta_tools` entry holds `start_session: allow`, and no harness rule is added

#### Scenario: A gateway tool
- **WHEN** a person approves a gateway tool with the box ticked
- **THEN** that tool's permission in its gateway connection policy is `allow`

#### Scenario: An MCP tool
- **WHEN** a person approves an MCP tool with the box ticked
- **THEN** the MCP server's `policy.tool_permissions` holds that tool as `allow`, and the server's other tools keep their permission

#### Scenario: An MCP tool on a server with no permission
- **WHEN** a server has no server-wide permission and no per-tool table, the run default is `allow`, and a person approves one of its tools with the box ticked
- **THEN** that tool is `allow`, the server's `new_tool_permission` is `inherit`, and its other tools still run with no card

#### Scenario: A harness tool
- **WHEN** a person approves `bash` with the box ticked
- **THEN** `harness.permissions.allow` holds `Bash`, as today

### Requirement: The checkbox covers every configurable tool
The approval card SHALL offer the checkbox for every approved tool whose permission the configuration can set, including Agenta tools that asked by design before, and SHALL NOT offer it for client tools or to a viewer without edit rights.

#### Scenario: A tool that always asked before
- **WHEN** an agent asks to run `commit_revision`
- **THEN** the card offers "Always auto-approve"

#### Scenario: A client tool
- **WHEN** an agent asks for input with `request_input`
- **THEN** the card shows no checkbox

#### Scenario: A viewer without edit rights
- **WHEN** a member without edit rights on the agent sees an approval card
- **THEN** the card shows no checkbox

### Requirement: The checkbox change is saved at once
After an approval with the box ticked, the system SHALL save the agent's configuration at once, so the next session and every trigger use the new permission.

#### Scenario: The next session does not ask
- **WHEN** a person approves `start_session` with the box ticked, then starts a new session of the agent
- **THEN** the new session starts child sessions without a card

### Requirement: The configuration decides session writes
The server SHALL answer a session write (`start_session`, `send_session_message`, `cancel_session`) from the configured permission and the target's permission alone, whether or not a person sent the turn.

#### Scenario: A turn woken by a child's report
- **WHEN** the builder's `start_session` is `allow` and a child session's report wakes the builder
- **THEN** the builder starts the next test session without a card
