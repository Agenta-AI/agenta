# LLM gateway: Bedrock

## Purpose

Let Claude Code and Pi run Claude models on a Bedrock connection through the gateway, so the
Bedrock API key stays in the Agenta API, while a classic prompt on the same connection keeps
working.

## ADDED Requirements

### Requirement: The gateway calls bedrock-runtime
For a Bedrock connection with no own base URL, the gateway SHALL send Messages calls to `https://bedrock-runtime.{region}.amazonaws.com/anthropic/v1/messages`, and chat completions and responses calls to `/openai/v1/chat/completions` and `/openai/v1/responses` on the same host.

#### Scenario: Messages in an EU region
- **WHEN** Claude Code posts `/v1/messages` with model `eu.anthropic.claude-haiku-4-5-20251001-v1:0` on a Bedrock connection in `eu-central-1`
- **THEN** the gateway SHALL call `https://bedrock-runtime.eu-central-1.amazonaws.com/anthropic/v1/messages` with `Authorization: Bearer <Bedrock API key>` and the body unchanged

#### Scenario: Access-key connection
- **WHEN** the connection holds an access key pair and no Bedrock API key
- **THEN** the gateway SHALL refuse with the existing text "it holds an AWS access key, and the gateway calls Bedrock only with a Bedrock API key. Add a Bedrock API key to the connection"

### Requirement: Agent resolve serves Claude models on Bedrock
An agent resolve on a Bedrock connection SHALL return provider `anthropic` and deployment `bedrock` for a model id that contains `anthropic.claude`, and SHALL keep today's not-served answer for any other model.

#### Scenario: Claude Code on Bedrock
- **WHEN** a Claude Code agent runs on `us.anthropic.claude-haiku-4-5-20251001-v1:0` with the gateway on
- **THEN** the sandbox SHALL receive the gateway base URL and gateway credential, `CLAUDE_CODE_USE_BEDROCK=0`, and no AWS variable

#### Scenario: Non-Claude model
- **WHEN** an agent names a non-Claude model on a Bedrock connection
- **THEN** the resolve SHALL answer `llm_gateway_disabled` with the existing not-served message, as today

#### Scenario: Organization connection
- **WHEN** an organization shares a Bedrock connection with a Bedrock API key
- **THEN** the share SHALL succeed and an agent that names it SHALL resolve through the gateway

### Requirement: Pi runs Claude on Bedrock through the gateway
The harness capabilities SHALL allow Pi with deployment `bedrock`, and the runner SHALL register the Bedrock model under Pi's `anthropic` provider at the gateway route.

#### Scenario: Pi picker
- **WHEN** a user opens the model picker for a Pi agent in a project with a Bedrock connection
- **THEN** the picker SHALL offer that connection's Claude models

#### Scenario: Pi run
- **WHEN** a Pi agent runs on `us.anthropic.claude-haiku-4-5-20251001-v1:0` on a Bedrock connection with the gateway on
- **THEN** Pi SHALL post Anthropic Messages to the gateway and the sandbox SHALL hold no AWS key

#### Scenario: Gateway off
- **WHEN** the administrator turned the gateway off
- **THEN** the docs SHALL say that Pi on Bedrock needs the gateway on

### Requirement: The Bedrock form and test match the gateway
The Bedrock connection form SHALL ask for a Bedrock API key and an AWS region, both required, and the connection test SHALL list the inference profile ids of that region.

#### Scenario: Form
- **WHEN** a user adds a Bedrock connection
- **THEN** the form SHALL show "Bedrock API key" and "AWS region" and SHALL NOT show access key fields

#### Scenario: Connection test
- **WHEN** the user tests a Bedrock connection in `us-east-1`
- **THEN** the API SHALL call `GET https://bedrock.us-east-1.amazonaws.com/inference-profiles` with the key and list `inferenceProfileSummaries[].inferenceProfileId`, for example `us.anthropic.claude-haiku-4-5-20251001-v1:0`

### Requirement: A classic prompt uses the Bedrock API key
The SDK SHALL pass a Bedrock connection's `aws_bearer_token_bedrock` to LiteLLM as `api_key` for provider `bedrock`.

#### Scenario: Prompt on Agenta Cloud
- **WHEN** a classic prompt runs on a Bedrock connection that holds only a Bedrock API key, with host provider keys off
- **THEN** LiteLLM SHALL receive the key as `api_key`, and the call SHALL NOT raise `InvalidSecretsV0Error`
