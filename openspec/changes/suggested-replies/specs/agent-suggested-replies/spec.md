# Spec Delta

## Purpose

Let an agent offer the person optional one-tap replies at the end of a turn, without blocking the run, and keep those replies out of every final answer.

## ADDED Requirements

### Requirement: Offer replies without blocking the run

The system SHALL provide an agent tool that accepts 1 to 3 replies, each 1 to 60 characters after trimming, and no other field. A valid call SHALL return the trimmed replies at once, in the same turn, and SHALL NOT pause or park the run. An invalid call SHALL fail with an agent-actionable error that says how to fix the arguments.

#### Scenario: Valid replies return at once

- **WHEN** the agent calls the tool with `["Open the daily agent", "Stop here"]`
- **THEN** the call returns those replies in the same turn and the run continues to its normal end

#### Scenario: The answer is written once

- **WHEN** the agent offers replies in a turn
- **THEN** the turn shows the agent's full answer exactly once, and the answer holds the options and the question, not only the question

#### Scenario: Invalid replies are refused with a fix

- **WHEN** the agent calls the tool with 0 replies, 4 replies, a reply longer than 60 characters, or an extra field
- **THEN** the call fails, the error is not retryable as sent, and it names the allowed shape

### Requirement: Show the replies of the last turn as a card

The app SHALL show the replies of a turn as a card under that turn's answer only when the turn is the last one, its run finished without a failure, the tool call is the last tool call of the turn and succeeded, and the person can send messages in that view. Each reply SHALL be a button whose label is the reply text. The card SHALL NOT be docked to the composer.

#### Scenario: Card shows after a finished turn

- **WHEN** the last turn ends with a successful call as its last tool call
- **THEN** the app shows one button per reply under the answer

#### Scenario: No card while the run is open or after a failure

- **WHEN** the turn is still running, is waiting for input, or failed
- **THEN** no card is shown

#### Scenario: Stale call shows no card

- **WHEN** the agent called the tool and then made another tool call in the same turn
- **THEN** no card is shown

#### Scenario: Read-only view shows no card

- **WHEN** the person cannot send messages in the view (read-only share, blocked composer)
- **THEN** no card is shown

### Requirement: A tap sends a normal message; dismiss sends nothing

A tap on a reply SHALL send the reply text as a normal user message, which starts a new turn, and SHALL hide the card at once. The dismiss control SHALL hide the card and SHALL NOT send any request. A new user message of any kind SHALL remove the card, because its turn is no longer the last one.

#### Scenario: Tap starts a new turn

- **WHEN** the person taps a reply
- **THEN** the card hides and a user message with exactly that text is sent

#### Scenario: Dismiss sends nothing

- **WHEN** the person uses the dismiss control
- **THEN** the card hides and no message is sent

#### Scenario: Typing removes the card

- **WHEN** the person sends their own message instead
- **THEN** the card is no longer shown

### Requirement: Offer the recommended reply in the composer on Tab or Right arrow

The tool SHALL ask for the recommended reply first. While the card is open, the composer is empty and the device has a keyboard, the composer SHALL show the first reply as its placeholder, with no key hint. A plain Tab or Right arrow in the empty composer SHALL type that reply in without sending it, and SHALL close the card. In every other case Tab and Right arrow SHALL keep their normal behavior. A touch-only device, a gated composer, staged quotes, a parked run or dictation SHALL show no reply in the composer.

#### Scenario: Tab or Right arrow types the reply in

- **WHEN** the card is open, the composer is empty and the person presses Tab or Right arrow
- **THEN** the first reply is in the composer, nothing is sent, and the card hides

#### Scenario: Tab with text keeps its normal behavior

- **WHEN** the composer already has text and the person presses Tab
- **THEN** the text does not change because of the suggestion

#### Scenario: Closing the card removes the suggestion

- **WHEN** the person taps a reply or dismisses the card
- **THEN** the composer shows its normal placeholder again

### Requirement: Offer the tool only where a person reads the reply in the app

The system SHALL offer the tool only in sessions created by a person in the app, and on the first turn of a session that has no stored record yet. It SHALL NOT offer the tool in sessions created by a channel, a trigger, another agent session, or an API key. When the session's origin cannot be read, the tool SHALL NOT be offered.

#### Scenario: App session gets the tool

- **WHEN** a person runs an agent with the tool enabled in an app session
- **THEN** the agent is offered the tool

#### Scenario: Child session does not get the tool

- **WHEN** another agent starts a session for an agent with the tool enabled
- **THEN** the child agent is not offered the tool

#### Scenario: Channel and trigger sessions do not get the tool

- **WHEN** a channel message, a schedule or a subscription runs an agent with the tool enabled, after the session's first turn
- **THEN** the agent is not offered the tool

### Requirement: Never ask for approval; allow switching off

The system SHALL never show an approval request for this tool, whatever the agent's ask settings are. An author SHALL be able to switch the tool off for an agent, or deny it.

#### Scenario: Ask-everything agent still gets no approval card

- **WHEN** an agent's tools are set to ask before every call
- **THEN** calls to this tool run without an approval request

#### Scenario: Author switches it off

- **WHEN** an author turns the tool off or denies it
- **THEN** the agent is not offered the tool

### Requirement: Keep the call out of final answers

The system SHALL treat a call to this tool as housekeeping wherever it picks a turn's final answer: the app's activity fold, a channel reply, a child-session result, and a one-shot run result. The call SHALL never be the answer, and text written after it SHALL be in the answer.

#### Scenario: Answer written after the call

- **WHEN** the agent calls the tool and then writes its answer
- **THEN** every final-answer reader returns that answer

#### Scenario: Call ends the turn

- **WHEN** the agent writes its answer and then calls the tool, with no text after the call
- **THEN** every final-answer reader returns the answer written before the call, and the app keeps it visible below the fold

#### Scenario: Text on both sides of the call

- **WHEN** the agent writes text, calls the tool, and then writes more text
- **THEN** each reader reads the turn as if the call were not there and keeps its own rule for text in a row: a channel reply joins both texts, and a one-shot run result returns the last message

### Requirement: On by default for new agents

New agents SHALL have the tool enabled by default.

#### Scenario: New agent

- **WHEN** an author creates a new agent
- **THEN** its Agenta tools include this tool, enabled
