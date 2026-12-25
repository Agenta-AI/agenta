# Agent runner (TypeScript) conventions

Scope: everything under `services/runner/`. This is the Node "agent runner" sidecar. It runs
the agent loop and serves one contract: a JSON `/run` request in, a structured result out.
The Python agent service (`services/oss/src/agent/`) decides *what* to run; this package
*runs* it. It lives in Node because the harnesses (Pi, Claude Code, and the `sandbox-agent` package)
are Node libraries with no Python SDK. The repo-wide rules live in `/AGENTS.md`; the
architecture overview is this folder's `README.md`.

## This is a standalone pnpm package

Not part of the `web/` pnpm workspace. It has its OWN `pnpm-lock.yaml`, builds its own Docker
image, and pins Node 24 / pnpm 10.30 / ESM (`"type": "module"`). It runs through `tsx` (no
app compile step); the only build is `pnpm run build:extension` (esbuild-bundles the Pi
extension into `dist/`). Keep it standalone so the sidecar image stays decoupled from the web
dependency graph. `pnpm run build:extension` bundles both the Pi extension and the in-sandbox
tool MCP shim into `dist/`.

## Commands

```bash
pnpm install              # from services/runner, with Node 24 on PATH
pnpm run serve            # HTTP sidecar on :8765 (GET /health, POST /run)
pnpm run run:cli          # one JSON request on stdin -> one result on stdout
pnpm test                 # vitest: all unit tests
pnpm run test:watch       # vitest watch
pnpm run test:coverage    # vitest + v8 coverage
pnpm run typecheck        # tsgo --noEmit (src + tests + vitest.config)
```

## Where code and tests go

- Runtime code: `src/` — `engines/` (one engine: `sandbox_agent`), `tools/`, `tracing/`,
  `extensions/`. Entrypoints: `cli.ts`, `server.ts`. The `/run` wire contract is `protocol.ts`.
- The `sandbox_agent` engine is split into small files under `engines/sandbox_agent/`, and
  `engines/sandbox_agent.ts` is a thin facade that only re-exports the public surface (import the
  engine from there, not from the internal files). Where each concern lives:
  - Composition and lifecycle: `engine.ts` (`runSandboxAgent` = acquire, run one turn, tear down;
    plus `shouldPark`). Shared interfaces and types: `runtime-contracts.ts`. Small pure policy
    helpers (credential extraction, permission map, strict-model flag, transport-disconnect
    checks): `runtime-policy.ts`.
  - Acquire a session-scoped environment: `environment.ts` (`acquireEnvironment`, the destroy and
    keepalive helpers) and `environment-setup.ts` (`prepareEnvironmentSetup`, the setup prefix it
    runs first). Providers and placement: `provider.ts`, `daytona.ts`, `daytona-provider.ts`,
    `mount.ts`, `agent-mount*.ts`, `workspace.ts`, `model.ts`, `capabilities.ts`. Run plan:
    `run-plan.ts`.
  - Run one turn: `run-turn.ts` (`runTurn`), with `transcript.ts`, `usage.ts`, `run-limits.ts`,
    `pause.ts`, `acp-interactions.ts`, `pi-error.ts`.
  - Session keepalive: `session-pool.ts` (the mutable pool) and `session-identity.ts` (fingerprints,
    credential epochs, pool keys), plus `session-continuity*.ts`, `session-events.ts`,
    `sandbox-reconnect.ts`.
  - Tool delivery: `mcp.ts`, `tool-mcp-assets.ts`, `relay-guard.ts`, `client-tools.ts`,
    `pi-gate-envelope.ts`, `pi-assets.ts`.
  - `daemon.ts` resolves the harness binary using a package root derived from its own file location
    (three directory levels up). Do NOT move it into a subfolder without adjusting that derivation,
    or binary resolution breaks at runtime (the unit tests will not catch it).
- Tests: `tests/unit/**/*.test.ts` (vitest, `node:assert` is fine inside `it`). Shared test
  helpers and fixtures live in `tests/utils/`. This mirrors `web/packages/*` and the repo
  testing.structure spec. Do not add tests back under a flat `test/` directory.
- Build/test artifacts (`test-results/`, `coverage/`, `dist/`) are git-ignored from the ROOT
  `.gitignore` — a nested `services/runner/.gitignore` does NOT take effect (the repo-wide
  `.*` rule ignores all nested `.gitignore` files).

## The wire contract is mirrored — change both sides

`src/protocol.ts` is the source of the `/run` types. The Python side hand-mirrors them in
`sdks/python/agenta/sdk/agents/utils/wire.py`, and the contract is pinned by shared golden
fixtures in `sdks/python/oss/tests/pytest/unit/agents/golden/`. Both sides assert those
fixtures: Python in `test_wire_contract.py`, TypeScript in `tests/unit/wire-contract.test.ts`.
If you add, rename, or remove a wire field, update the golden, then `protocol.ts` AND
`wire.py` AND both contract tests, deliberately. The TS test has a compile-time key guard, so
a drifted `protocol.ts` fails `tsgo`.

## Testing seams

`server.ts` and `cli.ts` export `createAgentServer(run)` / `runCli(raw, {run})` so the HTTP
and CLI behavior can be tested with a fake engine (no live Pi/Claude/sandbox-agent). Prefer testing
through those seams over importing the real engines. Engine-internal logic that is pure
(`tracing/otel.ts` state machine, `tools/*`, `engines/skills.ts`) is unit-tested directly.

## Bumping Pi

When you bump `@earendil-works/pi-coding-agent` or `pi-ai`, re-check
`src/tools/pi-provider-cost-patch.json` against the new Pi: the file name of the CLI's bundled
chunk (`cli.bundlePath`) and both anchors. Then update `piVersion`, and rebuild the runner image
and the Daytona snapshot. `tests/unit/pi-provider-cost-patch-pi-version.test.ts` fails until you do.
Also move `patches/@earendil-works__pi-coding-agent@<version>.patch` to the new version (it adds
the `authContext` option to `ModelRuntime.create`, which in-process sessions need), or drop it
once upstream Pi has that option.

## Changing the Daytona snapshot recipe

Any change to a pinned harness version (Pi, Pi ACP, Codex ACP, Claude ACP) or to any snapshot build
input (`images/sandbox/daytona/build_snapshot.py`, the shared tool recipe it embeds) needs, in the
same commit, a bump of `config/sandbox-recipe.json` `version` and a regenerated
`images/sandbox/daytona/sandbox-recipe-fingerprint.json`. Then run the fingerprint test. The
steps are in `images/sandbox/daytona/README.md` ("Recipe version"). A new version means a new
snapshot name (`agenta-agent-sandbox-v<N>`), and it must be built in every Daytona account before
the runner that asks for it deploys.

## Before committing

There is no eslint here yet (deferred); `tsgo` (strict) + the repo-wide prettier hook are the
floor. Run `pnpm test` and `pnpm run typecheck` before pushing.
