/**
 * Per-session mount isolation: the runner's DECISION, and the ENOTCONN consequence of it.
 *
 * ============================================================================================
 * WHAT THESE PIN
 * ============================================================================================
 *
 * On the local provider every session's drive is mounted under one shared root in the runner's
 * mount namespace. The runner starts the daemon inside a private mount namespace that holds a bind
 * of its OWN drive only, with the shared root covered by an empty tmpfs.
 *
 * Two classes of failure are worth tests rather than review:
 *
 *  1. A WRONG plan is worse than no plan. Covering the shared root and then binding the wrong path
 *     back hands the session an empty or foreign cwd, which a user reads as lost work. So every
 *     precondition below must refuse the whole plan, not isolate on a guess.
 *  2. Isolation SPLITS the runner's view of the mounts from the daemon's. The pre-existing
 *     ENOTCONN repair remounts in place, in the runner's namespace; with `--propagation private`
 *     that never reaches the daemon, the one-shot remount budget is spent, and the session is
 *     bricked with no retry. So the repair must not be attempted at all when isolation is on.
 *
 * Run: pnpm exec vitest run tests/unit/session-mount-namespace.test.ts
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { accessSync, constants, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  canCreateMountNamespace,
  planSessionMountNamespace,
  resetMountNamespaceProbe,
  rootRunnerProblem,
  sharedMountRootOf,
  SESSION_DAEMON_BINARY_ENV_VAR,
  SESSION_MOUNT_ISOLATION_ENV_VAR,
  SESSION_MOUNT_KEEP_PATHS_ENV_VAR,
  SESSION_MOUNT_NAMESPACE_SCRIPT,
  SESSION_MOUNT_ROOT_ENV_VAR,
} from "../../src/engines/sandbox_agent/session-mount-namespace.ts";
import {
  DAYTONA_DURABLE_MOUNT_ROOT,
  LOCAL_DURABLE_MOUNT_ROOT,
} from "../../src/engines/sandbox_agent/run-plan.ts";
import { createAcquireContext } from "../../src/environment/acquire-context-impl.ts";
import { remountLocalCwdAfterRuntimeEnotconn } from "../../src/environment/mount-lifecycle.ts";
import type { MountDeps } from "../../src/environment/mount-lifecycle.ts";
import { makeKeepaliveEngine } from "../../src/server.ts";
import type { MountCredentials } from "../../src/engines/sandbox_agent/mount.ts";
import type { SessionEnvironment } from "../../src/engines/sandbox_agent/runtime-contracts.ts";

const DAEMON = "/opt/sandbox-agent/bin/sandbox-agent";
const CWD = `${LOCAL_DURABLE_MOUNT_ROOT}/mounts/proj-1/mount-abc`;
const DRIVE = `${CWD}-drive-reports`;
/** A stand-in for the real script, so the decision tests never depend on the file on disk. */
const SCRIPT = "/pkg/scripts/session-mount-namespace.sh";

const plan = (
  overrides: Partial<Parameters<typeof planSessionMountNamespace>[0]> = {},
) =>
  planSessionMountNamespace({
    daemonBinary: DAEMON,
    driveOnRunner: true,
    isolationPolicy: "auto",
    cwd: CWD,
    drivePaths: [],
    scriptPath: SCRIPT,
    scriptExists: () => true,
    // Injected, because the real probe measures the HOST the tests run on: CI and a developer's
    // laptop would answer differently and half this file would flip with it.
    canIsolate: () => true,
    ...overrides,
  });

describe("planSessionMountNamespace: the isolated run", () => {
  it("spawns the script instead of the daemon, and names the daemon in the environment", () => {
    // The sandbox-agent library builds the daemon's argv itself and offers no hook to prepend a
    // command, so the ONLY lever the runner has is which executable gets spawned. If this ever
    // returned the daemon path, isolation would be silently off with every log line unchanged.
    const result = plan();
    assert.ok(result);
    assert.equal(result.binaryPath, SCRIPT);
    assert.equal(result.env[SESSION_DAEMON_BINARY_ENV_VAR], DAEMON);
    assert.equal(result.env[SESSION_MOUNT_ISOLATION_ENV_VAR], "1");
    assert.equal(result.isolates, true);
  });

  it("covers the shared root and keeps only this session's cwd", () => {
    const result = plan();
    assert.ok(result);
    assert.equal(
      result.env[SESSION_MOUNT_ROOT_ENV_VAR],
      `${LOCAL_DURABLE_MOUNT_ROOT}/mounts`,
    );
    assert.equal(result.env[SESSION_MOUNT_KEEP_PATHS_ENV_VAR], CWD);
  });

  it("keeps every drive of the run too, space-separated", () => {
    // The script splits this list on whitespace, so the separator is a wire format between the
    // two files rather than a formatting choice.
    const result = plan({ drivePaths: [DRIVE, `${CWD}-agent`] });
    assert.ok(result);
    assert.equal(
      result.env[SESSION_MOUNT_KEEP_PATHS_ENV_VAR],
      `${CWD} ${DRIVE} ${CWD}-agent`,
    );
  });

  it("isolates a run on a scratch folder, whose drives are mounted beside it in /tmp", () => {
    // Its own folder is outside the root and needs no bind, but it must not see the root either.
    const scratch = "/tmp/agenta-sandbox-agent-x1";
    const result = plan({
      cwd: scratch,
      drivePaths: [`${scratch}-drive-reports`],
    });
    assert.ok(result);
    assert.equal(result.isolates, true);
    assert.equal(
      result.env[SESSION_MOUNT_ROOT_ENV_VAR],
      `${LOCAL_DURABLE_MOUNT_ROOT}/mounts`,
    );
    assert.equal(
      result.env[SESSION_MOUNT_KEEP_PATHS_ENV_VAR],
      `${scratch}-drive-reports`,
    );
  });

  it("writes exactly the four variables the script reads", () => {
    const result = plan({ drivePaths: [DRIVE] });
    assert.ok(result);
    assert.deepEqual(Object.keys(result.env).sort(), [
      SESSION_DAEMON_BINARY_ENV_VAR,
      SESSION_MOUNT_ISOLATION_ENV_VAR,
      SESSION_MOUNT_KEEP_PATHS_ENV_VAR,
      SESSION_MOUNT_ROOT_ENV_VAR,
    ]);
  });
});

describe("sharedMountRootOf: the root is derived from the path actually mounted", () => {
  it("strips <project_id>/<mount_id> from the local cwd shape", () => {
    assert.equal(
      sharedMountRootOf(`${LOCAL_DURABLE_MOUNT_ROOT}/mounts/proj-1/mount-abc`),
      `${LOCAL_DURABLE_MOUNT_ROOT}/mounts`,
    );
  });

  it("strips the same two segments from the Daytona cwd shape", () => {
    // Deriving rather than importing a constant is the point: the two providers put their roots in
    // different places, and a per-deployment storage namespace can sit before `mounts`.
    assert.equal(
      sharedMountRootOf(
        `${DAYTONA_DURABLE_MOUNT_ROOT}/mounts/proj-1/mount-abc`,
      ),
      `${DAYTONA_DURABLE_MOUNT_ROOT}/mounts`,
    );
  });

  it("keeps the storage namespace that the API puts before `mounts`", () => {
    assert.equal(
      sharedMountRootOf("/var/lib/agenta/eu-prod/mounts/proj-1/mount-abc"),
      "/var/lib/agenta/eu-prod/mounts",
    );
  });
});

/**
 * A run the prelude still wraps, but with nothing to hide: the script strips the runner's
 * capabilities and starts the daemon on the mount view it already had.
 */
function assertWrappedWithoutIsolation(
  result: ReturnType<typeof plan>,
  message: string,
): void {
  assert.ok(result, message);
  assert.equal(result.isolates, false, message);
  assert.equal(result.env[SESSION_MOUNT_ISOLATION_ENV_VAR], "0", message);
  // The script refuses to build a view without both, so leaving either set would be a trap for
  // whoever reads the daemon environment next.
  assert.equal(result.env[SESSION_MOUNT_ROOT_ENV_VAR], undefined, message);
  assert.equal(
    result.env[SESSION_MOUNT_KEEP_PATHS_ENV_VAR],
    undefined,
    message,
  );
}

describe("planSessionMountNamespace: the run this runner does not wrap at all", () => {
  it("leaves a run alone when its commands run in a remote sandbox", () => {
    assert.equal(plan({ driveOnRunner: false }), null);
  });

  it("refuses a local run without a daemon binary, under both policies", () => {
    // The library would start one that it finds itself, without the capability drop.
    for (const isolationPolicy of ["auto", "required"] as const) {
      assert.throws(
        () => plan({ isolationPolicy, daemonBinary: undefined }),
        /no sandbox-agent binary/,
      );
    }
  });

  it("refuses a local daemon when the privilege-drop script is missing", () => {
    assert.throws(
      () => plan({ scriptExists: () => false }),
      /privilege-drop script/,
    );
  });
});

describe("planSessionMountNamespace: a host that cannot isolate says so", () => {
  it("refuses to isolate, and names the exposure in the reason", () => {
    // This reason string is the only thing an operator sees, so it has to say what is not being
    // enforced rather than that something was skipped.
    const result = plan({ canIsolate: () => false });
    assertWrappedWithoutIsolation(
      result,
      "an un-isolatable host still needs the capability strip",
    );
    assert.ok(result);
    const reason = result.isolationSkipped ?? "";
    assert.match(reason, /cannot create a mount namespace/);
    assert.match(
      reason,
      /stay visible to this session/,
      "the reason must state the exposure, not just the failure",
    );
    assert.ok(
      reason.includes(`${LOCAL_DURABLE_MOUNT_ROOT}/mounts`),
      "the reason must name the root that stays visible",
    );
  });
});

describe("planSessionMountNamespace: every isolation refusal still strips capabilities", () => {
  // The capability strip is not optional even when the mount view is left alone, which is why each
  // case below returns a plan rather than null.
  it("refuses a cwd containing a space rather than binding the wrong path", () => {
    // The script splits the keep list on whitespace. `/var/lib/agenta/mounts/p 1/m` would arrive
    // as two paths, and the second bind would target a directory this session does not own.
    assertWrappedWithoutIsolation(
      plan({
        cwd: `${LOCAL_DURABLE_MOUNT_ROOT}/mounts/proj 1/mount-abc`,
      }),
      "a spaced cwd must not be isolated",
    );
  });

  it("refuses when a DRIVE path contains whitespace, not just the cwd", () => {
    assertWrappedWithoutIsolation(
      plan({ drivePaths: [`${DRIVE}\tstray`] }),
      "a whitespaced drive must not be isolated",
    );
  });

  it("refuses a cwd whose derived root would hold the runner's own state", () => {
    // Two segments up from here is /var/lib/agenta itself, where runner-state lives.
    assertWrappedWithoutIsolation(
      plan({ cwd: `${LOCAL_DURABLE_MOUNT_ROOT}/mounts/mount-abc` }),
      "a cwd that is too shallow must not be isolated",
    );
  });
});

describe("the script itself ships with the package", () => {
  it("exists at the derived path and is executable", () => {
    // Everything above injects `scriptExists`, so nothing else in this file would notice the
    // script being dropped from the image or losing its exec bit, and every local run would fail.
    const stats = statSync(SESSION_MOUNT_NAMESPACE_SCRIPT);
    assert.ok(stats.isFile(), "the script must be a regular file");
    assert.doesNotThrow(
      () => accessSync(SESSION_MOUNT_NAMESPACE_SCRIPT, constants.X_OK),
      "the script must be executable: the provider spawns it as the daemon",
    );
  });
});

/**
 * The ENOTCONN consequence.
 *
 * `remountLocalCwdAfterRuntimeEnotconn` repairs a dead geesefs mount IN PLACE, in the runner's
 * namespace. That repair cannot reach an isolated daemon, and the remount budget is one-shot, so
 * attempting it burns the only retry and leaves the harness pointed at the dead bind forever.
 */
describe("ENOTCONN: an isolated daemon is rebuilt, never remounted in place", () => {
  const CREDENTIALS = {
    region: "us-east-1",
    bucket: "b",
    prefix: "p",
    accessKey: "AK",
    secretKey: "SK",
    expiresAt: undefined,
  } as unknown as MountCredentials;

  function makeContext(isolated: boolean) {
    const environment = {
      sessionId: "sess-1",
      mountCreds: CREDENTIALS,
      drives: [],
      mountedCwd: CWD,
      runAgentDir: undefined,
      durableCwdSafeToDelete: false,
      runtimeRemount: undefined,
      daemonMountNamespaceIsolated: isolated,
      installedMountExpiries: {},
    } as unknown as SessionEnvironment;

    const logs: string[] = [];
    let signs = 0;
    const deps: MountDeps = {
      // Stubbed, or the non-isolated case below would spawn a real geesefs against a real path.
      mountStorage: (async () => true) as MountDeps["mountStorage"],
      signMount: async () => {
        signs += 1;
        return CREDENTIALS;
      },
      signMountBySlug: async () => null,
      signAgentMount: async () => null,
      daytonaPiDir: "/home/sandbox/.pi",
    };

    const { context } = createAcquireContext({
      environment,
      plan: {
        isDaytona: false,
        driveOnRunner: true,
        harness: "claude",
        workspace: { cwd: CWD },
        prompt: { appendSystemPrompt: undefined, hasSystemPrompt: false },
      } as never,
      env: {},
      piExtEnv: {},
      sessionForMount: "sess-1",
      artifactId: undefined,
      runCred: "ApiKey k",
      log: (message: string) => logs.push(message),
      timingLog: () => {},
      remountLimit: 1,
      combineAppendSystemPrompt: (existing, segment) => existing ?? segment,
      reprepareLocalPiAssets: () => undefined,
    });

    return { context, deps, environment, logs, signCount: () => signs };
  }

  it("starts no remount, and logs a dead mount once", () => {
    const { context, deps, logs, signCount } = makeContext(true);
    remountLocalCwdAfterRuntimeEnotconn(context, deps, { code: "ENOTCONN" });
    remountLocalCwdAfterRuntimeEnotconn(context, deps, { code: "ENOTCONN" });

    assert.equal(signCount(), 0, "no credential may be re-signed");
    assert.equal(logs.length, 1);
    assert.ok(
      logs[0]!.includes("isolated mount namespace"),
      "the operator must be told WHY nothing is repaired",
    );
  });

  it("still remounts in place when the daemon shares the runner's namespace", async () => {
    // The guard must be narrow. Without isolation the in-place repair is the correct, cheaper fix
    // and must keep working exactly as it did.
    const { context, deps, signCount } = makeContext(false);
    remountLocalCwdAfterRuntimeEnotconn(context, deps, { code: "ENOTCONN" });

    assert.ok(
      context.env.runtimeRemount,
      "the non-isolated path must still start its remount",
    );
    // Awaited, not just observed: the remount is a detached promise, and leaving it in flight
    // would let its failure surface as an unhandled rejection in a later test file.
    await context.env.runtimeRemount;
    assert.equal(
      signCount(),
      1,
      "the cwd credential is re-signed exactly once",
    );
  });
});

describe("a drive behind a symlink", () => {
  it("is kept by the resolved path, and refuses the plan when that path has a space", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "agenta-link-")));
    try {
      for (const name of ["plain", "with space"]) {
        mkdirSync(join(dir, name));
        symlinkSync(join(dir, name), join(dir, `link-${name[0]}`));
      }
      const kept = plan({ drivePaths: [join(dir, "link-p", "drive")] })!;
      assert.ok(
        kept.env[SESSION_MOUNT_KEEP_PATHS_ENV_VAR]!.split(" ").includes(join(dir, "plain", "drive")),
      );
      assert.equal(plan({ drivePaths: [join(dir, "link-w", "drive")] })!.isolates, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reuse of a session that lost a drive", () => {
  // `mountedPath` is a plain folder here, which the probe reports as no mount.
  const env = (isolated: boolean, mountedPath?: string) =>
    ({
      daemonMountNamespaceIsolated: isolated,
      mountedCwd: undefined,
      drives: [{ mountedPath }],
    }) as unknown as SessionEnvironment;
  const { isMountAlive } = makeKeepaliveEngine(() => ({}));

  it("rebuilds an isolated session, which cannot be repaired in place", async () => {
    assert.equal(await isMountAlive!(env(true, tmpdir())), false);
  });
  it("reuses an isolated session without a mounted drive, and leaves a shared view to the in-place repair", async () => {
    assert.equal(await isMountAlive!(env(true)), true);
    assert.equal(await isMountAlive!(env(false, tmpdir())), true);
  });
});

describe("a runner that runs as root", () => {
  const withScript = (body: string, uid: number) => {
    const dir = mkdtempSync(join(tmpdir(), "agenta-root-runner-"));
    const script = join(dir, "script.sh");
    writeFileSync(script, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    try {
      return rootRunnerProblem(uid, script);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it("names the home folder or the capabilities, and says nothing when all is well", () => {
    assert.equal(withScript("exit 0", 0), undefined);
    assert.match(withScript("exit 3", 0)!, /cannot write to HOME/);
    assert.match(withScript("exit 1", 0)!, /SETPCAP/);
    assert.equal(rootRunnerProblem(0, "/no/such/script"), undefined, "no result, no claim");
    assert.equal(withScript("exit 1", 1000), undefined, "another user is not checked");
  });
});

describe("required isolation policy", () => {
  it("rejects unavailable isolation", () => {
    assert.throws(
      () => plan({ isolationPolicy: "required", canIsolate: () => false }),
      /Required local mount isolation/,
    );
  });
  it("does not impose local isolation requirements on a remote sandbox", () => {
    assert.equal(
      plan({
        driveOnRunner: false,
        isolationPolicy: "required",
        canIsolate: () => false,
      }),
      null,
    );
  });
});

describe("the probe result", () => {
  it("is kept once it is known, and asked for again after a probe that did not finish", () => {
    resetMountNamespaceProbe();
    assert.equal(canCreateMountNamespace(() => undefined), false);
    assert.equal(canCreateMountNamespace(() => true), true);
    assert.equal(canCreateMountNamespace(() => false), true);
    resetMountNamespaceProbe();
  });
});
