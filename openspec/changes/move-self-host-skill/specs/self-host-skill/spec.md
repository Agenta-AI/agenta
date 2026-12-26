# Self-host skill

## ADDED Requirements

### Requirement: The skill lives in this repository

The repository SHALL hold the published self-hosting skill in `skills/self-host-agenta/`, and no other maintained copy SHALL exist.

#### Scenario: One pull request changes both

- **WHEN** a pull request renames an environment variable that the skill names
- **THEN** the same pull request can update the skill

### Requirement: The published command installs only this skill

Every install command that we publish for self-hosting SHALL be `npx skills add Agenta-AI/agenta/skills/self-host-agenta`, and it SHALL install only `self-host-agenta`.

#### Scenario: A coding agent runs the command

- **WHEN** a coding agent runs the published command in an empty folder with no prompt
- **THEN** the folder holds `self-host-agenta`
- **AND** it holds none of the internal skills from `.agents/skills`

#### Scenario: A reader looks for the command

- **WHEN** a person reads a README, the self-host docs, the website or the blog post that names the command
- **THEN** the page shows the new command
- **AND** it does not name `agenta-skills`

### Requirement: The skill matches the code and the docs

Each environment variable, command, file path and docs link in the skill SHALL be valid for the version of the repository that contains the skill.

#### Scenario: A new user follows the skill

- **WHEN** a coding agent with only the skill and the public docs sets up Agenta on a clean machine
- **THEN** the sanity check in the skill passes
- **AND** the user can sign up and run one agent

#### Scenario: The docs own a list

- **WHEN** the skill needs the list of secrets to generate
- **THEN** it links to the docs page that owns the list and does not repeat it

### Requirement: Agents are told to update the skill

The root `AGENTS.md` SHALL tell agents to update `skills/self-host-agenta/` in the same pull request as a change to how people self-host Agenta.

#### Scenario: A required secret is added

- **WHEN** an agent adds a secret that the API needs at startup
- **THEN** its loaded instructions tell it to search the skill and update it in the same pull request

#### Scenario: An agent searches for places to update

- **WHEN** an agent runs the searches in `keep-docs-in-sync` for a renamed environment variable
- **THEN** the results include the matching pages under `docs/docs/` and the matching files under `skills/`

### Requirement: The old repository sends people to the new skill

The `agenta-skills` repository SHALL deliver a `self-host-agenta` skill that contains only the new install command, and it SHALL be archived.

#### Scenario: Someone uses the old command

- **WHEN** a coding agent runs `npx skills add Agenta-AI/agenta-skills`
- **THEN** it gets a skill that tells it to run the new command

#### Scenario: Someone updates an earlier installation

- **WHEN** a user who installed the skill from the old repository runs `npx skills update`
- **THEN** the old content is replaced by the notice
