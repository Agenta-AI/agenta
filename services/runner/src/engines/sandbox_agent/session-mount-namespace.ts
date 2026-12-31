/**
 * Per-session mount isolation for the LOCAL sandbox provider: the runner's decision about it.
 *
 * On the local provider every session's drives are geesefs-mounted in the runner's own mount
 * namespace, and everything a session runs is a descendant of the runner. Those programs start
 * inside a private mount namespace that shows them only the session's own drives.
 *
 * `scripts/session-mount-namespace.sh` builds that namespace and then `exec`s the program in place,
 * so the PID and the process group stay the same. This module holds the DECISION and the variable
 * names; the script holds the mechanism. The sandbox-agent library builds the daemon's argv itself
 * and offers no hook to prepend a command, so for the daemon the script takes the place of the
 * binary.
 *
 * EVERY local run goes through the script, isolated or not: it also removes the capabilities of the
 * program it starts. The runner itself holds none; the script takes CAP_SYS_ADMIN when it needs it.
 *
 * A host that cannot create a namespace runs the session without one and says so, unless
 * `AGENTA_RUNNER_MOUNT_ISOLATION=required`. That choice is made here, from a probe. Once the script
 * is asked to isolate it either does or refuses to start, so "isolated" in the log is always true.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import type { MountIsolationPolicy } from "../../config/runner-config.ts";
import { PKG_ROOT } from "./daemon.ts";
import { LOCAL_DURABLE_MOUNT_ROOT } from "./run-plan.ts";

/** Absolute path of the program the script execs: the sandbox-agent daemon, or a shell. */
export const SESSION_DAEMON_BINARY_ENV_VAR = "AGENTA_SESSION_DAEMON_BINARY";
/** `"1"` turns isolation on. Any other value makes the script only remove the capabilities. */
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
  isolationPolicy: MountIsolationPolicy;
  /** Overridable for tests; defaults to the script shipped with the package. */
  scriptPath?: string;
  /** Overridable for tests; defaults to a real filesystem check. */
  scriptExists?: (path: string) => boolean;
  /** Overridable for tests; defaults to the cached probe of this host. */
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

/** The path without symlinks, or the path itself when it does not exist. */
const resolved = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/**
 * Can this host isolate a session?
 *
 * Measured by the script itself, with a throwaway root and `true` as the program. A host can allow
 * the namespace and still refuse the mounts inside it, and then `auto` must fall back.
 *
 * Cached for the life of the process: neither the container's capabilities nor the host's policy
 * changes underneath a running runner. A probe that did not finish proves nothing, so it is not
 * cached and the next run asks again.
 */
let mountNamespaceProbe: boolean | undefined;

/** Bounds the only blocking spawn in the runner; the script needs a few milliseconds. */
const PROBE_TIMEOUT_MS = 10_000;

function probeMountNamespace(): boolean | undefined {
  let root: string | undefined;
  try {
    root = mkdtempSync(join(tmpdir(), "agenta-mount-probe-"));
    const own = join(root, "own");
    mkdirSync(own);
    const { status } = spawnSync(SESSION_MOUNT_NAMESPACE_SCRIPT, [], {
      env: {
        PATH: process.env.PATH,
        [SESSION_DAEMON_BINARY_ENV_VAR]: "/bin/true",
        [SESSION_MOUNT_ISOLATION_ENV_VAR]: "1",
        [SESSION_MOUNT_ROOT_ENV_VAR]: root,
        [SESSION_MOUNT_KEEP_PATHS_ENV_VAR]: own,
      },
      stdio: "ignore",
      timeout: PROBE_TIMEOUT_MS,
    });
    return status === null ? undefined : status === 0;
  } catch {
    return undefined;
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

/** Overridable for tests; the real probe runs the script once per process. */
export function canCreateMountNamespace(
  probe: () => boolean | undefined = probeMountNamespace,
): boolean {
  mountNamespaceProbe ??= probe();
  return mountNamespaceProbe ?? false;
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
  // under the root, so the root is covered all the same. With AGENTA_STORE_NAMESPACE set on the API,
  // the root has that name before `mounts`, which a scratch run cannot know: the script then still
  // hides every mounted drive one by one, but not the plain folder of a session whose mount failed.
  const durable = input.cwd.startsWith(`${LOCAL_DURABLE_MOUNT_ROOT}/`);
  const root = durable
    ? sharedMountRootOf(input.cwd)
    : `${LOCAL_DURABLE_MOUNT_ROOT}/mounts`;
  const keepPaths = [...(durable ? [input.cwd] : []), ...input.drivePaths];
  // The script separates the keep list on whitespace, so a path containing a space would be read
  // as two paths and bind something the session does not own.
  // The mount table holds resolved paths, so the script needs them too: a path that goes through a
  // symlink would not match its own mount, and the session would lose its drive. Only the parent of a
  // drive is resolved, because this call blocks the runner and must not touch a mounted drive.
  const real = { root: resolved(root), keepPaths: keepPaths.map((path) => join(resolved(dirname(path)), basename(path))) };
  if ([real.root, ...real.keepPaths].some(hasWhitespace)) {
    return "a mounted path contains whitespace, which the script would read as two paths";
  }
  // The durable root also holds the runner's own state, which is not this module's to cover.
  if (!root.startsWith(`${LOCAL_DURABLE_MOUNT_ROOT}/`)) {
    return `the shared root derived from '${input.cwd}' is not below ${LOCAL_DURABLE_MOUNT_ROOT}`;
  }
  if (!(input.canIsolate ?? canCreateMountNamespace)()) {
    return (
      `this runner cannot create a mount namespace on this host, so the drives of every session ` +
      `under ${root} stay visible to this session. The container does not have the SYS_ADMIN ` +
      `capability, or sets no-new-privileges, and unprivileged user namespaces are refused here ` +
      `(on Ubuntu 23.10+ see kernel.apparmor_restrict_unprivileged_userns). An AppArmor or ` +
      `seccomp profile that refuses these calls has the same effect`
    );
  }
  return real;
}

/**
 * Decide how this run's programs are started. Returns `null` when this runner starts none: the
 * harness or its commands run in a remote sandbox.
 */
export function planSessionMountNamespace(
  input: SessionMountNamespaceInput,
): SessionMountNamespacePlan | null {
  if (!input.driveOnRunner) return null;
  if (!input.daemonBinary) {
    // Without this, the sandbox-agent library starts a daemon that it finds itself, and that one
    // would not go through the script and its capability drop.
    throw new Error("Cannot start a local run: no sandbox-agent binary was found");
  }

  const scriptPath = input.scriptPath ?? SESSION_MOUNT_NAMESPACE_SCRIPT;
  // Never bypass the mandatory capability drop, even in a partial deployment.
  const scriptExists = input.scriptExists ?? existsSync;
  if (!scriptExists(scriptPath)) {
    throw new Error("Local session privilege-drop script is missing");
  }

  const isolation = planIsolation(input);
  if (typeof isolation === "string") {
    if (input.isolationPolicy === "required") {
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
 * What stops the local agents of a runner that runs as root, ready to log at start, or undefined.
 *
 * Agents have no capability, so root may not write a home folder of another user, and the script
 * refuses to start when the container does not let it remove the capabilities. The sandbox-agent
 * library does not surface that refusal, so without this line an operator sees only a failed start.
 */
export function rootRunnerProblem(
  uid = process.getuid?.(),
  scriptPath = SESSION_MOUNT_NAMESPACE_SCRIPT,
): string | undefined {
  if (uid !== 0) return undefined;
  const { status } = spawnSync(
    scriptPath,
    ["-c", '[ -w "$HOME" ] || exit 3'],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        [SESSION_DAEMON_BINARY_ENV_VAR]: "/bin/sh",
        [SESSION_MOUNT_ISOLATION_ENV_VAR]: "0",
      },
      stdio: "ignore",
      timeout: PROBE_TIMEOUT_MS,
    },
  );
  // No status means the check did not finish, which proves nothing.
  if (status === 0 || status === null) return undefined;
  return status === 3
    ? `the runner runs as root, and local agents have no Linux capabilities, so they cannot write ` +
        `to HOME (${process.env.HOME}). Set HOME to a folder that root owns`
    : `the runner runs as root, and the capabilities of a local agent could not be removed, so ` +
        `local runs will fail. Give the container the SETPCAP capability, or do not run it as root`;
}
