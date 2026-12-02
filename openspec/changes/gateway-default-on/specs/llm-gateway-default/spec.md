# LLM gateway: on by default

## Purpose

Turn the gateway on for every new self-hosted install, keep the setting that turns it off, and
tell administrators both.

## ADDED Requirements

### Requirement: The gateway is on by default
The code default of `AGENTA_LLM_GATEWAY_ENABLED` SHALL be `true`, and the four compose env templates and the Helm value `llmGateway.enabled` SHALL set `true`.

#### Scenario: New compose install
- **WHEN** an administrator copies `env.oss.gh.example` and starts the stack
- **THEN** agent model calls SHALL go through the gateway

#### Scenario: New Helm install
- **WHEN** an administrator installs the chart with default values
- **THEN** the API, services, workers, cron and alembic containers SHALL receive `AGENTA_LLM_GATEWAY_ENABLED=true`

#### Scenario: Env file without the line
- **WHEN** an env file has no `AGENTA_LLM_GATEWAY_ENABLED` line
- **THEN** the gateway SHALL be on

### Requirement: The setting turns the gateway off
`AGENTA_LLM_GATEWAY_ENABLED=false` SHALL turn the gateway off, as today, and the docs and release notes SHALL say how.

#### Scenario: Turned off
- **WHEN** the env file says `AGENTA_LLM_GATEWAY_ENABLED=false`
- **THEN** the SDK SHALL read keys from the vault and put them into the sandbox, as today

#### Scenario: Upgrade notes
- **WHEN** an administrator reads the upgrade notes for the release
- **THEN** they SHALL find how to turn the gateway on in an env file that says `false`, how to turn it off, and the network requirements

### Requirement: The gateway acceptance tests run in CI
The Railway test workflow SHALL run the gateway acceptance suites with the gateway on, and a skipped gateway suite SHALL fail the job.

#### Scenario: Railway workflow
- **WHEN** `.github/workflows/44-railway-tests.yml` runs on a preview
- **THEN** it SHALL NOT set `AGENTA_TESTS_EXPECT_LLM_GATEWAY` to `off`, and the gateway acceptance tests SHALL pass

### Requirement: Prompts keep working
The classic prompt playground, the completion app and the chat app SHALL answer with the gateway on, as they do with it off.

#### Scenario: Classic prompt
- **WHEN** the gateway is on and a user runs a prompt in the classic playground with an OpenAI key
- **THEN** the services container SHALL call OpenAI through LiteLLM with the vault key, as today
