# Channel progress

## Purpose

The shared parts of the channel pipeline that let a channel show that the agent works and that a run failed.

## ADDED Requirements

### Requirement: Post before the turn starts
The dispatcher SHALL call the optional adapter method `post_received` before it starts a turn, and after an approval answer that continues the run. It SHALL call it at most once for each message, and SHALL NOT call it for a message that waits in the queue. The interface default SHALL do nothing.

#### Scenario: Other channels
- **WHEN** a Slack, Discord or Teams message starts a turn
- **THEN** the platform SHALL get the same calls as before

#### Scenario: Message during an open approval
- **WHEN** a person writes free text while an approval is open
- **THEN** the dispatcher SHALL NOT call `post_received`

#### Scenario: Follow-up after an approval in Agenta
- **WHEN** someone answered the approval in Agenta, the run ended, and a person writes a new message
- **THEN** the dispatcher SHALL call `post_received`

#### Scenario: Second Approve
- **WHEN** a person selects Approve after someone already approved the same call in Agenta
- **THEN** the dispatcher SHALL NOT call `post_received`

### Requirement: Tool steps for channels that declare them
When a channel declares `rendering.controls.steps: true`, the outbox SHALL post the new tool calls of a running turn through the optional adapter method `post_step`, each one at most once per loop, and SHALL leave out housekeeping tools. The field SHALL be false by default.

#### Scenario: Channel without steps
- **WHEN** a turn runs on a channel that does not declare steps
- **THEN** the outbox SHALL post no steps

#### Scenario: End of the turn
- **WHEN** the worker that posts the steps handles the end of the turn
- **THEN** it SHALL finish a step that it already sends, SHALL post no more steps, and SHALL then post the answer

#### Scenario: A step cannot be posted
- **WHEN** a step fails to post
- **THEN** the turn and its answer SHALL NOT be affected

### Requirement: No progress after an answer or during a question
On a channel that declares `steps: true`, a progress post is `post_received`, the turn-start indicator or a step. It SHALL NOT be posted after the answer, the failure or the question of its turn, and SHALL NOT be posted while a question is open. This SHALL hold across workers, as long as the shared lock is available.

#### Scenario: Another worker posts the answer
- **WHEN** worker A runs the step loop and worker B handles the end of the turn
- **THEN** B SHALL wait for a step that A already sends, and A SHALL post no step after B posted the answer

#### Scenario: Question
- **WHEN** a turn posted an approval, and a tool call of the same turn is found later
- **THEN** no step SHALL be posted

#### Scenario: Late start event
- **WHEN** the turn-start event is handled after the answer was posted
- **THEN** no "Thinking…" SHALL be posted

#### Scenario: Lock not available
- **WHEN** the shared lock cannot be taken because Redis does not answer
- **THEN** the progress post SHALL be dropped, and the answer SHALL still be posted

### Requirement: Answers that name no approval
On every channel, a label or a number SHALL answer an approval only if the person wrote it later than the platform accepted that approval, no other agent had an open question in the same conversation since then, and the message is no reply to another message. An answer that does not count SHALL be consumed and dropped, and the approval SHALL stay open. An answer with a choice token SHALL keep its exact match.

#### Scenario: Late answer
- **WHEN** a person wrote "Approve" before approval B was shown, and the event is processed after it
- **THEN** B SHALL stay open, nothing SHALL be posted, and the agent SHALL NOT get the text

#### Scenario: Two approvals in a row
- **WHEN** a person approves A, the run continues and posts approval B
- **THEN** only an answer that the person wrote after B was shown SHALL answer B

#### Scenario: Two agents in one thread
- **WHEN** two agents wait for an answer in one thread, and a person types "approve"
- **THEN** both approvals SHALL stay open, and a click on a button SHALL still answer its own approval

#### Scenario: Reply to an old request
- **WHEN** a person replies to approval A with "approve" on a platform that names the quoted message, and B is open
- **THEN** B SHALL stay open

#### Scenario: Typed answer
- **WHEN** one approval is open and a person types "approve", "Deny" or "1" after it was shown
- **THEN** it SHALL count as the answer

#### Scenario: Other text
- **WHEN** an approval is open and a person types "yes, but only for this one"
- **THEN** the approval SHALL stay open, and the message SHALL wait in the queue

#### Scenario: No open approval
- **WHEN** no approval is open and a person writes "Approve"
- **THEN** it SHALL be a normal message to the agent, and SHALL approve no tool call

### Requirement: Time of an answer
The time of an answer SHALL be the earlier of the platform's time and the time when Agenta stored the event. The time of an approval SHALL be the time when the platform accepted it. If a time is missing or both are equal, the answer SHALL NOT count.

#### Scenario: Late delivery
- **WHEN** a platform delivers an old "Approve" late, or again after a failure, and a newer approval is open by then
- **THEN** the newer approval SHALL stay open

### Requirement: One event answers one approval
Before Agenta sends an answer on, it SHALL store on the event which approval the event answers. The event SHALL never answer another approval and SHALL never start a turn, also not on a retry or a second delivery.

#### Scenario: Retry after a failure
- **WHEN** the answer for A was admitted, the task failed after it, and approval B is open at the retry
- **THEN** the retry SHALL NOT answer B

#### Scenario: Failure before the admission
- **WHEN** the task failed before the answer for A was admitted, and A is still open
- **THEN** the retry SHALL answer A

### Requirement: Safe step labels
A step and an approval SHALL name a tool with one shared rule: the tool name in words, without an MCP prefix. When the name is not a plain identifier, a step SHALL show "a tool". A step SHALL never contain the input or the output of the tool.

#### Scenario: Same name for a step and an approval
- **WHEN** the agent uses `mcp__linear__search_issues` and the call needs an approval
- **THEN** both SHALL show "Search issues"

#### Scenario: Name that holds a command
- **WHEN** a harness reports the tool name `cat /srv/customers.csv`
- **THEN** the step SHALL show "a tool"

### Requirement: Error mark
`RenderPart` SHALL have an optional field `error`. It SHALL be true on the message of a run that failed to start, on the message of a run that ended with no answer, and on the last text part of a run that failed after it wrote text.

#### Scenario: Channel without an error form
- **WHEN** a Slack run ends with no answer
- **THEN** the message in Slack SHALL be the same as before

#### Scenario: Failure after some text
- **WHEN** a Linear run writes "Let me check the logs." and then fails
- **THEN** the session SHALL show that text as an `error`, not as a `response`

### Requirement: Questions that a chat cannot show
When a turn waits for anything other than exactly one approval, the outbox SHALL post "The agent needs an answer that this chat cannot show. Open the session in Agenta to answer, or ask the agent's owner." and SHALL NOT post Approve and Deny.

#### Scenario: Form in a channel
- **WHEN** an agent whose configuration lists `request_input` asks with a form in Linear, Slack or any other channel
- **THEN** the person SHALL see the text, and the run SHALL continue after someone answers in Agenta

#### Scenario: Two approvals at once
- **WHEN** a turn waits for two approvals
- **THEN** the person SHALL see the text and no choices
