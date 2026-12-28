/**
 * Unit tests must not depend on the developer's shell. A loaded dev env file exports
 * AGENTA_INSECURE_EGRESS_ALLOWED (disabling the SSRF guard) and DAYTONA_* credentials
 * (making the daytona provider construct instead of throwing), which silently flips the
 * expected outcome of tests that assert the secure/no-credential default.
 *
 * A test that wants either is free to set it back with vi.stubEnv.
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, vi } from "vitest";

import { resetRunnerConfigCache } from "../../src/config/runner-config.ts";
import {
  canCreateMountNamespace,
  resetMountNamespaceProbe,
} from "../../src/engines/sandbox_agent/session-mount-namespace.ts";
import { resetCapabilityProbeCache } from "../../src/environment/harness-session-lifecycle.ts";

// The permission-enforcing Pi extension bundle is built by `pnpm run build:extension` into
// `dist/`, which CI does NOT run before the unit suite (only dev builds it). Since the runner now
// FAILS CLOSED when that extension cannot install, a local Pi run whose policy could gate a
// built-in tool would throw in CI purely because the bundle file is absent. Point the bundle at a
// tiny stub file so the install succeeds by default and tests exercise the real gating logic, not
// a missing-artifact accident. A test that wants the install to FAIL overrides this env var (and
// restores it). Its contents are irrelevant — nothing loads it in a unit test.
const STUB_EXTENSION_BUNDLE = join(tmpdir(), "agenta-runner-test-extension.js");
writeFileSync(
  STUB_EXTENSION_BUNDLE,
  "// test stub extension bundle\n",
  "utf-8",
);
process.env.SANDBOX_AGENT_EXTENSION_BUNDLE = STUB_EXTENSION_BUNDLE;

const SCRUBBED = [
  "AGENTA_INSECURE_EGRESS_ALLOWED",
  "AGENTA_WEBHOOKS_ALLOW_INSECURE",
  "AGENTA_WEBHOOK_ALLOW_INSECURE",
  // Scrub BOTH the operator-facing runner names and the ambient SDK names the runner bridges
  // into, so a loaded dev env cannot silently flip a test that asserts the no-credential default.
  "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS",
  "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER",
  "AGENTA_RUNNER_DAYTONA_API_KEY",
  "AGENTA_RUNNER_DAYTONA_API_URL",
  "AGENTA_RUNNER_DAYTONA_TARGET",
  "AGENTA_RUNNER_DAYTONA_SNAPSHOT",
  "AGENTA_RUNNER_DAYTONA_IMAGE",
  "AGENTA_RUNNER_DAYTONA_AUTOSTOP_MINUTES",
  "AGENTA_RUNNER_DAYTONA_AUTODELETE_MINUTES",
  "AGENTA_RUNNER_DAYTONA_OPAQUE_SECRETS",
  "DAYTONA_API_KEY",
  "DAYTONA_API_URL",
  "DAYTONA_TARGET",
  "DAYTONA_SNAPSHOT",
  // The per-run export credential the trace exporter falls back to. Present in a dev shell, it
  // flips the credential-less export paths (skip vs send) that otel export tests assert on.
  "AGENTA_CREDENTIALS",
  // The wallet switch: on, a Daytona run with a credential would ask the network for admission.
  "AGENTA_WALLETS_ENABLED",
  "AGENTA_RUNNER_MOUNT_ISOLATION",
];

for (const name of SCRUBBED) delete process.env[name];

// Server-side history reconstruction is always on, so any single-user-message turn with a
// session id would reach for a live records endpoint mid-test. Engine suites are not
// reconstruction tests: answer the records query with an empty log, which leaves the inbound
// history untouched. The suites that test the query itself call `vi.unmock` on this module.
vi.mock("../../src/sessions/records-query.ts", () => ({
  fetchSessionRecords: async () => ({ records: [], recordsIncomplete: false }),
}));

// A Daytona run with a run credential meters its sandbox and asks the wallet before the turn,
// both over the network. Engine suites are not metering tests: admit every turn and meter
// nothing. The meter's own suite calls `vi.unmock` on this module.
vi.mock("../../src/metering/sandbox-usage.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/metering/sandbox-usage.ts")>()),
  admitSandboxTurn: async () => ({ admitted: true }),
  startSandboxMeter: () => ({ stop: async () => {} }),
}));

// A cold pause waits for the harness to answer the cancelled prompt with its usage. Test fakes
// never answer, so the default wait would only add seconds to every cold-paused turn. A test that
// answers the prompt sets a longer wait with vi.stubEnv.
const COLD_PAUSE_USAGE_SETTLE_MS = "20";
process.env.AGENTA_RUNNER_COLD_PAUSE_USAGE_SETTLE_MS =
  COLD_PAUSE_USAGE_SETTLE_MS;

// Re-scrub per test: a prior test may have set one and not restored it. Also drop the memoized
// runner config so the next `loadRunnerConfig()` re-parses the scrubbed environment.
beforeEach(() => {
  for (const name of SCRUBBED) delete process.env[name];
  // Restore the stub bundle so a prior test's override (to force a failed install) cannot leak.
  process.env.SANDBOX_AGENT_EXTENSION_BUNDLE = STUB_EXTENSION_BUNDLE;
  process.env.AGENTA_RUNNER_COLD_PAUSE_USAGE_SETTLE_MS =
    COLD_PAUSE_USAGE_SETTLE_MS;
  resetRunnerConfigCache();
  // The probe result is kept per process; each test starts with none, as a new runner would.
  resetCapabilityProbeCache();
  // The answer must not depend on the host that runs the tests. A test of isolation sets its own.
  resetMountNamespaceProbe();
  canCreateMountNamespace(() => false);
});
