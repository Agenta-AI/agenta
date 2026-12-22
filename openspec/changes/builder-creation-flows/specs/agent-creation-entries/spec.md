## ADDED Requirements

### Requirement: Typed request opens the builder
Submitting a typed request in onboarding "Describe your agent", the Home composer in create mode or `/agents/new` SHALL create no agent, SHALL open `/builder/{chatId}` with a new chat, and SHALL send the typed text and its attachments as the chat's first message.

#### Scenario: Onboarding
- **WHEN** a new sign-up types "Summarize my unread email every morning" and submits
- **THEN** the builder page opens with that text as the first message, the pane is closed, onboarding ends, and no agent named "New agent" exists

#### Scenario: With a file
- **WHEN** the person attached a file in the Home composer
- **THEN** the first builder message carries the file

#### Scenario: Send refused
- **WHEN** the first message cannot be sent
- **THEN** the builder chat shows today's pending task error with a retry, and the text is kept

### Requirement: Template opens the builder
Using a template (onboarding detail, `/templates`, the template page, the preview sheet, an upload or a repository import) SHALL load it with `create_only: true`, then open `/builder/{chatId}?tab=agent:{id}` and send `first_message` as the first message: the person sees `display_content`, the builder reads the context line of the new agent and `content`.

#### Scenario: PR reviewer
- **WHEN** the person clicks "Use this template" on PR reviewer
- **THEN** the builder page opens, the first bubble reads "Build a PR reviewer that comments inline on risky changes and flags missing tests.", and the pane shows PR reviewer's configuration as the template made it

#### Scenario: Load fails
- **WHEN** the load fails
- **THEN** the entry shows its error as today and the page does not change

#### Scenario: Panel finds the chat
- **WHEN** the person later opens the Builder panel on PR reviewer within 48 hours
- **THEN** the panel opens the same builder chat

### Requirement: Start from scratch opens a new builder chat
"New agent > Start from scratch", the sidebar "+" next to Agents and every other blank create SHALL open `/builder?new=agent` and create nothing.

#### Scenario: Scratch
- **WHEN** the person picks "Start from scratch"
- **THEN** the builder page shows a new chat with the pane closed and no agent is created

### Requirement: Ideas in a new chat for a new agent
A new builder chat opened with `?new=agent`, or in a project with no agents, SHALL show three ideas, then "More ideas", in place of "Suggest improvements", "Check for problems" and "Optimize an agent". The persona category Engineering SHALL give "Review my open pull requests", "Triage CI failures" and "Turn merged PRs into release notes"; any other answer or none SHALL give the first three onboarding starters.

#### Scenario: Engineer
- **WHEN** the person answered "Engineer (AI, SWE, ML)" in onboarding and picks "Start from scratch"
- **THEN** the ideas are "Review my open pull requests", "Triage CI failures", "Turn merged PRs into release notes", then "More ideas"

#### Scenario: No answer
- **WHEN** no persona answer is stored in this browser
- **THEN** the ideas are "Summarize my unread email from today", "Draft a weekly update for my team", "Plan my week from my calendar"

#### Scenario: Click
- **WHEN** the person clicks an idea
- **THEN** its text fills the composer and is not sent

#### Scenario: Plain new chat
- **WHEN** the person clicks "New session" in the builder sidebar in a project with agents
- **THEN** the quick actions about existing agents show as today

### Requirement: Stored persona answer
When the person answers "What best describes you?" in onboarding, the app SHALL also store the answer for that user in this browser's local storage.

#### Scenario: Later visit
- **WHEN** the person comes back the next day in the same browser
- **THEN** the new chat ideas use the stored answer

### Requirement: Onboarding text names the builder
The onboarding "Describe your agent" subtitle SHALL read "Say what it should do and when. The builder sets it up and tests it with you." in English, with the other 6 languages translated.

#### Scenario: Onboarding subtitle
- **WHEN** a new sign-up opens "Describe your agent"
- **THEN** the subtitle reads "Say what it should do and when. The builder sets it up and tests it with you."

### Requirement: Template texts name the builder
The template note under "Use this template" SHALL read "Agenta creates the agent, and the builder finishes the setup with you." The set-up cards SHALL read "Creates the agent in this workspace and opens the builder.", "Connect each account when the builder asks for it." and "The builder runs it once in a test session to check the result."

#### Scenario: Template page
- **WHEN** the person opens `/templates/pr-reviewer`
- **THEN** the note under "Use this template" reads "Agenta creates the agent, and the builder finishes the setup with you."

### Requirement: Start from scratch text names the builder
The helper line of "Start from scratch" in the "New agent" menu SHALL read "The builder builds it with you in chat".

#### Scenario: Menu
- **WHEN** the person opens the "New agent" menu
- **THEN** "Start from scratch" shows the line "The builder builds it with you in chat"
