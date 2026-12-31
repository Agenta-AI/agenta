## ADDED Requirements

### Requirement: Next steps block
A builder turn with a successful `suggest_next_steps` call SHALL show a "Next steps" block below the turn's final answer, whatever the position of the call. Only the turn's last call counts. The call itself SHALL show no row in the fold; the block is its only render. The block SHALL list rows: a title and one muted line each.

#### Scenario: Block drawn
- **WHEN** the builder ends a turn with `suggest_next_steps` for Email Summary and one step `connect_channel` "Talk to it from Slack"
- **THEN** below the report the block shows "Next steps", "Test it", "Open agent" and "Connect a channel" with "Talk to it from Slack"

#### Scenario: Refused call
- **WHEN** the call failed
- **THEN** no block shows

### Requirement: Fixed first rows
The first row SHALL be "Test it" with "Opens a new session of {{agent}} beside this chat", the only primary row. The second row SHALL be "Open agent" with "Swap with the chat, or open it in a new tab" and a small caret.

#### Scenario: Test it
- **WHEN** the person clicks "Test it"
- **THEN** the pane opens the agent's tab, its Sessions sub tab and a new empty session, and focuses that session's composer

#### Scenario: Open agent
- **WHEN** the person clicks the "Open agent" row
- **THEN** the page shows a new empty session of the block's agent with the Builder panel open on this chat, as "Swap with the chat" of the pane menu does

#### Scenario: Open agent caret
- **WHEN** the person clicks the caret of "Open agent"
- **THEN** a menu lists "Swap with the chat" and "Open in a new tab"

#### Scenario: In the Builder panel
- **WHEN** the block shows in the Builder panel on an agent page
- **THEN** "Test it" and "Open agent" both navigate the page to a new empty session of the block's agent, with the panel open on this chat; the block never opens the builder page

### Requirement: Builder rows
After the fixed rows, the block SHALL show the call's steps in order, one row per step: `connect_channel` titled "Connect a channel" opens the agent's Channels sub tab, `share_access` titled "Share access" opens its Access sub tab, `connect_app` titled "Connect an app" opens its Agent sub tab on Integrations. The muted line is the step's `detail`.

#### Scenario: Share access
- **WHEN** the person clicks "Share access"
- **THEN** the pane shows the agent's Access sub tab
