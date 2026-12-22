## ADDED Requirements

### Requirement: Caret beside Expand
On an agent tab, the pane top bar SHALL show a small caret attached to the right of the Expand icon, in the ghost style of the split segment, with the tooltip "Swap or open in a new tab". The Expand icon SHALL keep its click and tooltip. The Settings and Files tabs SHALL show no caret.

#### Scenario: Agent tab
- **WHEN** the Email Summary tab is open
- **THEN** the Expand icon and its caret show, and a click on the icon fills the page as today

#### Scenario: Settings tab
- **WHEN** the Settings tab is open
- **THEN** only the Expand icon shows

### Requirement: Caret menu on an agent tab
A click on the caret SHALL open a menu with "Swap with the chat" and "Open {{agent}} in a new tab", for the open tab's agent. The caret SHALL show its pressed fill while the menu is open. The menu SHALL open on click only.

#### Scenario: Menu
- **WHEN** the person clicks the caret on the Email Summary tab
- **THEN** the menu lists "Swap with the chat" and "Open Email Summary in a new tab"

### Requirement: Swap to the agent
"Swap with the chat" SHALL navigate in the same tab, without a full page load, to a new empty session of the agent, with the Builder panel open on the same builder chat. An open form with edits SHALL ask first, as a tab switch does.

#### Scenario: Swap
- **WHEN** the person picks "Swap with the chat" for Email Summary
- **THEN** the page shows Email Summary's session page with a new empty session, and the Builder panel on the right shows the same builder chat with all its turns

#### Scenario: Reload after the swap
- **WHEN** the person reloads that page
- **THEN** the Builder panel opens the chat that today's open rule picks (the newest chat linked to the agent in the last 48 hours), which is the swapped chat unless a newer one exists, the chat is linked to another agent, or the chat is older than 48 hours

### Requirement: Open the agent in a new tab
"Open {{agent}} in a new tab" SHALL open the agent's in-app link (`agentEntryHref`) in a new browser tab. The builder page SHALL stay in the first tab.

#### Scenario: New tab
- **WHEN** the person picks "Open Email Summary in a new tab"
- **THEN** a new browser tab opens Email Summary on a new empty session and the builder page does not change

### Requirement: Caret beside Open in the builder
Every Builder panel SHALL show a caret beside its "Open in the builder" icon. The icon SHALL keep its click. The menu SHALL list "Swap with the chat" and "Open the builder in a new tab".

#### Scenario: Swap back
- **WHEN** the person picks "Swap with the chat" in the panel on Email Summary's session page
- **THEN** the builder page shows the same builder chat with the Email Summary tab open in the pane

#### Scenario: Builder in a new tab
- **WHEN** the person picks "Open the builder in a new tab"
- **THEN** a new browser tab opens the builder page on the same chat

#### Scenario: Panel never swapped
- **WHEN** the person opened the Builder panel from a session header and picks "Swap with the chat"
- **THEN** the builder page opens on that chat, the same target as the icon
