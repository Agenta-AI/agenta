# Design: gateway on by default for self-hosted installs

Code read on `origin/release/v0.132.1` at `b6d4133e06` on 2026-12-01. Every `file:line` below is
on that commit. Terms: the **harness** is the agent program (Pi, Claude Code or Codex). The
**sandbox** is where the harness runs: `local` (a child process in the runner container),
`inprocess` (inside the runner process, Pi only) or `daytona` (a remote cloud machine). The
**direct path** is the path with the gateway off: the SDK reads the key from the vault and puts
it into the sandbox.

## Context

### How a gateway call is built today

1. The services container resolves the agent's connection with `POST /gateways/llms/resolve`
   (`sdks/python/agenta/sdk/agents/platform/connections.py:1223-1250`). With the gateway off the
   API answers `llm_gateway_disabled` and the SDK reads the vault.
2. The SDK composes the gateway address from `AGENTA_API_URL` through `parse_url`
   (`sdks/python/agenta/sdk/agents/platform/connection.py:175-206`). `parse_url` rewrites
   `localhost` and `0.0.0.0` to `host.docker.internal` when `DOCKER_NETWORK_MODE=bridge`
   (`sdks/python/agenta/sdk/utils/helpers.py:15-50`). Compose sets that mode; Helm does not.
3. The route is `{base}/gateways/llms/{namespace}/{name}` plus `/v1`, except for `anthropic`
   and `mistral` (`sdks/python/agenta/sdk/agents/connections/endpoints.py:202-217`).
4. The SDK refuses plain HTTP to a host that is not loopback unless
   `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED` is true
   (`sdks/python/agenta/sdk/agents/connections/models.py:52-107`, `endpoints.py:246-255`). The
   runner repeats the rule (`services/runner/src/engines/sandbox_agent/run-plan.ts:512-559,
   700-717`). It also accepts the origin of `AGENTA_API_INTERNAL_URL`
   (`services/runner/src/apiBase.ts:89-96`).
5. Only an `inprocess` harness is moved to `AGENTA_API_INTERNAL_URL`, and only when the route's
   origin equals the runner's `AGENTA_API_URL` origin
   (`services/runner/src/engines/sandbox_agent/gateway-in-network.ts:23-31`,
   `apiBase.ts:67-86`).
6. The gateway serves `/v1/chat/completions`, `/v1/responses`, `/v1/messages` and `/v1/models`
   for `builtin`, `standard`, `custom` and `organization`, and Gemini native
   `streamGenerateContent` for `builtin` only
   (`api/oss/src/apis/fastapi/gateways/llms/proxy.py:440-541`, route at `:506-511`).

### What fails or changes with the gateway on, today

| Case | Today with the gateway on | Evidence |
| --- | --- | --- |
| Plain HTTP install at an IP or LAN name, Helm, or an env file without the opt-in | Every run fails with `gateway_insecure_endpoint` | `errors.py:226-272`; Helm leaves it unset, `values.yaml:147-154` |
| Helm with `apiUrl: http://localhost/api` | The harness in the runner pod calls its own pod; no answer | `hosting/kubernetes/oss/values.oss.example.yaml:12`; runner gets `AGENTA_API_INTERNAL_URL` only when set, `templates/runner-deployment.yaml:83-85` |
| Daytona with a `localhost` API address | The run starts; the first model call fails in the sandbox | loopback passes the check, `run-plan.ts:512-559` |
| API container without internet access | The call fails with "The upstream could not be reached." or a resolve error | `api/oss/src/core/gateways/egress.py:288-335, 494-497` |
| Custom provider on a private address, Helm | `blocked target: Upstream URL resolves to a blocked IP range.` | code default false, `env.py:1284-1286`; Helm leaves it unset, `values.yaml:133-146` |
| Custom provider, model not in its saved list | `Model <m> is not offered by custom/<slug>` | `api/oss/src/core/gateways/llms/service.py:896-907`; `llms/types.py:28-41` |
| Custom provider with no gateway record | `LLM endpoint not found: custom/<slug>` | `service.py:1258-1292`; `llms/types.py:11-15` |
| Pi on the user's own Gemini key | Pi switches from Google's native format to OpenAI chat completions; no thinking level, no images, a 128k context default | `service.py:788-795`; `services/runner/src/engines/sandbox_agent/pi-model-config.ts:592-612` writes only `{id}` |
| Bedrock connection | The API declines; the AWS key goes into the sandbox | `service.py:765-766`; `api/oss/src/core/gateways/types.py:66-85` |

### Mistral on Pi (checked for this spec)

Pi 1.5.2's `mistral` provider has the API name `mistral-conversations`, but its client posts a
chat-completions body to `{baseUrl}/v1/chat/completions` with `Authorization: Bearer`
(`@earendil-works/pi-ai@1.5.2`, `dist/api/mistral-conversations.js:160-175, 208-212`). The
gateway gives Pi `.../standard/mistral` with no `/v1` (`endpoints.py:203`), so Pi posts
`/standard/mistral/v1/chat/completions`, a served route (`proxy.py:447`). The gateway relays to
`https://api.mistral.ai/v1/chat/completions`
(`api/oss/src/core/gateways/llms/providers/passthrough/routing.py:31`). So a Mistral key on Pi
works through the gateway by the code. The direct path gives Pi `https://api.mistral.ai/v1`
(`endpoints.py:28`), so Pi posts `/v1/v1/chat/completions` there. That fix is the separate PR F4,
not this change. A live run of Pi on Mistral through the gateway is in the G6 live tests.

## Goals / Non-Goals

Goals:

- A new standard self-hosted install (compose or Helm, local sandbox) runs Pi, Claude Code and
  Codex through the gateway with no extra setting.
- A setup the code cannot fix (network) fails at the start of the run with one message that
  names the address and the setting to change.
- Pi on a Gemini key and Claude Code or Pi on Bedrock keep the provider's native format through
  the gateway.
- The classic prompt playground, the completion app and the chat app keep working. They never
  use the gateway; they call providers through LiteLLM in the services container.

Non-goals:

- Removing `AGENTA_LLM_GATEWAY_ENABLED`. It stays (owner decision, 2026-12-01).
- Bedrock access-key (SigV4) connections through the gateway, non-Claude models on Bedrock for
  agents, and Codex on Bedrock.
- Moving the classic prompt path onto the gateway.
- A second Kubernetes Ingress for long routes. G7 documents the annotations.

## Decisions

### D1. How Pi reaches the native Gemini route on the user's own key (G3)

| Option | What changes | Trade-off |
| --- | --- | --- |
| A. Keep the resolve rewrite to `openai` + `custom`, set `protocol: gemini`, and copy Pi's model facts into the runner's `models.json` plan | API one line; runner: pass Pi's registry into `buildPiModelConfigPlan`, widen the plan's model type, serialize the facts | Two places describe a Gemini model; the built-in rule "no reasoning flag" must be split from the own-key rule |
| **B. Stop the rewrite. The resolve keeps provider `gemini` and deployment `direct`. The SDK route for `gemini` ends in `/v1beta`. Pi's own `google` provider is pointed at the gateway by the existing provider override** | API: drop the `gemini` branch at `service.py:788-795`, add two routes; SDK: one entry in the route rule; runner: no change | Same mechanism as OpenAI and Anthropic keys on Pi (`pi-assets.ts:656-668`). Pi keeps its catalog facts and the PR 8763 registration for models it lacks |

Chosen: **B**. It removes a special case instead of adding one. The runner already maps
`gemini` to Pi's `google` (`pi-model-config.ts:306-312`). Pi's Google client appends
`/models/<id>:streamGenerateContent` to a base that carries its version, which is why the SDK
route for `gemini` must end in `/v1beta` (the direct base already does, `endpoints.py:27`).

### D2. Which namespaces get the native Gemini route (G3)

| Option | Trade-off |
| --- | --- |
| Project keys only (`standard`) | An organization Gemini key resolves to the same provider and would get a route the gateway does not serve |
| **`standard` and `organization`** | Two routes on one handler; every Gemini provider key behaves the same |

Chosen: **both**. Routes: `/standard/{provider}/v1beta/models/{model}:streamGenerateContent` and
`/organization/{slug}/v1beta/models/{model}:streamGenerateContent`, with the same model check as
the built-in route (`_BARE_GEMINI_MODEL`, `proxy.py:153`).

### D3. The key header on the native Gemini call (G3)

Google AI Studio's native API takes the key in `x-goog-api-key`. The gateway sends
`Authorization: Bearer` to every direct provider except Anthropic
(`passthrough/auth.py:17-19`). Chosen: the native Gemini call on a direct Gemini key sends
`x-goog-api-key: <key>`; the chat-completions call keeps `Authorization: Bearer`. The upstream
URL is `https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse`.
Today the adapter sends every native call to Vertex (`passthrough/adapter.py:423-427`); it then
picks the URL by deployment kind.

### D4. The plain HTTP rule (G5)

| Option | Trade-off |
| --- | --- |
| Keep `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED` and set it in Helm | One more setting; installs without it keep failing |
| **Accept plain HTTP when the route's origin is the install's own API address; remove the setting** | The administrator already chose that address for the whole install; no setting to forget |

Chosen: **the own-address rule**. SDK: plain HTTP passes when the route's origin equals the
origin of `parse_url(AGENTA_API_URL)`. Runner: plain HTTP passes when the route's origin equals
the origin of its `AGENTA_API_URL`, where a public host `localhost` or `0.0.0.0` also matches
`host.docker.internal` (the SDK's own rewrite), or the origin of `AGENTA_API_INTERNAL_URL`
(today). Plain HTTP to any other host stays refused with `gateway_insecure_endpoint`, whose next
step drops the removed setting.

### D5. Which runs move to the internal API address (G5)

Today only `inprocess` moves (`gateway-in-network.ts:23`, trait `harnessInRunner`). A `local`
harness is a child process in the runner container and has the same network. Chosen: move a run
when its harness runs on the runner, which the existing traits already say: `harnessInRunner` or
not `commandsInRemoteSandbox` (`services/runner/src/config/runner-config.ts:45-48`). `daytona`
never moves. The origin match uses the same `localhost` to `host.docker.internal` equality as
D4. No new trait.

### D6. The internal API address on Helm (G5)

The runner gets `AGENTA_API_INTERNAL_URL` only when `agenta.apiInternalUrl` is set
(`templates/runner-deployment.yaml:83-85`). The cron deployment already defaults it to
`http://<fullname>-api:<port>` (`templates/cron-deployment.yaml:4, 71-73`). Chosen: the runner
deployment renders the same default when the value and the runner's env do not set it.

### D7. The start-of-run reachability check (G5)

| Option | Trade-off |
| --- | --- |
| Check from the runner for every sandbox | The runner's network is not the sandbox's network on Daytona |
| **Daytona only: refuse a loopback gateway host before the sandbox starts; for other hosts, one request from inside the sandbox while the sandbox is prepared** | After D5, `local` and `inprocess` use the internal address the runner itself uses, so a check there proves nothing new |

Chosen: **Daytona only**. Loopback hosts are `localhost`, `127.0.0.1`, `::1` and
`host.docker.internal` (the set at `run-plan.ts:516-521`). The in-sandbox request is one `curl`
to the gateway route with a 10 second limit, run next to the credential preflight
(`services/runner/src/engines/sandbox_agent/environment.ts:1021-1081`). Any HTTP status counts as
reachable. A DNS failure, a refused connection, a TLS failure or the time limit fails the run
with one message (`sandbox_unreachable_gateway` below). The check runs only when the run carries
gateway credentials.

### D8. The message when the API cannot reach the provider (G5)

The transport table is shared with the MCP relay (`egress.py:457-497`). Chosen: only the LLM
adapter changes its text, for two causes: the provider host does not resolve
(`EgressRefusedError` with `unresolvable`, `adapter.py:461-466`) and the connection fails
(`httpx.ConnectError`, cause `connect_error`, `adapter.py:489-496`). Timeouts, proxy errors and
blocked ranges keep their texts.

### D9. The custom provider messages (G5)

Only an agent resolve in the `custom` namespace changes its text. The built-in and organization
texts stay. The not-found text applies where `_resolve_slug_target` ends in a custom miss
(`service.py:1290-1292`).

### D10. Private addresses for custom providers on Helm (G5)

Chosen: Helm renders `AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED=true` by default, as the compose
templates do (`env.oss.gh.example:295`). The code default stays `false` (`env.py:1284-1286`), so
an install that does not use the chart keeps the block. The value also lifts the HTTPS and range
checks for MCP servers on Helm, which is the compose behavior today. The schema text that claims
a chart default of `true` (`values.schema.json:689`) becomes true.

### D11. Bedrock through the gateway (G4)

| Part | Chosen | Reason |
| --- | --- | --- |
| Upstream | `https://bedrock-runtime.{region}.amazonaws.com`, Messages at `/anthropic/v1/messages`, chat completions and responses at `/openai/v1/...` | Live calls on 2026-12-01: HTTP 200 in us-east-1 and eu-central-1 with a region-prefixed inference profile id; the short id `anthropic.claude-haiku-4-5` answers 400 |
| Auth header | `Authorization: Bearer <Bedrock API key>`, unchanged (`passthrough/auth.py:105-125`) | Both `x-api-key` and Bearer answered 200 |
| Resolve | A Claude model on Bedrock (id contains `anthropic.claude`) resolves to provider `anthropic`, deployment `bedrock`. A non-Claude model keeps today's not-served answer | Claude Code runs only Claude; Pi is offered only Claude on Bedrock. Reuses `LLMGatewayConnectionNotServedError` |
| Served set | Add `BEDROCK` to `LLM_GATEWAY_SERVED_DEPLOYMENT_KINDS` (`llms/types.py:178-192`) | The set excluded Bedrock only because of the mantle host; organizations can then share a Bedrock connection |
| Claude Code | No runner change: the gateway branch exists (`runtime-policy.ts:296-303`) | |
| Pi | Add `bedrock` to `pi_core` deployments (`sdks/python/agenta/sdk/agents/capabilities.py:438`). The existing override points Pi's `anthropic` provider at the gateway, and the PR 8763 registration adds the Bedrock id under `anthropic` | No new runner path |
| Form | Bedrock API key and AWS region, both required; the access-key fields leave the Bedrock form | The gateway serves only Bedrock API keys |
| Connection test | `GET https://bedrock.{region}.amazonaws.com/inference-profiles?maxResults=100` with the key; list `inferenceProfileSummaries[].inferenceProfileId` | Live call listed 30 Claude profiles in us-east-1 and 29 in eu-central-1. Today it lists foundation model ids that `bedrock-runtime` refuses on demand (`api/oss/src/core/providers/adapters.py:402-438`) |
| Classic prompt | `prepare_aws_call_kwargs` passes `aws_bearer_token_bedrock` to LiteLLM as `api_key` for `bedrock` | LiteLLM 1.109.1 reads a Bedrock API key only from `api_key` or the process env (`litellm/llms/bedrock/base_aws_llm.py:218-219`). Today the SDK counts only `api_key` as a Bedrock key (`sdks/python/agenta/sdk/litellm/mockllm.py:91-94`) and refuses the call where host keys are off (`:128-138`) |
| Gateway off | Pi on Bedrock is not supported with the gateway off; the docs say so | Pi has no direct Bedrock path in the runner |

### D12. Long calls through a Kubernetes ingress (G7)

The chart sets no timeout annotation; ingress-nginx cuts a response after 60 seconds by
default, and the chart's default class is Traefik, which sets no limit. Chosen: documentation in
G7 (the gateway relay paths join the "long routes" text in `hosting/kubernetes/README.md` and
the Kubernetes docs, with 1820 seconds). No second Ingress in the chart.

### D13. The setting stays

`AGENTA_LLM_GATEWAY_ENABLED` keeps its name and meaning. Its default becomes `true` in the code,
the templates and Helm. An install whose env file says `false` stays off until the administrator
changes that line. The upgrade notes and the release notes say how to turn the gateway off.

## Contract

### Settings

| Setting | Before | After | Where |
| --- | --- | --- | --- |
| `AGENTA_LLM_GATEWAY_ENABLED` | default `false`; templates `false`; Helm `llmGateway.enabled: false` | default `true`; templates `true`; Helm `true` | G6 |
| `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED` | read by services and runner, default off | removed from code, compose files, templates, Helm values, schema and helpers | G5 |
| `AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED` | code `false`; compose templates `true`; Helm unset | Helm renders `true` by default; code and compose unchanged | G5 |
| `AGENTA_API_INTERNAL_URL` on the Helm runner | only when `agenta.apiInternalUrl` is set | defaults to `http://<fullname>-api:<port>` | G5 |
| `AGENTA_TESTS_EXPECT_LLM_GATEWAY` in the Railway workflow | `"off"` | line removed | G6 |

### Routes (new)

| Route | Namespace | Upstream |
| --- | --- | --- |
| `POST /gateways/llms/standard/{provider}/v1beta/models/{model}:streamGenerateContent` | `standard` | AI Studio native, `x-goog-api-key` |
| `POST /gateways/llms/organization/{slug}/v1beta/models/{model}:streamGenerateContent` | `organization` | the same |

Errors on these routes use Google's error shape, as the built-in route does (`proxy.py:156-170, 703`).

### User-facing texts

Texts marked NEW need the owner's approval before the PR merges.

| Code | Text | State |
| --- | --- | --- |
| `sandbox_unreachable_gateway` (runner run error) | "The sandbox cannot reach the Agenta API at `<origin>`. Set AGENTA_API_URL to an address that the sandbox can reach." | NEW |
| upstream error detail (LLM gateway) | "The Agenta API cannot reach `<host>`. Give the API container outbound access to the model provider." | NEW |
| `model_not_available`, custom namespace | "The model `<m>` is not in the model list of the provider `<slug>`. Open the provider in Settings and add the model." | NEW (replaces "Model `<m>` is not offered by custom/`<slug>`") |
| `endpoint_not_found`, agent resolve, custom namespace | "Open the provider `<slug>` in Settings and save it once." | NEW (replaces "LLM endpoint not found: custom/`<slug>`") |
| `gateway_insecure_endpoint` next step (SDK) | "Serve the deployment over HTTPS." | Shortened existing text |
| `gateway_insecure_endpoint` (runner) | "gateway credentials require an effective HTTPS endpoint; serve the deployment over HTTPS" | Shortened existing text |
| Bedrock auth refusal | existing texts at `passthrough/auth.py:116-123` | Reused |
| Bedrock form | existing labels "Bedrock API key", "AWS region"; the note "Use a Bedrock API key, or an access key ID + secret access key below." is deleted | No new text |

Docs sentences are written in G7 and reviewed by the owner in that PR.

## Risks / Trade-offs

- All agent model calls pass through the API container. An API restart cuts calls in flight.
  Accepted by the owner.
- Version skew: a services image older than G3 sends Pi to `/standard/gemini/v1` while the API
  resolves `gemini` as `direct`; Pi then posts to a path the gateway does not serve. Compose and
  Helm pin all images to one tag by default.
- Pi through the gateway sends the `anthropic-beta` header to Bedrock. The G4 live test checks
  that `bedrock-runtime` accepts Pi's betas. If it refuses one, the gateway stops forwarding
  `anthropic-beta` on Bedrock routes (a header change; the body is untouched).
- Pi's Anthropic message threads turn on only for `api.anthropic.com`
  (`pi-ai dist/api/anthropic-messages.js:162-163`), so through the gateway Pi sends the full
  history each turn. Usage can rise; no change planned.
- The Daytona reachability request adds one `curl` per new sandbox, run while the sandbox is
  prepared.
- Helm with private egress allowed lets any project user point a custom provider or an MCP
  server at a private address, as compose does today. An operator who does not want this sets
  `gatewayEgress.insecureAllowed: false`.

## Migration

None. Defaults change in code, templates and the chart. The upgrade notes (G7) list the actions
for the administrator, including how to turn the gateway off.

## Decisions made by the orchestrator

The owner decided the product questions on 2026-12-01: the default turns on, the setting stays,
native Gemini and Bedrock ship in the same release as the default. The decisions below fill what
was still open. Each one is the simplest option that fits those decisions, and the owner can
overturn it.

| # | Decision | Reason |
| --- | --- | --- |
| O1 | Gemini key resolves as `gemini` + `direct`; Pi's own `google` provider is pointed at the gateway (D1) | Reuses the path of OpenAI and Anthropic keys; removes a special case |
| O2 | The native Gemini route also serves organization Gemini keys (D2) | Same resolve result for both; one handler |
| O3 | Plain HTTP allowed only to the install's own API address; the setting is removed (D4) | No setting to forget; other hosts stay refused |
| O4 | The in-network move covers `local` with existing traits; Helm defaults the runner's internal URL like cron (D5, D6) | No new trait or value |
| O5 | The reachability check runs for Daytona only (D7) | Other sandboxes use the runner's own internal hop |
| O6 | The provider-unreachable text is for the LLM gateway only (D8) | The MCP text is out of scope |
| O7 | Helm allows private egress by default, as compose (D10) | Plan page; makes the schema text true |
| O8 | Bedrock: Claude models only; Bearer header kept; access-key fields leave the form; organizations may share Bedrock; Pi on Bedrock needs the gateway on (D11) | Live calls of 2026-12-01; one way to connect; no direct Pi path exists |
| O9 | Kubernetes ingress timeouts are documented, not rendered by the chart (D12) | The chart's default class (Traefik) has no limit |
| O10 | No Mistral change here; F4 fixes the direct path | Pi's Mistral client posts chat completions to `/v1/chat/completions`, which the gateway serves |
| O11 | G3, G4 and G5 are built in parallel although they share four files | Different functions; separate worktrees; merge order G5, G3, G4 |
| O12 | The stall test is a manual `uv run` script, its result goes into the G3 PR, and a stall count above 0 goes to the owner | It needs a real Gemini key and 240 paid calls, which CI does not have |
