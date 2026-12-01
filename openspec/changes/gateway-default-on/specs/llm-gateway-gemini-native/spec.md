# LLM gateway: native Gemini for a Gemini provider key

## Purpose

Let Pi call a Gemini model on the user's own Gemini key through the gateway in Google's native
protocol, with the same thinking, image input and context window as with the gateway off.

## ADDED Requirements

### Requirement: A Gemini key resolves as a direct Gemini connection
An agent resolve for a Gemini provider key SHALL return provider `gemini` and deployment
`direct`, and the SDK SHALL give the harness the gateway route that ends in `/v1beta`.

#### Scenario: Project Gemini key
- **WHEN** a Pi agent on model `gemini/gemini-2.5-flash` with the project's Gemini key resolves with the gateway on
- **THEN** the resolution SHALL name provider `gemini` and deployment `direct`
- **AND** the endpoint base SHALL be `{AGENTA_API_URL}/gateways/llms/standard/gemini/v1beta`

#### Scenario: Same Pi model as the direct path
- **WHEN** the same agent runs once with the gateway on and once with it off
- **THEN** Pi SHALL select the same model id (`google/<model>`) in both runs

### Requirement: The gateway serves Gemini native streaming for provider keys
The gateway SHALL serve `POST /gateways/llms/standard/{provider}/v1beta/models/{model}:streamGenerateContent` and `POST /gateways/llms/organization/{slug}/v1beta/models/{model}:streamGenerateContent` and relay the body unchanged to Google AI Studio's native `streamGenerateContent` with `alt=sse`.

#### Scenario: Relay to AI Studio
- **WHEN** Pi posts a native request to the standard route for model `gemini-2.5-flash`
- **THEN** the gateway SHALL call `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse`
- **AND** it SHALL send the project's key in `x-goog-api-key` and SHALL NOT forward the caller's `x-goog-api-key` or `Authorization`

#### Scenario: Built-in route unchanged
- **WHEN** Pi posts a native request on the `builtin` route
- **THEN** the gateway SHALL relay to Vertex AI as today

#### Scenario: Bad model id
- **WHEN** the model segment is not a bare Gemini id
- **THEN** the gateway SHALL answer 400 in Google's error shape with the built-in route's text "The model must be a bare Gemini model id."

#### Scenario: Upstream error shape
- **WHEN** Google answers an error on the standard route
- **THEN** Pi SHALL receive Google's error shape, as on the built-in route

### Requirement: Pi keeps its own Gemini model facts
On a gateway run with a Gemini key, the runner SHALL point Pi's own `google` provider at the gateway route with the existing provider override, so Pi uses its catalog facts for the model.

#### Scenario: Thinking and images
- **WHEN** a Pi agent with a thinking level and an image attachment runs on `gemini-2.5-flash` through the gateway
- **THEN** the request Pi sends SHALL carry the thinking configuration and the image part
- **AND** the gateway SHALL relay both to Google unchanged except the thinking level normalization the native route already applies

#### Scenario: Model newer than Pi
- **WHEN** the agent names a Gemini model that the installed Pi does not know
- **THEN** the runner SHALL register it under `google` as on the direct path, and the run SHALL use the native route

### Requirement: The stall test passes on the native own-key route
Before G3 merges, the stall test SHALL run 120 follow-up calls that carry two tool calls with thought signatures through the standard native route, and the PR SHALL report the number of stalls on it and on the OpenAI-compatible route for the same key.

#### Scenario: Acceptance
- **WHEN** the stall test runs against a dev stack with a real Gemini key
- **THEN** a call that sends no first byte within 90 seconds SHALL count as a stall
- **AND** the native route SHALL show 0 stalls in 120 calls, or the count SHALL go to the owner before merge
