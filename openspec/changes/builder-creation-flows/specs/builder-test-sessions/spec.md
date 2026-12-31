## ADDED Requirements

### Requirement: Calling tool call on a child session
`start_session` SHALL store the id of its tool call as `calling_session.tool_call_id` on the session it creates. Sessions created before this change have no `tool_call_id`.

#### Scenario: Stored id
- **WHEN** the builder's `start_session` call `call_7` creates a session
- **THEN** that session's `calling_session.tool_call_id` is `call_7`

### Requirement: Test sessions of a builder chat
The builder page SHALL read the sessions that the chat started with `/sessions/query` and `calling_session.ids = [chatId]`, polled with the live poll interval while one runs. A successful `start_session` call SHALL match the session whose `calling_session.tool_call_id` equals the call's id.

#### Scenario: Two tests
- **WHEN** the builder started two test sessions and a third call was denied
- **THEN** each approved call matches its own session, and the denied call matches none

### Requirement: Test session card
Each matched `start_session` call SHALL show a card in the look of the change card where its result shows: a 16 px tile, the first line by state, the second line "{{session}} · {{agent}}", and the ghost action "View". The card SHALL change in place. One session SHALL have one card.

#### Scenario: Running
- **WHEN** the session runs
- **THEN** the card reads "Test session running" with a spinner tile

#### Scenario: Ended
- **WHEN** the chat holds a child update for the session with the status completed, failed, cancelled, paused or lost
- **THEN** the first line reads "Test session completed", "Test session failed" (destructive tile), "Test session cancelled", "Test session waits for you" or "Test session lost"

#### Scenario: Notice row replaced
- **WHEN** a child update row belongs to a session that has a card
- **THEN** the row renders nothing, and child update rows of other sessions stay as today

#### Scenario: No match
- **WHEN** a call matches no session the reader can see, or the call was made before this change
- **THEN** no card shows, and the call and its child update row render as today

### Requirement: View opens the session in the pane
"View" SHALL open the agent's tab, open the pane if it is closed, show the Sessions sub tab and open that session there, without leaving the builder page. On an agent page with the Builder panel, "View" SHALL navigate the page to that session.

#### Scenario: View on the builder page
- **WHEN** the person clicks "View" on "Summary of unread email · Email Summary"
- **THEN** the pane shows Email Summary, Sessions, and the session "Summary of unread email" with its composer

#### Scenario: View in the Builder panel
- **WHEN** the person clicks "View" in the Builder panel on Email Summary's session page
- **THEN** the page shows the session "Summary of unread email" and the panel stays open

### Requirement: Follow switch
The pane top bar SHALL show a toggle button with an eye icon: "Following the builder" when on, "Follow the builder" when off. It SHALL show only when an agent tab is open. Its value SHALL be kept in the builder pane layout of this browser, on by default.

#### Scenario: Turn off
- **WHEN** the person clicks "Following the builder"
- **THEN** it reads "Follow the builder", and a reload keeps it off

### Requirement: Pane follows a test session
When a new test session of the active tab's agent starts in this visit, the pane SHALL show the Sessions sub tab on that session if following is on, the person did not click in the pane in the last 10 seconds, and no form has edits. Otherwise the Sessions sub tab SHALL get a dot. Sessions listed at the chat's first load SHALL NOT be followed.

#### Scenario: Follows
- **WHEN** following is on and the builder starts "Review of Cache revision lookups"
- **THEN** the pane shows Sessions and that running session

#### Scenario: Following off
- **WHEN** following is off and the builder starts a test session
- **THEN** the pane stays on the configuration and Sessions gets a blue dot

#### Scenario: Recent click
- **WHEN** the person clicked in the pane 4 seconds ago
- **THEN** the pane stays and Sessions gets a dot

#### Scenario: Dot cleared
- **WHEN** the person opens the Sessions sub tab
- **THEN** its dot goes away

### Requirement: Saves respect the switch
A builder save SHALL follow the existing 10 second rule only while following is on. When following is off, a save SHALL give the Agent sub tab its dot and the pane SHALL stay.

#### Scenario: Save while off
- **WHEN** following is off and the builder saves Email Summary
- **THEN** the pane stays on Sessions and the Agent sub tab gets a dot
