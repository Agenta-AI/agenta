# Agent runner (TypeScript)

The Node side of the agent workflow service. It runs the actual agent loop and serves one
contract: a JSON request in, a structured result out. The Python service
(`services/oss/src/agent/`) decides _what_ to run (config, tools, secrets, trace) and calls
in here; this package _runs_ it. It lives in Node because the harnesses (Pi, Claude Code,
and the `sandbox-agent` package) are Node libraries with no Python SDK.

## How it is invoked

Two entrypoints, same `/run` contract (see `src/protocol.ts`):

- **`src/cli.ts`** — one JSON request on stdin, one result on stdout. The Python
  SDK adapters use this subprocess transport when `AGENTA_RUNNER_INTERNAL_URL` is unset. stdout is
  the result channel only; logs go to stderr.
- **`src/server.ts`** — the same thing as a long-lived HTTP server on `:8765`
  (`GET /health`, `POST /run`). This is the dockerized agent runner sidecar the Python SDK
  adapters call over HTTP when `AGENTA_RUNNER_INTERNAL_URL` points at it. The dev image
  (`docker/Dockerfile.dev`) runs `tsx watch src/server.ts`.

Both drive the request through the one engine (`engines/sandbox_agent.ts`); the request's
`harness` field selects which harness runs inside it.

## Layout (`src/`)

```
src/
  cli.ts              entrypoint: stdin/stdout (subprocess transport)
  server.ts           entrypoint: HTTP sidecar on :8765
  protocol.ts         the /run wire contract (request, result, events, capabilities)
  engines/
    sandbox_agent.ts  the one engine: drive a harness over ACP through sandbox-agent
  tracing/
    otel.ts           turn a run into OpenTelemetry spans nested under /invoke
  tools/
    callback.ts       the one /tools/call HTTP client
    code.ts           execute resolved code tools in a scoped subprocess
    dispatch.ts       dispatch resolved tools by executor kind
    mcp-bridge.ts     the INTERNAL gateway-tool MCP channel (loopback HTTP) — live
  extensions/
    agenta.ts         the Pi extension (tracing + tools), bundled into dist/ for Pi to load
```

## Engine

There is one engine, `sandbox_agent.ts`: it drives any harness (`pi`, `claude`) over the Agent
Client Protocol through sandbox-agent, either local or in a Daytona sandbox.

Harness choice (`pi`, `claude`, or experimental `agenta`) and sandbox (`local` or
`daytona`, where supported) are per-run config from the Python service, carried on the
request's `harness` / `sandbox` fields.

## The server answer at the approval gate

When the run's permissions say `ask` for `start_session`, `send_session_message` or
`cancel_session`, the runner first asks the API (`tools.agenta.resolve_gate`, in
`tools/gate-answer.ts`). The API knows facts the runner does not: which agent a session id
names, and whether the runner's execution is still the current one in the session. `allow`
runs the call with no card, `deny` refuses it with no card, and `ask` shows the card. A
fault, an unknown op or no answer within 5 seconds reads as `ask`, so the card shows as
before. The runner logs each answer as
`[HITL] resolve_gate toolName=... permission=... basis=... ms=...`. Other tools never ask the
API. On Claude and Codex the harness gate asks the API, and an `allow` leaves an execution
grant that the runner's tool seam spends, so the API is asked once per call. A `deny` at the
harness gate replies `reject` to the harness, as a configured `deny` does today, so the model
reads the harness's own refusal; the `agent_not_allowed` text reaches the model only when the
runner's tool seam gets the `deny`.

An `allow` takes the step that a card takes before the call runs: the runner resolves the
call's `@ag.file` markers and mints their records, so the commit check holds.

## Output and ingest limits

The runner limits provider output per step and per turn. A step is one model reply (all
updates until the next tool call) or one tool call. Each step admits at most 16 MiB of
serialized provider updates and 50,000 updates. The whole turn admits at most 64 MiB and
500,000 updates. A breach stops the turn with `output_limit_exceeded` and logs which limit
tripped (`[output-budget] stopped turn: ...`). Admission happens before tool correlation,
pause buffers, tracing, record coalescing and live delivery retain the update. The update
that crosses a limit and later provider updates are rejected. Cleanup can still write the
terminal error and close accepted message prefixes.

- `AGENTA_RUNNER_OUTPUT_MAX_BYTES`: per step, default `16777216`, range `1024` to `268435456`.
- `AGENTA_RUNNER_OUTPUT_MAX_EVENTS`: per step, default `50000`, range `1` to `1000000`.
- `AGENTA_RUNNER_OUTPUT_MAX_TURN_BYTES`: per turn, default `67108864`, range `1024` to `1073741824`.
- `AGENTA_RUNNER_OUTPUT_MAX_TURN_EVENTS`: per turn, default `500000`, range `1` to `10000000`.
- `AGENTA_RECORDS_INGEST_TIMEOUT_MS`: default `30000`, range `1000` to `120000` per attempt.
- `AGENTA_RECORDS_INGEST_RETRY_BUDGET_MS`: default `180000`, range `0` to `600000`. How long
  one session record retries a 5xx, 429, 408, network error or timeout before it is lost.
  The wait between attempts doubles from 100 ms up to 5 s. Any other 4xx is not retried.
  The saved approval row of a paused turn (`/sessions/interactions`) retries any failure for
  the same time, at least 30 s, so an API restart does not lose it.

A running tool resends its whole output so far on every progress update, and the runner keeps
only the final result. So a tool progress update is charged only for the bytes it adds over
the largest earlier update for the same tool call. The update that completes or fails the call,
an update with tool arguments, model text and other updates are charged in full, including
metadata. The budget bounds admitted output and its downstream backlog, not total
heap use or concurrency. A single transport frame has already been decoded before admission.
Container memory limits and restart monitoring remain separate operational safeguards.

Ingest retries reuse a record ID and timestamp, including after an ambiguous timeout.
A record that does not land within the budget, or fails with any other 4xx, is lost. The
session is then marked incomplete, the api is told at the end of the turn, and every later
record of the session on that runner gets one attempt only. A report that fails is sent again at the start of
the session's next turn on the same runner. A turn that must rebuild the conversation from an
incomplete log is refused with `session_records_incomplete`. Each lost record logs
`[sessions/persist] RECORD_DROPPED` at ERROR level; alert on that tag.
If a runner execution is lost, cold replay retains persisted tool results and marks calls
without results as having unknown outcomes. It must not tell the model to repeat those
calls. This recovers persisted history only, not bytes lost when the process died.

## Result

```json
{
  "ok": true,
  "output": "Rome",
  "messages": [{ "role": "assistant", "content": "Rome" }],
  "events": [{ "type": "message", "text": "Rome" }, { "type": "done" }],
  "usage": { "input": 1297, "output": 5, "total": 1302, "cost": 0.0066 },
  "stopReason": "end_turn",
  "capabilities": { "mcpTools": false, "images": true, "...": "..." },
  "sessionId": "...",
  "model": "openai-codex/gpt-5.5",
  "traceId": "..."
}
```

`runSandboxAgent` probes the harness's capabilities and branches on them (for example, tools go
over MCP only when the harness advertises `mcpTools`); usage and the structured event log
come back on every run.

## Tracing

When the request carries a `trace` block, the run is exported to Agenta as OpenTelemetry
spans nested under the caller's `/invoke` span. The Pi path self-instruments via the
bundled extension (`extensions/agenta.ts`); other harnesses are traced from the sandbox-agent ACP
event stream (`tracing/otel.ts`). The Python `tracing` module fills `trace` in from the
live workflow span.

## Tools

Tools are resolved in the Python backend and arrive on the request as `customTools` plus a
`toolCallback`. The Pi extension registers them natively, and each call POSTs back to Agenta's
`/tools/call` (`tools/callback.ts`) so the provider key and connection auth stay server-side.
Non-Pi harnesses (e.g. Claude) that only accept tools over MCP get these same resolved tools
through an INTERNAL loopback HTTP MCP channel the runner serves (`tools/mcp-bridge.ts` +
`tools/tool-mcp-http.ts`) — this channel is live and is how Claude runs take custom tools.

This internal channel is different from external user MCP servers in `mcpServers`. The public
contract accepts HTTP only. Claude and Codex receive those entries over ACP; Pi's bundled
extension discovers registered Agenta gateway MCP routes and registers their tools natively.

## The extension bundle

`scripts/build-extension.mjs` esbuild-bundles the Pi extension into
`dist/extensions/agenta.js` and the in-sandbox tool MCP shim into
`dist/tools/tool-mcp-stdio.js`. The dev image bakes both bundles; rebuild after editing the
extension, tracer, or shim:

```bash
pnpm run build:extension
```

## Auth

Credentials arrive grouped by the consumer that owns them, not as one flat map. The model's
key and route ride `request.modelConnection`; each MCP server's key rides its own
`mcpServers[].connection.credentials`. That grouping is what lets the runner know which host a
given key is allowed to reach, which the section below depends on. A request that still sends
the retired flat fields (`secrets`, `provider`, `deployment`, `credentialMode`, `endpoint`) is
rejected outright rather than run without the credential it meant to supply.

A run can also carry no key and fall back to the harness's own login: Pi reads
`~/.pi/agent/auth.json` (`pnpm exec pi` then `/login`), Claude Code reads `~/.claude`, Codex
reads `CODEX_HOME`. Set `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` to override locally.

### Hiding keys from the sandbox

A key would otherwise reach the sandbox as an ordinary environment variable or HTTP header, where
the agent running there can read it. That matters because an agent writes and runs its own code: a
prompt injection that convinces it to print its environment prints the key.

So on Daytona the runner hides them, by default. It stores each key as a Daytona Secret restricted
to the one hostname that key authenticates against, and puts a placeholder in the sandbox. Daytona
substitutes the real value into outbound requests to that host, so the model call and the MCP call
still work while the agent only ever holds a placeholder. A request to any other host carries the
placeholder, which is what makes exfiltration fail.

Set `AGENTA_RUNNER_DAYTONA_OPAQUE_SECRETS=off` to turn it off and go back to plain environment
variables. Anything the runner does not recognize as an off value leaves hiding on, so a typo
cannot silently remove the protection.

Three things to know:

- The runner's Daytona API key needs permission to manage Secrets. A key that can create
  sandboxes does not automatically have it. Because hiding is on by default, a key without that
  permission fails every run carrying a model or MCP key, at sandbox creation. The runner never
  quietly falls back to plaintext. The error names the variable and the permission
  (`DAYTONA_SECRETS_PERMISSION_MESSAGE` in `daytona-secrets.ts`).
- `process_local` names the guarantee, and setting it is the same as leaving the variable unset:
  the runner tracks the Secret records it created in its own memory and deletes them when the
  sandbox goes away. Restart the runner while sandboxes are live and those records are orphaned
  until someone removes them. A future mode will add durable tracking, which is why the setting
  takes a mode name rather than a plain `on`.
- Keys a provider SDK signs with locally instead of sending, which today means the AWS keys behind
  Bedrock, cannot be hidden this way. There is no outbound request to substitute them into, so the
  sandbox holds the real value. They are marked `usage: "local_use"` and the set of names allowed
  to claim that is a short explicit allowlist in `daytona-secret-plan.ts`.

The local sandbox is unaffected: the harness runs inside the runner container, so its keys never
leave the deployment. See
[the configuration reference](../../docs/docs/self-host/reference/01-configuration.mdx) for the
operator-facing version.

## config/

`config/AGENTS.md` and `config/agent.json` are a fallback "hello-world" agent, used only
when a request arrives with no config. In practice the playground always sends the agent
revision's config, so these are rarely hit.

## Local use

```bash
pnpm install
echo '{"harness":"pi","sandbox":"local","messages":[{"role":"user","content":"Hi"}]}' | pnpm run run:cli
```

## Local session mount isolation

Local sessions use a private mount namespace to hide other sessions' durable drives.
This limits accidental filesystem damage; processes, networking, and runner IPC paths
remain shared. Use a separate sandbox such as Daytona for untrusted execution.

`AGENTA_RUNNER_MOUNT_ISOLATION=auto` (the default) preserves compatibility: if the host
cannot create the namespace, the runner logs the exposure and continues without mount
isolation. Set `AGENTA_RUNNER_MOUNT_ISOLATION=required` on deployments that must refuse
local sessions without isolation. This also refuses local sessions without a durable
mount. Daytona sessions do not use this local policy.

The published image drops root through its entrypoint, including when CMD is overridden.
It carries SYS_ADMIN only if the container permits the grant. Operator-UID containers
keep their UID and attempt a user namespace. Every local daemon requires the privilege
removal script and `setpriv`; missing either prevents local execution. A disconnected
isolated mount during workspace preparation destroys the daemon and retries acquisition
once. A second failure is returned to the caller.

Run the container checks from this directory with
`sh tests/integration/mount-namespace-container.sh <runner-image>`.
They exercise actual UID changes, capability removal, and sibling-drive visibility
in disposable containers. They require Docker and permission to add SYS_ADMIN.
