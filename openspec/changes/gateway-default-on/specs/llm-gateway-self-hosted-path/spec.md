# LLM gateway: the self-hosted path

## Purpose

Make the gateway path work on a standard compose or Helm install with no extra setting, and
make a run fail at once with a clear message where the install's network blocks the path.

## ADDED Requirements

### Requirement: Plain HTTP to the install's own API address is accepted
The SDK and the runner SHALL accept a gateway route over plain HTTP when its origin is the install's own API address, and SHALL refuse plain HTTP to any other host that is not loopback.

#### Scenario: LAN install
- **WHEN** `AGENTA_API_URL=http://10.0.0.5/api` and an agent runs with the gateway on
- **THEN** the SDK and the runner SHALL accept the route `http://10.0.0.5/api/gateways/llms/standard/openai/v1`

#### Scenario: Other host
- **WHEN** a route is plain HTTP to a host that is neither loopback nor the origin of `AGENTA_API_URL` or `AGENTA_API_INTERNAL_URL`
- **THEN** the run SHALL fail with `gateway_insecure_endpoint` and next step "Serve the deployment over HTTPS."

#### Scenario: Setting removed
- **WHEN** an install sets `AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED=true`
- **THEN** no container SHALL read it, and the templates, compose files and chart SHALL no longer contain it

### Requirement: A harness on the runner uses the internal API address
When the harness runs on the runner (`local` or `inprocess`), the runner SHALL move a gateway route on its public API address to `AGENTA_API_INTERNAL_URL`, where a public host `localhost` or `0.0.0.0` also matches `host.docker.internal`.

#### Scenario: Helm with localhost
- **WHEN** Helm sets `apiUrl: http://localhost/api`, the runner uses the local sandbox, and `agenta.apiInternalUrl` is unset
- **THEN** the runner SHALL receive `AGENTA_API_INTERNAL_URL=http://<fullname>-api:8000` and the harness SHALL call that address

#### Scenario: Compose
- **WHEN** compose sets `AGENTA_API_URL=http://localhost/api` and the SDK writes `http://host.docker.internal/api/...`
- **THEN** a `local` run SHALL call `http://api:8000/gateways/llms/...`

#### Scenario: Daytona keeps the public address
- **WHEN** a run uses the `daytona` sandbox
- **THEN** the route SHALL stay on the public address

### Requirement: A Daytona run checks that the sandbox reaches the gateway
A Daytona run that carries gateway credentials SHALL fail before the harness starts when the sandbox cannot reach the gateway route, with the text "The sandbox cannot reach the Agenta API at <origin>. Set AGENTA_API_URL to an address that the sandbox can reach."

#### Scenario: Loopback address
- **WHEN** the gateway route's host is `localhost`, `127.0.0.1`, `::1` or `host.docker.internal` and the sandbox is `daytona`
- **THEN** the run SHALL fail before a sandbox is created, with that text

#### Scenario: Unreachable public name
- **WHEN** one request from inside the Daytona sandbox to the route gets no HTTP answer within 10 seconds
- **THEN** the run SHALL fail with that text and SHALL NOT start the harness

#### Scenario: Reachable
- **WHEN** the request gets any HTTP status
- **THEN** the run SHALL continue

### Requirement: The gateway names a provider it cannot reach
When the LLM gateway cannot resolve or connect to the provider host, it SHALL answer with the detail "The Agenta API cannot reach <host>. Give the API container outbound access to the model provider."

#### Scenario: No DNS in the API container
- **WHEN** `api.openai.com` does not resolve in the API container
- **THEN** the harness SHALL receive the upstream error with that detail and host `api.openai.com`

#### Scenario: MCP unchanged
- **WHEN** the MCP relay cannot reach a server
- **THEN** it SHALL keep today's text

### Requirement: Helm allows private addresses for custom providers
The Helm chart SHALL render `AGENTA_GATEWAYS_INSECURE_EGRESS_ALLOWED=true` unless `gatewayEgress.insecureAllowed` is set, and the code default SHALL stay `false`.

#### Scenario: Ollama on a private address
- **WHEN** a Helm install with default values has a custom provider at `http://10.0.0.7:11434/v1`
- **THEN** an agent on it SHALL get answers through the gateway

### Requirement: Custom provider errors say what to do
An agent resolve in the `custom` namespace SHALL use the texts "The model <m> is not in the model list of the provider <slug>. Open the provider in Settings and add the model." for a model outside the saved list, and "Open the provider <slug> in Settings and save it once." for a provider with no gateway record.

#### Scenario: Model not in the list
- **WHEN** an agent names model `llama3.3` on custom provider `ollama` whose list has only `qwen3`
- **THEN** the run SHALL fail before the sandbox starts with code `model_not_available` and the first text

#### Scenario: No gateway record
- **WHEN** an agent names custom provider `vllm` and no gateway record exists for it
- **THEN** the run SHALL fail with code `endpoint_not_found` and the second text

#### Scenario: Built-in unchanged
- **WHEN** a built-in model is not offered
- **THEN** the text SHALL stay "Model <m> is not offered by builtin/<name>"
