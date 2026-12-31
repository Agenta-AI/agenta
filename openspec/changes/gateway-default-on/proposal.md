# Gateway on by default for self-hosted installs

Status: proposal, not implemented. Code read on `origin/release/v0.132.1` at `b6d4133e06`.

## Why

The Agenta LLM gateway is the part of the Agenta API that receives a model call from an agent,
adds the provider key, and sends the call on to the provider. With the gateway on, the provider
key never enters the sandbox. Agenta Cloud has it on. A self-hosted install has it off: the code
default is `false` (`api/oss/src/utils/env.py:1331`), and the four compose env templates and the
Helm chart write `false` too (`hosting/docker-compose/oss/env.oss.gh.example:278`,
`hosting/kubernetes/helm/values.yaml:130-131`).

The owner decided on 2026-12-01 that the gateway is on by default for self-hosted installs, and
that the setting `AGENTA_LLM_GATEWAY_ENABLED` stays so an administrator can turn it off. Before
the default can change, the installs where the gateway path fails must work, or fail at once
with a message that says what to change. Two routes must also go through the gateway with their
native format: the user's own Gemini key, and Bedrock.

## What Changes

The work ships as milestones. Each one ships on its own PR and leaves the product working.

- **G1 (in work in another PR, out of this task list).** The nginx option of compose gets its
  own block for the gateway path: no request limit, no buffering, a 1820 second wait.
- **G2 (in work in another PR, out of this task list).** With two keys for one provider and no
  named connection, the gateway picks the key the way the direct path does.
- **G3. Native Gemini for the user's own key.** The gateway serves Google's native
  `streamGenerateContent` for a Gemini provider key, as it already does for the built-in
  models. Pi keeps its own Google client, with thinking, images and its context facts. The
  stall test (120 follow-up calls with tool calls and thought signatures) is the acceptance
  check.
- **G4. Bedrock through the gateway.** The gateway calls Amazon's `bedrock-runtime` at
  `/anthropic/v1/messages` with a Bedrock API key, for Claude Code and for Pi. The connection
  form asks for a Bedrock API key and a region. The connection test lists the inference
  profile names `bedrock-runtime` accepts. Pi is offered Bedrock in the model picker. A
  classic prompt on the same connection keeps working. G4 ships in the same release as the
  default (owner decision, 2026-12-01).
- **G5. Fixes for installs where the gateway path fails.** Plain HTTP to the install's own
  `AGENTA_API_URL` is accepted, and `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED` is removed. A
  runner whose harness runs on the runner reaches the gateway over the internal API address,
  also on compose and Helm. A Daytona run checks at its start that the sandbox reaches the
  gateway. The API names the provider host it cannot reach. Helm allows private addresses for
  custom providers, as compose does. Two custom-provider errors get clearer texts.
- **G6. The default.** The code default, the four compose env templates, the Helm value and
  schema text, and the configuration reference say `true`. The gateway acceptance tests run
  in the Railway test workflow.
- **G7. Docs.** Upgrade notes (including how to turn the gateway off), a "Network requirements
  for agent runs" section, a troubleshooting table, the Daytona step, the Kubernetes examples
  and long-route timeouts.

## Capabilities

### New Capabilities

- `llm-gateway-gemini-native`: the gateway serves a Gemini provider key in Google's native
  protocol to Pi.
- `llm-gateway-bedrock`: the gateway serves a Bedrock connection with a Bedrock API key to
  Claude Code and Pi, and the connection form, test and classic prompt path match it.
- `llm-gateway-self-hosted-path`: the network and error behavior a self-hosted install needs
  for the gateway path.
- `llm-gateway-default`: the gateway is on by default, the setting turns it off, and the docs
  say both.

### Modified Capabilities

None. No archived spec in `openspec/specs/` covers the LLM gateway.

## Impact

- API: `api/oss/src/core/gateways/llms/` (service, routing, auth, adapter, types),
  `api/oss/src/apis/fastapi/gateways/llms/proxy.py`, `api/oss/src/core/providers/adapters.py`,
  `api/oss/src/utils/env.py`.
- SDK: `sdks/python/agenta/sdk/agents/connections/` (models, endpoints, errors),
  `sdks/python/agenta/sdk/agents/capabilities.py`, `sdks/python/agenta/sdk/litellm/mockllm.py`.
- Runner: `services/runner/src/apiBase.ts`,
  `services/runner/src/engines/sandbox_agent/` (run-plan, gateway-in-network, environment).
- Web: `web/packages/agenta-entities/src/secret/core/providerFields.ts`.
- Hosting: the four compose env templates and compose files, the Helm chart (values, schema,
  runner deployment, helpers, tests), `.github/workflows/44-railway-tests.yml`.
- Docs: `docs/docs/self-host/` (upgrading, networking, configuration, Daytona, Kubernetes),
  `hosting/kubernetes/README.md`.
- Every agent model call passes through the API container. The owner accepted this on
  2026-12-01.
