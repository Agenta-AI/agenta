## ADDED Requirements

### Requirement: Schedule approval card
A `create_agent_schedule` call SHALL show today's approval card ("Needs your approval", Deny, Approve) with the sentence "Create a schedule for the agent {{agent}}: {{when}}. The schedule starts a session of that agent each time it runs." `{{agent}}` is the agent's name, looked up like `start_session`'s agent. `{{when}}` is `describeCron` of `data.schedule`. The items show the schedule name and the first message.

#### Scenario: Card drawn
- **WHEN** the builder calls `create_agent_schedule` for Email Summary with "0 8 * * *"
- **THEN** the card reads "Create a schedule for the agent Email Summary: Every day at 08:00 UTC. The schedule starts a session of that agent each time it runs." with Deny and Approve

#### Scenario: Unknown cron
- **WHEN** `describeCron` cannot word the expression
- **THEN** `{{when}}` is the expression itself

### Requirement: Trigger approval card
A `create_agent_subscription` call SHALL show the approval card with the sentence "Create a trigger for the agent {{agent}}: {{name}}. The trigger starts a session of that agent each time it fires." `{{name}}` is the call's `name`. The items show the event key.

#### Scenario: Card drawn
- **WHEN** the builder calls `create_agent_subscription` for PR reviewer named "Pull request opened"
- **THEN** the card reads "Create a trigger for the agent PR reviewer: Pull request opened. The trigger starts a session of that agent each time it fires."

### Requirement: File approval card
A `write_agent_file` call SHALL show the approval card with the sentence "Write the file {{path}} in the drive of the agent {{agent}}. If the file exists, this replaces it." The items show the first lines of the content.

#### Scenario: Card drawn
- **WHEN** the builder calls `write_agent_file` for Job Hunt Research Assistant with "job-hunt/profile.md"
- **THEN** the card reads "Write the file job-hunt/profile.md in the drive of the agent Job Hunt Research Assistant. If the file exists, this replaces it."

### Requirement: Results of the new cards
After the answer, each new card SHALL become one result row in the existing result look: the done row names what was created or written, the denied row reads as today, a refused call shows its reason.

#### Scenario: Approved schedule
- **WHEN** the person approves the schedule card and the call succeeds
- **THEN** the chat shows one row "Created the schedule" with the schedule name, under the fold with the change cards

### Requirement: Secret card for a target agent
When a `request_secret` call has `agent`, the secret card SHALL show the first line "For {{agent}}", read the edit right on that agent, bind the secret to that agent's latest revision, and settle with that revision's id. It SHALL NOT change the chat's own agent.

#### Scenario: Key saved for the target
- **WHEN** the builder asks a Tavily key for Job Hunt Research Assistant and the person saves it
- **THEN** Job Hunt Research Assistant has a new version that binds the secret, the builder's configuration is unchanged, and the call settles with `status: configured`

#### Scenario: No right on the target
- **WHEN** the person cannot edit the target agent
- **THEN** the card says only the agent's editors can add it, as today's card does for its own agent

#### Scenario: Unknown target
- **WHEN** `agent` matches no agent in the agent list
- **THEN** the card settles with an error that names the agent reference and shows nothing to fill

#### Scenario: Pane follows the save
- **WHEN** the builder page shows the target agent's tab
- **THEN** the pane shows the new version, and Secrets carries "Changed by the builder"

### Requirement: No outside-server line on the builder's MCP card
A change card of `create_agent` or `edit_agent_config` that adds an MCP server SHALL NOT show "Data from the agent will go to an outside server." A `commit_revision` card SHALL keep it.

#### Scenario: Builder adds a server
- **WHEN** the builder's `edit_agent_config` adds a Tavily MCP server
- **THEN** the card shows "Add an MCP server", the server name and address, and "Saves as v3", and no outside-server line

#### Scenario: Agent adds a server to itself
- **WHEN** an agent's own `commit_revision` adds an MCP server
- **THEN** the card shows the outside-server line as today
