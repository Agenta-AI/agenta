/**
 * Per-session mount isolation for the LOCAL sandbox provider: the runner's decision about it.
 *
 * On the local provider every session's drives are geesefs-mounted in the runner's own mount
 * namespace, and everything a session runs is a descendant of the runner. So a session's shell can
 * reach every other session's drives. The fix is to start those programs inside a private mount
 * namespace that shows them only their own.
 *
 * `scripts/session-mount-namespace.sh` builds that namespace and then `exec`s the program in place,
 * so the PID and the process group stay the same. This module holds the DECISION and the variable
 * names; the script holds the mechanism. The sandbox-agent library builds the daemon's argv itself
 * and offers no hook to prepend a command, so for the daemon the script takes the place of the
 * binary.
 *
 * EVERY local run goes through the script, isolated or not. The runner holds CAP_SYS_ADMIN so that
 * it can build namespaces, and the script strips it: an agent that inherited it could unmount the
 * cover it is confined by.
 *
 * A host that cannot create a namespace runs the session without one and says so, unless
 * `AGENTA_RUNNER_MOUNT_ISOLATION=required`. That choice is made here, from a probe. Once the script
 * is asked to isolate it either does or refuses to start, so "isolated" in the log is always true.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { PKG_ROOT } from "./daemon.ts";
import { LOCAL_DURABLE_MOUNT_ROOT } from "./run-plan.ts";

/** Absolute path of the program the script execs: the sandbox-agent daemon, or a shell. */
export const SESSION_DAEMON_BINARY_ENV_VAR = "AGENTA_SESSION_DAEMON_BINARY";
/** `"1"` turns isolation on. Any other value makes the script exec the daemon unchanged. */
export const SESSION_MOUNT_ISOLATION_ENV_VAR = "AGENTA_SESSION_MOUNT_ISOLATION";
/** The SHARED mount root the script covers with an empty tmpfs. */
export const SESSION_MOUNT_ROOT_ENV_VAR = "AGENTA_SESSION_MOUNT_ROOT";
/** This session's own mounts, space-separated, bound back into place inside the namespace. */
export const SESSION_MOUNT_KEEP_PATHS_ENV_VAR =
  "AGENTA_SESSION_MOUNT_KEEP_PATHS";

/** The script the daemon binary is replaced by. Static and identical for every run. */
export const SESSION_MOUNT_NAMESPACE_SCRIPT = join(
  PKG_ROOT,
  "scripts",
  "session-mount-namespace.sh",
);

/**
 * The shared root that this session's durable cwd hangs off: the cwd with its last two segments
 * (`<project_id>/<mount_id>`) removed. Derived, because an optional per-deployment storage
 * namespace can sit between the durable root and those segments.
 */
export function sharedMountRootOf(durableCwd: string): string {
  return dirname(dirname(durableCwd));
}

export interface SessionMountNamespaceInput {
  /** The resolved sandbox-agent daemon binary, or undefined when resolution found none. */
  daemonBinary: string | undefined;
  /** The run's drives are mounted on this host, next to its daemon (the `local` provider). */
  driveOnRunner: boolean;
  /**
   * The working folder. Under the durable root for a session with its own folder, mounted or not
   * (a failed mount leaves a plain folder there); a scratch folder in /tmp otherwise.
   */
  cwd: string;
  /** Where the run's drives are mounted. A drive that failed to mount is not in the list. */
  drivePaths: readonly string[];
  isolationPolicy?: "auto" | "required";
  /** Overridable for tests; defaults to the script shipped with the package. */
  scriptPath?: string;
  /** Overridable for tests; defaults to a real filesystem check. */
  scriptExists?: (path: string) => boolean;
  /** Overridable for tests; defaults to the cached `unshare` probe. */
  canIsolate?: () => boolean;
}

export interface SessionMountNamespacePlan {
  /** What the caller must spawn INSTEAD of the program. */
  binaryPath: string;
  /** Environment entries the script reads. */
  env: Record<string, string>;
  /** The program sees only its own drives. False means the script only strips capabilities. */
  isolates: boolean;
  /**
   * Why this run is not isolated, ready to log. Present exactly when `isolates` is false. The
   * runner has to say it: the daemon's stderr is not surfaced by the sandbox-agent library.
   */
  isolationSkipped?: string;
}

/** A path the script would mis-parse, because it splits the keep list on whitespace. */
const hasWhitespace = (path: string): boolean => /\s/.test(path);

/**
 * Can this process create a private mount namespace at all?
 *
 * Measured, not inferred. The two routes are the same two the script takes: CAP_SYS_ADMIN
 * directly (which the images' entrypoint supplies as an ambient capability), or a user namespace that grants it. Guessing from the uid would be wrong in
 * both directions — a non-root process CAN hold the capability here, and a root process in a
 * container without `cap_add: SYS_ADMIN` cannot.
 *
 * Cached for the life of the process: neither this process's capabilities nor the host's
 * unprivileged-user-namespace policy changes underneath a running runner.
 */
let mountNamespaceProbe: boolean | undefined;

function probeMountNamespace(): boolean {
  const attempt = (args: string[]): boolean => {
    try {
      return (
        spawnSync("unshare", [...args, "true"], { stdio: "ignore" }).status ===
        0
      );
    } catch {
      return false;
    }
  };
  if (attempt(["--mount", "--propagation", "private"])) return true;
  const user = `${process.getuid?.() ?? 0}`;
  const group = `${process.getgid?.() ?? 0}`;
  return attempt([
    "--user",
    "--keep-caps",
    `--map-user=${user}`,
    `--map-group=${group}`,
    "--mount",
    "--propagation",
    "private",
  ]);
}

/** Overridable for tests; the real probe spawns `unshare` once per process. */
export function canCreateMountNamespace(probe = probeMountNamespace): boolean {
  if (mountNamespaceProbe === undefined) mountNamespaceProbe = probe();
  return mountNamespaceProbe;
}

/** Test-only: drop the memoized probe result so the next call re-measures. */
export function resetMountNamespaceProbe(): void {
  mountNamespaceProbe = undefined;
}

/**
 * What this run's namespace covers and keeps, or a REASON string when it cannot be built.
 *
 * Covering the shared root and then binding the wrong path back would hand the session an empty or
 * foreign working folder, which reads to a user as lost work. So a path that does not have the
 * expected shape refuses the whole plan.
 */
function planIsolation(
  input: SessionMountNamespaceInput,
): { root: string; keepPaths: string[] } | string {
  // A scratch folder is outside the root and needs no bind; the run must still not see the drives
  // under the root, so the root is covered all the same.
  const durable = input.cwd.startsWith(`${LOCAL_DURABLE_MOUNT_ROOT}/`);
  const root = durable
    ? sharedMountRootOf(input.cwd)
    : `${LOCAL_DURABLE_MOUNT_ROOT}/mounts`;
  const keepPaths = [...(durable ? [input.cwd] : []), ...input.drivePaths];
  // The script separates the keep list on whitespace, so a path containing a space would be read
  // as two paths and bind something the session does not own.
  if ([root, ...keepPaths].some(hasWhitespace)) {
    return "a mounted path contains whitespace, which the script would read as two paths";
  }
  // The durable root also holds the runner's own state, which is not this module's to cover.
  if (!root.startsWith(`${LOCAL_DURABLE_MOUNT_ROOT}/`)) {
    return `the shared root derived from '${input.cwd}' is not below ${LOCAL_DURABLE_MOUNT_ROOT}`;
  }
  if (!(input.canIsolate ?? canCreateMountNamespace)()) {
    return (
      `this runner cannot create a mount namespace on this host, so every session's drive ` +
      `under ${root} stays visible to this session's agent, which can read, modify and delete ` +
      `drives it does not own. Its container does not have the SYS_ADMIN capability, or sets ` +
      `no-new-privileges, and unprivileged user namespaces are refused here (on Ubuntu 23.10+ see kernel.apparmor_restrict_unprivileged_userns)`
    );
  }
  return { root, keepPaths };
}

/**
 * Decide how this run's programs are started. Returns `null` when this runner starts none: the
 * harness or its commands run in a remote sandbox.
 */
export function planSessionMountNamespace(
  input: SessionMountNamespaceInput,
): SessionMountNamespacePlan | null {
  if (!input.driveOnRunner) return null;
  // The local provider resolves the daemon binary itself and reports a clear error when it cannot;
  // pre-empting that here would replace a precise message with a confusing one about a script.
  if (!input.daemonBinary) return null;

  const scriptPath = input.scriptPath ?? SESSION_MOUNT_NAMESPACE_SCRIPT;
  // Never bypass the mandatory capability drop, even in a partial deployment.
  const scriptExists = input.scriptExists ?? existsSync;
  if (!scriptExists(scriptPath)) {
    throw new Error("Local session privilege-drop script is missing");
  }

  const policy =
    input.isolationPolicy ??
    (process.env.AGENTA_RUNNER_MOUNT_ISOLATION || "auto");
  if (policy !== "auto" && policy !== "required") {
    throw new Error("AGENTA_RUNNER_MOUNT_ISOLATION must be auto or required");
  }
  const isolation = planIsolation(input);
  if (typeof isolation === "string") {
    if (policy === "required") {
      throw new Error(`Required local mount isolation unavailable: ${isolation}`);
    }
    return {
      binaryPath: scriptPath,
      isolates: false,
      isolationSkipped: isolation,
      env: {
        [SESSION_DAEMON_BINARY_ENV_VAR]: input.daemonBinary,
        [SESSION_MOUNT_ISOLATION_ENV_VAR]: "0",
      },
    };
  }
  return {
    binaryPath: scriptPath,
    isolates: true,
    env: {
      [SESSION_DAEMON_BINARY_ENV_VAR]: input.daemonBinary,
      [SESSION_MOUNT_ISOLATION_ENV_VAR]: "1",
      [SESSION_MOUNT_ROOT_ENV_VAR]: isolation.root,
      [SESSION_MOUNT_KEEP_PATHS_ENV_VAR]: isolation.keepPaths.join(" "),
    },
  };
}

/**
 * This process's ambient capability set, or `0n` when it cannot be read.
 *
 * Ambient capabilities are the mechanism `runner-entrypoint.sh` uses to give the server
 * CAP_SYS_ADMIN without making it root, and the kernel passes them to EVERY child. So this is
 * also the question "does anything I spawn inherit a capability it did not use to have?".
 */
export function ambientCapabilities(
  readStatus = (): string => readFileSync("/proc/self/status", "utf8"),
): bigint {
  try {
    const line = readStatus()
      .split("\n")
      .find((row) => row.startsWith("CapAmb:"));
    if (!line) return 0n;
    return BigInt(`0x${line.split(/\s+/)[1]}`);
  } catch {
    // Not Linux, or /proc is not mounted. Treat it as "no ambient capability", which is the
    // behavior this whole mechanism degrades to anyway.
    return 0n;
  }
}

/**
 * Wrap an argv so the child runs WITHOUT the ambient capability this process carries.
 *
 * The runner holds an ambient CAP_SYS_ADMIN so that it can build each session's mount namespace,
 * and the kernel hands ambient capabilities to every child. The agent daemon is stripped by the
 * prelude, which is the one child the agent can reach. This is for the others: nothing else the
 * runner spawns needs the capability, and geesefs in particular is long-lived and serves object
 * data the agent writes, so it must run with exactly the capabilities it had before any of this
 * existed.
 *
 * `--no-new-privs` is deliberately NOT set here, unlike in the prelude. geesefs mounts through the
 * setuid `fusermount` helper, and no-new-privs is precisely what stops a setuid binary elevating.
 *
 * Wrapping only when an ambient capability is actually present makes this a no-op everywhere the
 * mechanism is not in play, and means `setpriv` is provably installed whenever it is needed: the
 * only thing that sets an ambient capability here is the entrypoint, which is itself a setpriv
 * call.
 */
export function withoutAmbientCapabilities(
  command: string,
  args: string[],
  ambient = ambientCapabilities,
): { command: string; args: string[] } {
  if (ambient() === 0n) return { command, args };
  return {
    command: "setpriv",
    args: ["--inh-caps=-all", "--ambient-caps=-all", command, ...args],
  };
}
