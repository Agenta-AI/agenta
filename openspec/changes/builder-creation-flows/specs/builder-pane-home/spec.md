## ADDED Requirements

### Requirement: Pane home in three sections
The pane home SHALL show three sections: "Open in this chat" (the chat's tabs as rows, else "Nothing open yet. The agents the builder creates or changes in this chat show up here."), "Your agents" (the three most recently updated agents with their descriptions, then "Search all {{count}} agents"), and "This chat" (Files with "Files of this chat", Settings with "Model providers").

#### Scenario: New chat
- **WHEN** the person opens the pane in a new chat in a project with 7 agents
- **THEN** the home shows the empty state, three agent rows, "Search all 7 agents", Files and Settings

#### Scenario: Agent row
- **WHEN** the person clicks the row "Email Summary"
- **THEN** the pane opens Email Summary as a tab

#### Scenario: Search
- **WHEN** the person clicks "Search all 7 agents"
- **THEN** the existing agent picker opens, and a pick opens that agent as a tab

#### Scenario: No agents
- **WHEN** the project has no agents
- **THEN** "Your agents" shows no rows and no search row
