# Linear delivery

## Purpose

Show the agent's work, questions, answers and failures as Linear activities.

## ADDED Requirements

### Requirement: First activity
`post_received` SHALL create an ephemeral `thought` with the text "Thinking…". The post SHALL be tried once with a timeout of 3 seconds, and a failure SHALL NOT stop the turn.

#### Scenario: Slow sandbox
- **WHEN** the sandbox needs 40 seconds to start
- **THEN** the Linear session SHALL show "Thinking…" within 10 seconds of the `created` event

#### Scenario: Linear refuses the first activity
- **WHEN** the post fails
- **THEN** the turn SHALL start, and the turn-start indicator SHALL post "Thinking…" again

### Requirement: No working message
Linear SHALL declare the `message` indicator with `update: false`, so that no answer is edited and no "Working on it" message is sent.

#### Scenario: Turn longer than 30 seconds
- **WHEN** a turn runs for 5 minutes
- **THEN** Agenta SHALL NOT post a `response` before the answer

### Requirement: Tool steps
Linear SHALL declare `steps: true`, and `post_step` SHALL create an `action` activity that is not ephemeral, with the action "Using" and the step's label as the parameter.

#### Scenario: Agent uses a tool
- **WHEN** the agent calls the tool `search_issues`
- **THEN** the session SHALL show the action "Using" with "Search issues", and SHALL NOT show the input or the result

### Requirement: Answers
The adapter SHALL post an answer or a notice as a `response` with its Markdown text. Core SHALL split it at 40,000 characters.

#### Scenario: Agent asks a question in its answer
- **WHEN** the agent's final message ends with a question
- **THEN** it SHALL be a `response`, and the person's reply in the session SHALL continue the conversation

#### Scenario: Agent asks with a form
- **WHEN** the agent asks with `request_input`
- **THEN** the session SHALL show a `response` that tells the person to answer in Agenta

### Requirement: Errors
The adapter SHALL post a message part that has `error: true` as an `error` activity.

#### Scenario: Run without an answer
- **WHEN** the run fails and has no answer
- **THEN** the session SHALL show an `error` with "The agent run failed and produced no answer. Check the session in Agenta."

### Requirement: Tool approvals
The adapter SHALL post a single approval as an `elicitation` with the title, the explanation and the redacted details of the call, and with the `select` signal and the options "Approve" and "Deny". The `value` of each option SHALL be the same word as its label, because Linear shows the value as the person's message.

#### Scenario: Answer with a choice
- **WHEN** a person selects Approve and Linear returns "Approve"
- **THEN** the approval SHALL be answered once, the session SHALL show "Thinking…", and the turn SHALL continue

#### Scenario: What the person sees
- **WHEN** a person selects Approve
- **THEN** the session SHALL show "Approve" as their message, and SHALL NOT show an ID

#### Scenario: Time of the approval
- **WHEN** Linear accepts the `elicitation`
- **THEN** the receipt of the post SHALL hold the `createdAt` that Linear returned

#### Scenario: Free text in place of an answer
- **WHEN** a person writes "why do you need this?" while an approval is open
- **THEN** the approval SHALL stay open, the session SHALL NOT show "Thinking…", the message SHALL wait in the queue, and a later "Approve" SHALL answer the approval

### Requirement: Session state
The adapter SHALL NOT post a `thought` or an `action` after the answer of a turn, or while a question is open. `channel-progress` has the rule.

#### Scenario: Finished session
- **WHEN** the agent posted its answer
- **THEN** no later activity of the same turn SHALL make the Linear session active again

### Requirement: API errors
The adapter SHALL map a GraphQL error to the status code that the shared delivery rules use, also when the HTTP status is 200: 401 for authentication, 429 for `RATELIMITED`, 400 for an invalid or forbidden request, and 500 for the rest.

#### Scenario: Rate limit
- **WHEN** Linear answers with `RATELIMITED`
- **THEN** the answer SHALL be tried again

#### Scenario: Deleted session
- **WHEN** Linear answers that the agent session does not exist
- **THEN** the delivery SHALL be recorded as failed and SHALL NOT be tried again
