# Tasks

Each milestone ships on its own PR into the open release branch. Parentheses name the spec
requirement. All file lines are on `origin/release/v0.132.1` at `b6d4133e06`. Sizes are
estimates for one engineer.

## Milestone plan

| Milestone | Tasks | Size | Depends on | Parallel group | Merge order |
| --- | --- | --- | --- | --- | --- |
| G1 nginx settings for the gateway path | other PR (8764) | in work | none | 0 | 1 |
| G2 key choice like the direct path | other PR | in work | none | 0 | 2 |
| G5 fixes for installs where the path fails | 3 | 4 to 5 days | none | 1 | 3 |
| G3 native Gemini for a Gemini key | 1 | 2 to 3 days | none | 1 | 4 |
| G4 Bedrock through the gateway | 2 | 4 to 6 days | none | 1 | 5 |
| G6 the default and the CI tests | 4 | 1.5 to 2.5 days | G1 to G5 merged | 2 | 6 |
| G7 docs | 5 | 2 days | texts of G5 and G6 (final in this spec) | 1 (draft), merges last | 7 |

- Group 1 starts at once: G3, G4, G5 and the G7 draft. G3, G4 and G5 touch some of the same
  files (`llms/service.py`, `passthrough/routing.py`, `passthrough/adapter.py`,
  `connections/endpoints.py`), in different functions. Each runs in its own worktree; the later
  PR merges its base in before review.
- Group 2: G6 starts when G1 to G5 are open, and merges after all of them, because the default
  must not turn on before the fixes, the native Gemini route and Bedrock are in (owner
  decisions, 2026-12-01).
- The release that carries G6 also carries G1 to G5 and G7.

Every milestone ends with the same prompt check: on the dev stack with its branch deployed, a
prompt in the classic playground on an OpenAI key and on an Anthropic key answers, a completion
app and a chat app answer, and `cd sdks/python && uv run --no-sync python -m pytest
oss/tests/pytest/unit -q -k "secrets or litellm or mockllm or aws"` passes.

## 1. G3: native Gemini for a Gemini key

- [ ] 1.1 Resolve: remove the `gemini` branch at `api/oss/src/core/gateways/llms/service.py:788-795`, so a Gemini key resolves as provider `gemini`, deployment `direct`, with the same model id as the direct path. (A Gemini key resolves as a direct Gemini connection)
- [ ] 1.2 SDK route: `gateway_route` returns `{route}/v1beta` for `gemini` (`sdks/python/agenta/sdk/agents/connections/endpoints.py:202-217`). (A Gemini key resolves as a direct Gemini connection)
- [ ] 1.3 Routes: add `/standard/{provider}/v1beta/models/{model}:streamGenerateContent` and `/organization/{slug}/v1beta/models/{model}:streamGenerateContent` next to the built-in route (`api/oss/src/apis/fastapi/gateways/llms/proxy.py:506-511`), with the `_BARE_GEMINI_MODEL` check and the Google error shape. (The gateway serves Gemini native streaming)
- [ ] 1.4 Upstream: in `passthrough/adapter.py:423-427` pick the native URL by deployment kind: Vertex as today, direct `gemini` to `https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse` (new helper next to `vertex_gemini_native_url`, `passthrough/routing.py:172-178`). Send the key in `x-goog-api-key` on this call only (`passthrough/auth.py:17-19`). Fix the comment at `service.py:1562` that says the native door serves only built-in models. The request body of an own key goes to Google unchanged: the gateway does not apply the built-in route's thinking normalization to it. The same handler also serves `/standard/{provider}/v1/models/{model}:streamGenerateContent` and `/organization/{slug}/v1/...`, because an agent service older than this change builds a `/v1` base for `gemini`; a newer API must keep such a mixed deployment working. (The gateway serves Gemini native streaming)
- [ ] 1.5 Unit tests (API): update `api/oss/tests/pytest/unit/gateways/test_gateways_llm_service.py:418-433` to the direct resolution; add to `test_gateways_gemini_native_door.py`: standard and organization routes match, AI Studio URL, `x-goog-api-key` set and caller key not forwarded, bad model id, Google error shape, built-in still on Vertex.
- [ ] 1.6 Unit tests (SDK and runner): `sdks/python/oss/tests/pytest/unit/agents/test_gateway_credentials.py` route ends in `/v1beta` for `gemini`; runner test that a gateway run with provider `gemini` writes the provider override for `google` with the gateway base and headers and no `models.json` plan (`services/runner/tests/unit/`). (Pi keeps its own Gemini model facts)
- [ ] 1.7 Stall test: add `api/oss/tests/manual/gateways/gemini_native_stall_check.py`, a `uv run` script with inline dependencies. It takes the API URL, an Agenta API key and a Gemini key from the environment, builds one conversation with two tool calls that carry thought signatures, sends 120 follow-up calls on the native standard route and 120 on the chat-completions route, and prints stalls (no first byte within 90 seconds) per route. Record the result in the PR. (The stall test passes on the native own-key route)
- [ ] 1.8 Design doc: add the own-key route to `docs/design/gemini-native-door/README.md`.
- [ ] 1.9 Live tests on the dev stack (gateway on): the wire (a native call with a Gemini key through `/standard/gemini/v1beta/...` streams; the upstream log shows AI Studio); a Pi agent on `gemini-3.8-flash` (Google no longer offers `gemini-2.5-flash` to new users) with tools over three turns, a thinking level and an image; the same agent on a Daytona sandbox; a Pi agent on a Gemini model newer than Pi. Then the prompt check.

## 2. G4: Bedrock through the gateway

- [ ] 2.1 Upstream: `_bedrock_url` (`api/oss/src/core/gateways/llms/providers/passthrough/routing.py:97-114`) uses `https://bedrock-runtime.{region}.amazonaws.com` with `/anthropic/v1/messages`, `/openai/v1/chat/completions`, `/openai/v1/responses`. Auth stays `Authorization: Bearer` (`passthrough/auth.py:105-125`). (The gateway calls bedrock-runtime)
- [ ] 2.2 Resolve: replace the refusal at `service.py:765-766` with the Claude mapping (model id contains `anthropic.claude` gives provider `anthropic`, deployment `bedrock`; any other model keeps `LLMGatewayConnectionNotServedError`). Add `BEDROCK` to `LLM_GATEWAY_SERVED_DEPLOYMENT_KINDS` (`llms/types.py:178-192`) and update its comment and the docstring at `api/oss/src/core/gateways/types.py:66-85`. (Agent resolve serves Claude models on Bedrock)
- [ ] 2.3 Pi: add `bedrock` to `pi_core` deployments (`sdks/python/agenta/sdk/agents/capabilities.py:438`). Check in the runner that the Pi model is requested as `anthropic/<bedrock id>` so the registration plan adds it under `anthropic` (`services/runner/src/engines/sandbox_agent/pi-model-config.ts:319-358`); change the request id only if it is not. (Pi runs Claude on Bedrock through the gateway)
- [ ] 2.4 Form: in `web/packages/agenta-entities/src/secret/core/providerFields.ts` remove `bedrock` from the access-key fields (`:124-140`), delete the note on `bearerToken` (`:115-119`), and make the requirement `[["bearerToken"]]` (`:198-202`). (The Bedrock form and test match the gateway)
- [ ] 2.5 Connection test: `BedrockAdapter` (`api/oss/src/core/providers/adapters.py:402-438`) calls `GET https://bedrock.{region}.amazonaws.com/inference-profiles?maxResults=100` and lists `inferenceProfileSummaries[].inferenceProfileId`. (The Bedrock form and test match the gateway)
- [ ] 2.6 Classic prompt: in `sdks/python/agenta/sdk/litellm/mockllm.py`, `prepare_aws_call_kwargs` moves `aws_bearer_token_bedrock` to `api_key` for `bedrock` when `api_key` is unset. (A classic prompt uses the Bedrock API key)
- [ ] 2.7 Unit tests: update the mantle and refusal tests (`api/oss/tests/pytest/unit/gateways/test_gateways_llm_routing_strategies.py:91-184`, `test_gateways_llm_relay_adapter.py:503-545`, `test_gateways_llm_endpoint_registrar.py:641-674`, `test_gateways_llm_service.py:551-569`, `test_gateways_llm_router.py:567`, `test_gateways_llm_organization_targets.py:275-289`, `test_served_deployments.py:15`, `api/oss/tests/pytest/unit/secrets/test_organization_secrets_service.py:205`, `sdks/python/oss/tests/pytest/unit/agents/platform/test_gateway_plane_fallbacks.py:178-225`, `sdks/python/oss/tests/pytest/unit/test_capabilities.py:81-85`); add a non-Claude refusal test, an inference-profile probe test, and a `prepare_aws_call_kwargs` test with only `aws_bearer_token_bedrock` and host keys off (`sdks/python/oss/tests/pytest/unit/test_aws_credentials_per_call.py`).
- [ ] 2.8 Live tests with the key in `~/.agenta-bedrock.env` (never printed): the wire, a streamed Messages call with a tool through the gateway in us-east-1 and eu-central-1; the connection test lists profiles; Claude Code and Pi agents on `us.anthropic.claude-haiku-4-5-20251001-v1:0` with tools, on the local sandbox and on Daytona, and in each run the sandbox environment holds no `AWS_` variable; Pi's `anthropic-beta` header is accepted (else apply the header change in design.md Risks); a classic playground prompt on the same connection answers. Then the prompt check.

## 3. G5: fixes for installs where the path fails

- [ ] 3.1 Plain HTTP rule in the SDK: `is_effective_https_endpoint` accepts plain HTTP whose origin equals `parse_url(AGENTA_API_URL)`; remove `INSECURE_HTTP_ENV_VAR` and `gateway_insecure_http_allowed` (`sdks/python/agenta/sdk/agents/connections/models.py:52-107`, `endpoints.py:246-255`); shorten `NEXT_STEP` and drop the `flag` detail (`connections/errors.py:226-272`). (Plain HTTP to the install's own API address is accepted)
- [ ] 3.2 Plain HTTP rule in the runner: replace `gatewayInsecureHttpAllowed` (`services/runner/src/engines/sandbox_agent/run-plan.ts:523-543`) with an own-address match in `apiBase.ts` (origin of `AGENTA_API_URL`, `localhost` and `0.0.0.0` matching `host.docker.internal`); shorten the refusal text (`run-plan.ts:713-715`). (Plain HTTP to the install's own API address is accepted)
- [ ] 3.3 Remove `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED` from the compose files (`docker-compose.gh.yml:364`, `.dev.yml`, `.gh.local.yml`, `.gh.ssl.yml`, EE files), the four env templates, the Helm values, schema, helper (`templates/_helpers.tpl:1031-1049`), example values, `sdks/python/oss/tests/pytest/conftest.py:28`, and its rows in `docs/docs/self-host/reference/01-configuration.mdx:1134,1149`. (Plain HTTP to the install's own API address is accepted)
- [ ] 3.4 In-network move: `routeGatewayInNetwork` (`gateway-in-network.ts:23-31`) moves runs whose traits say `harnessInRunner` or not `commandsInRemoteSandbox`; `inNetworkApiRoute` (`apiBase.ts:67-86`) uses the same host match. Helm: the runner deployment renders `AGENTA_API_INTERNAL_URL=http://<fullname>-api:<port>` when unset, as `templates/cron-deployment.yaml:4,71-73` does (`templates/runner-deployment.yaml:83-85`). (A harness on the runner uses the internal API address)
- [ ] 3.5 Daytona check: refuse a loopback gateway host for `daytona` in the run plan before the sandbox starts; run one in-sandbox `curl` (10 seconds, any HTTP status passes) next to the credential preflight (`environment.ts:1021-1081`), awaited before the harness starts; one message. (A Daytona run checks that the sandbox reaches the gateway)
- [ ] 3.6 Provider unreachable: in `passthrough/adapter.py:461-466` (unresolvable) and `:489-496` (`connect_error`) set the detail to the new text with the provider host. (The gateway names a provider it cannot reach)
- [ ] 3.7 Helm private egress: `gatewayEgress.insecureAllowed` renders `true` by default (`hosting/kubernetes/helm/values.yaml:133-146`, `values.schema.json:684-690`), and `hosting/kubernetes/helm/tests/test_gateway_values.py:145-150` expects `true`; update the configuration reference row at `01-configuration.mdx:1148`. (Helm allows private addresses for custom providers)
- [ ] 3.8 Custom provider texts: `LLMAgentModelNotAvailableError` (`llms/types.py:28-41`) and the custom miss in `_resolve_slug_target` (`service.py:1290-1292`) use the new texts for the `custom` namespace. (Custom provider errors say what to do)
- [ ] 3.9 Unit tests: SDK own-address rule (LAN IP passes, other host refused, explicit base URL not equal refused); runner own-address rule and `host.docker.internal` match (`services/runner/tests/unit/gateway-credentials.test.ts`, `gateway-in-network.test.ts`); `local` run moved, `daytona` not; Daytona loopback refusal and unreachable `curl`; Helm renders the internal URL and private egress (`test_gateway_values.py`, `test_runner_secret_absence.py`); API texts for unreachable provider and the two custom cases (`api/oss/tests/pytest/unit/gateways/`).
- [ ] 3.10 Live tests on the dev stack (gateway on): compose at `http://<LAN IP>/api` runs Pi, Claude Code and Codex with no extra setting; a Helm install in a local cluster with `apiUrl: http://localhost/api` and the local sandbox runs an agent; a Daytona run with a `localhost` address stops with the new text before a sandbox exists; a Daytona run with the public HTTPS address runs Pi, Claude Code and Codex; the API container with no outbound access gives the new provider text; an API container with `HTTPS_PROXY` reaches the provider; an Ollama custom provider on a private plain HTTP address answers on Helm; the two custom-provider errors show their texts. Then the prompt check.

## 4. G6: the default and the CI tests

- [ ] 4.1 Code default `True` (`api/oss/src/utils/env.py:1331`) and its docstring.
- [ ] 4.2 Templates `AGENTA_LLM_GATEWAY_ENABLED=true` (`hosting/docker-compose/oss/env.oss.gh.example:278`, `env.oss.dev.example:274`, `hosting/docker-compose/ee/env.ee.gh.example:278`, `env.ee.dev.example:277`) with a comment that says `false` turns it off.
- [ ] 4.3 Helm: `llmGateway.enabled: true` and its comment (`hosting/kubernetes/helm/values.yaml:125-131`), schema text (`values.schema.json:651`), test (`tests/test_gateway_values.py:141`).
- [ ] 4.4 Configuration reference: the defaults row (`docs/docs/self-host/reference/01-configuration.mdx:1146`) and the note on the LLM gateway (`:1173-1177`) say on by default and how to turn it off. The Railway template comment (`hosting/railway/oss/template/template.json:14`).
- [ ] 4.5 CI: remove `AGENTA_TESTS_EXPECT_LLM_GATEWAY: "off"` and its comment (`.github/workflows/44-railway-tests.yml:459-460`); fix what the gateway acceptance suites then report.
- [ ] 4.6 Live tests on a fresh dev stack from the templates (gateway on by default): Pi on OpenAI, Anthropic, Gemini, Groq and Mistral keys; Claude Code on Anthropic and on Bedrock; Codex on OpenAI; a custom provider; each on the local sandbox and on Daytona; the sandbox holds no provider key in any run. Then `AGENTA_LLM_GATEWAY_ENABLED=false`: the same Pi and Claude Code agents run on the direct path. Then the prompt check.

## 5. G7: docs

- [ ] 5.1 `docs/docs/self-host/upgrade-and-migrate/01-upgrading.mdx`, a section for the release: the gateway is on by default; an env file with `AGENTA_LLM_GATEWAY_ENABLED=false` stays off until the line is removed or set to `true`; how to turn it off; open and save a custom provider that fails with the new text; give the API container outbound access; on Daytona set `AGENTA_API_URL` to an address the sandbox reaches; Pi on Bedrock needs the gateway on.
- [ ] 5.2 `docs/docs/self-host/reference/02-networking.mdx`: a section "Network requirements for agent runs" (the sandbox reaches the API, the API reaches the provider, nothing cuts a long call), each for compose, Helm and Daytona with a command-line test; a table in "Troubleshooting Network Issues" (`:216`) from each error text to its cause and fix.
- [ ] 5.3 `docs/docs/self-host/agents/02-daytona.mdx`: a step "Make the Agenta API reachable from the sandbox" after step 4 (`:144`).
- [ ] 5.4 Kubernetes: `hosting/kubernetes/oss/values.oss.example.yaml` and `hosting/kubernetes/ee/values.ee.example.yaml` explain the internal API address and that `localhost` works only with the local sandbox; `docs/docs/self-host/deploy/03-deploy-to-kubernetes.mdx` says the same; the gateway relay paths join the long-route timeout text in `hosting/kubernetes/README.md` (section "Agents that call other agents") and the Kubernetes docs, with 1820 seconds and the ingress-nginx annotations.
- [ ] 5.5 Release notes text for the release: the gateway is on by default and how to turn it off. The owner approves it before it ships.
- [ ] 5.6 Check: `cd docs && pnpm build` passes; every error text in the troubleshooting table matches the code of G5 and G6.
