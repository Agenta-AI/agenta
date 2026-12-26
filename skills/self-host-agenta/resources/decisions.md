# The setup questionnaire (OSS)

Four decisions shape the whole setup. Give the user one line of context and the default for
each, then ask (use your harness's question UI if it has one). Only the last applies to
remote setups. Do not restate the commands the docs already carry — link the page.

## 1. Where does it run?

- **Local machine** *(default)* — one Docker host, reached at `http://localhost`. Fastest
  path to a working agent. No hardening needed on a private machine.
- **Remote server** — a VPS or cloud box others can reach. Adds the exposure decision (4)
  and hardening. How-to: https://docs.agenta.ai/self-host/guides/deploy-remotely .

What it changes: the URL env vars and whether you harden. A public host means you must
harden (resources/harden.md).

## 2. Model authentication — how the agent reaches an LLM

- **Managed provider API key** *(default)* — an Anthropic / OpenAI key set in Agenta.
  Works local or remote. The normal choice.
- **Your own Claude / Codex subscription** — reuse a personal Claude Code or ChatGPT login
  instead of a metered key. **Local only:** it mounts your login into the runner container,
  so it does not apply to a shared remote host. How-to:
  https://docs.agenta.ai/self-host/use-your-own-subscription .

What it changes: where the model credential comes from. The subscription path has a
uid-1000 mount gotcha (troubleshoot.md entry 3).

## 3. Sandbox — where the agent's code actually runs

This is the safety decision, and it is central: the whole point is running an agent.

- **Local** *(default for a first local setup)* — the agent runs inside the runner
  container. Fast, no extra credentials, but not isolated: runs share the container and its
  mounted credentials. Fine for a single trusted user. How-to:
  https://docs.agenta.ai/self-host/agent-execution/run-agents-locally .
- **Daytona** — each run executes in its own cloud sandbox, isolated from the host and from
  other runs. Needs a Daytona API key and a one-time snapshot build
  (`agenta-agent-sandbox-v1`). Use it whenever more than one person can start runs. How-to:
  https://docs.agenta.ai/self-host/agent-execution/daytona .

What it changes: `AGENTA_RUNNER_DAYTONA_*` variables and the snapshot. Daytona also needs
the durable store published on a public endpoint, since the cloud sandbox reaches it over the
internet; a store bound to loopback leaves agent files lost silently (troubleshoot.md entry
9). Full trade-off:
https://docs.agenta.ai/self-host/agent-execution/sandbox-isolation-and-security .

Rule: single trusted operator -> local is fine. Anyone else can reach it -> Daytona.

## 4. Exposure (remote only) — how the outside reaches the stack

- **Plain `IP:port`** — Traefik publishes on port 80 (`TRAEFIK_PORT` to change). Set the
  URL env vars to your host. A public IP means you must harden (resources/harden.md).
- **Domain with TLS** — terminate TLS with the SSL stage or a proxy in front. How-to:
  https://docs.agenta.ai/self-host/guides/using-ssl .

What it changes: the URL env vars, and whether requests come through a proxy. A proxy in
front is the case that produces `http://` redirects unless you set the forwarded-header vars
(troubleshoot.md entry 2).

### Public and internal addresses

The rule: browsers and clients outside the install use the public addresses. The API and the two
workers call the `services` container at an internal address, so the public name does not have to
resolve inside them.

`AGENTA_SERVICES_URL` is the public address of the `services` container, which serves the runs.
`AGENTA_SERVICES_INTERNAL_URL` (Helm: `agenta.servicesInternalUrl`) is the address at which the API
and the two workers call it. This is a setting to check, not a question for the user.

- **Leave it unset** *(default)*: the Compose files fill in `http://services:8080`. The Helm chart
  fills in its services Service, `http://<fullname>-services:<port>`. The Railway scripts set the
  private address of the services service.
- **Set it by hand** when the services container runs outside this install. If you keep your own copy
  of a Compose file, add the variable to `api`, `worker-streams` and `worker-queues`.
- **Keep the calls on the public address**: set it to the same value as `AGENTA_SERVICES_URL`. An empty
  value does not do this in Compose or Helm, because they fill in the default.

The value is an `http` or `https` URL without a user name, password, query or fragment. The API and
the workers do not start with any other value. Older versions do not have this setting. Search the
Compose files or the chart of your checkout for its name, and upgrade first if it is absent.

What it changes: whether chats, schedules and evaluations work when the containers cannot open the
public address (troubleshoot.md entry 15).
