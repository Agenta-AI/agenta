# The setup questionnaire

Four decisions shape the whole setup. Give the user one line of context and the default for
each, then ask (use your harness's question UI if it has one). Only the last applies to
remote setups. Do not restate the commands the docs already carry; read the page.

## 1. Where does it run?

- **Local machine** *(default)*: one Docker host, reached at `http://localhost`. Fastest
  path to a working agent. No hardening needed on a private machine. How-to:
  https://agenta.ai/docs/self-host/quick-start.md
- **Remote server**: a VPS or cloud machine others can reach. Adds the exposure decision (4)
  and hardening. How-to: https://agenta.ai/docs/self-host/deploy/deploy-remotely.md

What it changes: the URL variables, and whether you harden. A public host means you must
harden ([harden.md](harden.md)). Do that before the first start.

## 2. Model authentication: how the agent reaches an LLM

- **Provider API key** *(default)*: an Anthropic or OpenAI key, for example, that the user adds in
  the app under `Settings > AI providers`.
- **Claude or ChatGPT subscription, connected in the app**: the user pastes a Claude token or signs
  in to ChatGPT under `Settings > AI providers`. It needs no change to the deployment. Every member
  of the project can run agents on it. How-to:
  https://agenta.ai/docs/guides/connect-a-claude-subscription.md
- **A login mounted from this machine**: the runner reads the user's own Claude Code, Pi or Codex
  login. **Local sandbox and a single trusted user only.** Mount the real login directory, not a
  copy. How-to, including a user id that is not 1000:
  https://agenta.ai/docs/self-host/agents/use-your-own-subscription.md

What it changes: where the model credential comes from. Only the mounted login changes the
deployment.

## 3. Sandbox: where the agent's code runs

This is the safety decision.

- **Local** *(default for a first local setup)*: the agent runs inside the runner
  container. Fast, no extra credentials, but not isolated: runs share the container and its
  mounted credentials. Fine for a single trusted user. How-to:
  https://agenta.ai/docs/self-host/agents/run-agents-locally.md
- **Daytona**: the agent's commands run in a cloud sandbox, isolated from the host and from
  other sessions. Use it whenever more than one person can start runs. How-to:
  https://agenta.ai/docs/self-host/agents/daytona.md

Daytona needs all of these. The page has a step for each:

- a Daytona API key that can create sandboxes and manage Secrets;
- a snapshot that you build once with our script, and again after an upgrade that changes it. Leave
  `AGENTA_RUNNER_DAYTONA_SNAPSHOT` unset, so the runner finds the right one;
- the file store and the Agenta API on public addresses, because the sandbox reaches both over the
  internet. If the store is not public, agent files are lost or tool calls fail.

Rule: single trusted operator -> local is fine. Anyone else can reach it -> Daytona. Full
trade-off: https://agenta.ai/docs/self-host/concepts/sandbox-isolation-and-security.md

## 4. Exposure (remote only): how the outside reaches the stack

- **Plain `IP:port`**: Traefik publishes on port 80 (`TRAEFIK_PORT` to change). Set the
  URL variables to your host.
- **Domain with TLS**: terminate TLS with the bundled SSL setup or a proxy in front. How-to:
  https://agenta.ai/docs/self-host/deploy/using-ssl.md

What it changes: the URL variables, and whether requests come through a proxy. A proxy in
front causes `http://` redirects until you trust its headers ([troubleshoot.md](troubleshoot.md)).

## Outbound proxy: ask only if the server cannot reach the internet directly

This is a proxy for outgoing calls (`HTTP_PROXY`, `HTTPS_PROXY`), not the one in front of Agenta.
In versions after 0.133.9, calls to addresses that a user enters connect directly and do not use it.
Examples are webhooks, custom model endpoints and MCP servers. Model calls through the Agenta
gateway also connect directly. If the network blocks direct connections, tell the user before the
install or upgrade. The list of calls, and what to allow:
https://agenta.ai/docs/self-host/upgrade-and-migrate/upgrading.md, section
"Upgrading past 0.133.9: calls to user-entered addresses connect directly".

## Public and internal addresses: a setting to check, not a question

Browsers use the public addresses. The containers call each other at internal addresses, so the
public name does not have to resolve inside them. The Compose files set the internal addresses.
Leave `AGENTA_SERVICES_INTERNAL_URL`, `AGENTA_API_INTERNAL_URL` and `AGENTA_RUNNER_INTERNAL_URL`
unset, unless a container runs outside this install.

- Which caller uses which address, and private networks such as a VPN:
  https://agenta.ai/docs/self-host/reference/networking.md, sections "Who uses which address" and
  "Private networks and access gateways".
- The allowed values of `AGENTA_SERVICES_INTERNAL_URL`, and how to keep the calls on the public
  address: https://agenta.ai/docs/self-host/reference/configuration.md, section "Agenta services".

Versions up to 0.133.9 do not have `AGENTA_SERVICES_INTERNAL_URL`. The app shows its version next to
`Settings`. The Compose files and the images must both be newer than 0.133.9. A new Compose file with
older images sets the variable, but nothing reads it.
