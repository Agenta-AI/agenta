/**
 * `session-mount-namespace.sh` decides what a local session's programs may do and see: it takes
 * CAP_SYS_ADMIN, builds the session's mount view, and removes every capability before it starts the
 * program. It is shell, so nothing else in the suite would notice a flag that is dropped or misspelled.
 *
 * These tests run the script for real with `setpriv`, `unshare` and `id` stubbed on PATH, because
 * the flags ARE the contract: `--ambient-caps` without `--inh-caps` silently grants nothing, and
 * `--bounding-set=-all` is what stops a uid-0 agent from unmounting its cover. The kernel's side is
 * checked in tests/integration/session-mount-isolation.test.ts.
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/privilege-drop-scripts.test.ts)
 */
import { afterEach, beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { PKG_ROOT } from "../../src/engines/sandbox_agent/daemon.ts";

const PRELUDE = join(PKG_ROOT, "scripts", "session-mount-namespace.sh");

let workDir: string;
let binDir: string;

/** Record a stub's argv, then run whatever trails the stub's own flags. */
function writeStub(name: string, body: string): void {
  const path = join(binDir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function argvOf(name: string): string[] {
  return readFileSync(join(workDir, `${name}.argv`), "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
}

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "agenta-privilege-scripts-"));
  binDir = join(workDir, "bin");
  execFileSync("mkdir", ["-p", binDir]);

  // The stubs record their arguments one per line, then exec the trailing command, so the test can
  // assert BOTH the flags a script passes and that the real command still ends up running.
  writeStub(
    "setpriv",
    `for arg in "$@"; do echo "$arg" >> "${workDir}/setpriv.argv"; done\n` +
      `while [ $# -gt 0 ]; do case "$1" in --*) shift ;; *) break ;; esac; done\n` +
      `exec "$@"`,
  );
  // Mounting needs privileges this test process does not have, and the point here is the ORDER of
  // operations, not the kernel's answer: park the session's own mounts, cover the root, put them
  // back. Real mounts are exercised by the integration test.
  writeStub(
    "mount",
    `for arg in "$@"; do echo "$arg" >> "${workDir}/mount.argv"; done\necho -- >> "${workDir}/mount.argv"`,
  );
  writeStub("umount", `echo "$1" >> "${workDir}/umount.argv"`);
  writeStub(
    "daemon",
    `for arg in "$@"; do echo "$arg" >> "${workDir}/daemon.argv"; done\n` +
      `echo ran > "${workDir}/daemon.ran"`,
  );
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function run(
  script: string,
  args: string[],
  env: Record<string, string>,
): void {
  execFileSync("/bin/sh", [script, ...args], {
    env: {
      PATH: `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      ...env,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

describe("session-mount-namespace.sh: how it gets the capability", () => {
  const recordAndRun = (argvFile: string) =>
    `for arg in "$@"; do echo "$arg" >> "${workDir}/${argvFile}.argv"; done\n` +
    `while [ $# -gt 0 ]; do case "$1" in --propagation) shift 2 ;; --*) shift ;; *) break ;; esac; done\n` +
    `exec "$@"`;

  it("takes it through setpriv-sys-admin, and gives the program back what that removes", () => {
    // The C library removes these when a program with a file capability starts; the stub does too.
    writeStub("setpriv-sys-admin", `unset TMPDIR RES_OPTIONS\n${recordAndRun("launcher")}`);
    writeStub("unshare", recordAndRun("unshare"));
    writeStub("daemon", `echo "$TMPDIR|$RES_OPTIONS|$(env | grep -c CARRIED)" > "${workDir}/daemon.argv"`);

    run(PRELUDE, ["serve"], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_ISOLATION: "1",
      AGENTA_SESSION_MOUNT_ROOT: join(workDir, "mounts"),
      AGENTA_SESSION_MOUNT_KEEP_PATHS: join(workDir, "mounts/p/m"),
      TMPDIR: "/tmp/own",
      RES_OPTIONS: "ndots:1 timeout:2",
    });

    // An ambient capability must also be inheritable, or the kernel grants nothing and says nothing.
    assert.deepEqual(argvOf("launcher").slice(0, 3), [
      "--inh-caps=-all,+sys_admin",
      "--ambient-caps=-all,+sys_admin",
      "unshare",
    ]);
    assert.ok(argvOf("setpriv").includes("--no-new-privs"));
    assert.deepEqual(argvOf("daemon"), ["/tmp/own|ndots:1 timeout:2|0"]);
  });

  it("is in both images, which start the server without a capability and not as root", () => {
    for (const name of ["Dockerfile.gh", "Dockerfile.dev"]) {
      const text = readFileSync(join(PKG_ROOT, "docker", name), "utf8");
      const lines = text.split("\n");
      assert.equal(lines.filter((l) => l.startsWith("USER ")).at(-1), "USER node", name);
      assert.ok(lines.includes('ENTRYPOINT ["tini", "-s", "--"]'), name);
      assert.ok(text.includes("setcap cap_sys_admin+p /usr/local/bin/setpriv-sys-admin"), name);
    }
  });
});

describe("session-mount-namespace.sh: the drives of other sessions", () => {
  /** Runs the second stage on a mount table with one own drive and two of other sessions. */
  function buildView(): { root: string; own: string; other: string; scratch: string } {
    const root = join(workDir, "mounts");
    const own = join(root, "p", "own");
    const other = join(root, "p", "other");
    const scratch = join(workDir, "scratch-drive");
    for (const dir of [own, other, scratch]) mkdirSync(dir, { recursive: true });
    const line = (path: string, type: string) => `1 2 0:3 / ${path} rw,nosuid - ${type} src rw`;
    writeFileSync(
      join(workDir, "mountinfo"),
      [own, other, scratch].map((p) => line(p, "fuse.geesefs")).concat(line("/proc", "proc")).join("\n"),
    );
    writeStub("cat", `/bin/cat "${workDir}/mountinfo"`);
    run(PRELUDE, [], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_NAMESPACE_STAGE: "inside",
      AGENTA_SESSION_MOUNT_ROOT: root,
      AGENTA_SESSION_MOUNT_KEEP_PATHS: own,
    });
    return { root, own, other, scratch };
  }

  it("takes a kept path literally when it has pattern characters", () => {
    // A storage namespace such as `ns[ab]` would match the sibling `nsa`, and the session would
    // lose its own folder and get the sibling's.
    writeStub("cat", "");
    const root = join(workDir, "ns[ab]");
    const own = join(root, "p", "m");
    mkdirSync(own, { recursive: true });
    mkdirSync(join(workDir, "nsa", "p", "m"), { recursive: true });
    run(PRELUDE, [], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_NAMESPACE_STAGE: "inside",
      AGENTA_SESSION_MOUNT_ROOT: root,
      AGENTA_SESSION_MOUNT_KEEP_PATHS: own,
    });
    const mounts = argvOf("mount");
    assert.deepEqual(mounts.slice(0, 2), ["--bind", own]);
    assert.equal(mounts.at(-2), own, "the folder returns to its own path");
  });

  it("detaches each of them, inside and outside the root, and keeps its own", () => {
    writeStub("umount", `echo "$*" >> "${workDir}/umount.argv"`);
    const { other, scratch } = buildView();
    assert.deepEqual(
      argvOf("umount").filter((l) => l.startsWith("-l ")),
      [`-l ${other}`, `-l ${scratch}`],
    );
  });

  it("keeps a drive whose path goes through a symlink", () => {
    // The mount table holds the resolved path, so the two spellings must still match.
    const real = join(workDir, "real");
    const own = join(real, "mounts", "p", "own");
    mkdirSync(own, { recursive: true });
    symlinkSync(real, join(workDir, "link"));
    writeStub("cat", `echo '1 2 0:3 / ${own} rw - fuse.geesefs src rw'`);
    writeStub("umount", `echo "$*" >> "${workDir}/umount.argv"`);
    run(PRELUDE, [], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_NAMESPACE_STAGE: "inside",
      AGENTA_SESSION_MOUNT_ROOT: join(workDir, "link", "mounts"),
      AGENTA_SESSION_MOUNT_KEEP_PATHS: join(workDir, "link", "mounts", "p", "own"),
    });
    assert.deepEqual(argvOf("umount").filter((l) => l.startsWith("-l ")), []);
    assert.equal(argvOf("mount").at(-2), own);
  });

  it("brings each kept drive back from its own parking place", () => {
    writeStub("cat", "");
    const root = join(workDir, "mounts");
    const drives = ["a", "b"].map((name) => join(root, "p", name));
    for (const drive of drives) mkdirSync(drive, { recursive: true });
    run(PRELUDE, [], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_NAMESPACE_STAGE: "inside",
      AGENTA_SESSION_MOUNT_ROOT: root,
      AGENTA_SESSION_MOUNT_KEEP_PATHS: drives.join(" "),
    });
    const binds = readFileSync(join(workDir, "mount.argv"), "utf8")
      .split("--\n")
      .map((call) => call.trim().split("\n"))
      .filter((call) => call[0] === "--bind");
    const parked = binds.slice(0, 2).map((call) => call[2]);
    assert.notEqual(parked[0], parked[1]);
    assert.deepEqual(binds.slice(2), drives.map((drive, i) => ["--bind", parked[i], drive]));
  });

  it("does not wait for another session's drive that hangs", () => {
    writeStub("umount", `[ "$1" != "-l" ] || exec sleep 60`);
    const started = Date.now();
    buildView();
    assert.ok(Date.now() - started < 15_000);
  });

  it("covers one outside the root when the kernel refuses to detach it", () => {
    // A user namespace may not detach the mounts it inherited.
    writeStub("umount", `[ "$1" != "-l" ]`);
    const { root, scratch } = buildView();
    const covers = readFileSync(join(workDir, "mount.argv"), "utf8")
      .split("--\n")
      .filter((call) => call.startsWith("-t\ntmpfs\n"))
      .map((call) => call.trim().split("\n").at(-1));
    assert.deepEqual(covers, [scratch, root]);
  });
});

describe("startup regression coverage", () => {
  it("refuses a session if setpriv is missing", () => {
    rmSync(join(binDir, "setpriv"));
    assert.throws(() =>
      run(PRELUDE, [], {
        PATH: binDir,
        AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      }),
    );
    assert.throws(() => argvOf("daemon"));
  });

  it("refuses a session if capability removal fails", () => {
    writeStub("setpriv", "exit 1");
    assert.throws(() =>
      run(PRELUDE, [], {
        AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      }),
    );
    assert.throws(() => argvOf("daemon"));
  });

  it("preserves namespace capabilities through the nonzero uid exec", () => {
    writeStub("id", `echo 1000`);
    writeStub(
      "unshare",
      `case "$1" in --user) ;; *) exit 1 ;; esac
for arg in "$@"; do echo "$arg" >> "${workDir}/unshare.argv"; done
case "$*" in *--keep-caps*) ;; *) exit 1 ;; esac
while [ $# -gt 0 ]; do case "$1" in --propagation) shift 2 ;; --*) shift ;; *) break ;; esac; done
exec "$@"`,
    );
    run(PRELUDE, ["serve"], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_ISOLATION: "1",
      AGENTA_SESSION_MOUNT_ROOT: join(workDir, "mounts"),
      AGENTA_SESSION_MOUNT_KEEP_PATHS: join(workDir, "mounts/p/m"),
    });
    assert.ok(argvOf("unshare").includes("--keep-caps"));
    assert.ok(argvOf("setpriv").includes("--ambient-caps=-all"));
    assert.deepEqual(argvOf("daemon"), ["serve"]);
  });
});

describe("session-mount-namespace.sh: the program keeps no capability", () => {
  it("strips every capability before becoming the daemon, isolation or not", () => {
    // An operator can run the runner as uid 0, so the strip is unconditional, and
    // --bounding-set=-all is the flag that makes it correct there.
    run(PRELUDE, ["server", "--port", "7"], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_ISOLATION: "0",
    });

    const argv = argvOf("setpriv");
    assert.ok(argv.includes("--inh-caps=-all"));
    assert.ok(argv.includes("--ambient-caps=-all"));
    assert.ok(argv.includes("--bounding-set=-all"));
    assert.ok(argv.includes("--no-new-privs"));
    // The uid is deliberately absent: the agent must keep the ownership it writes files with.
    assert.ok(
      !argv.some(
        (arg) => arg.startsWith("--reuid") || arg.startsWith("--regid"),
      ),
      "the prelude must not change the agent's uid",
    );
    assert.deepEqual(argvOf("daemon"), ["server", "--port", "7"]);
  });

  it("refuses a root agent when the bounding set is not empty after the drop", () => {
    // Without CAP_SETPCAP some versions of setpriv report success and remove nothing.
    writeStub("id", "echo 0");
    writeStub("grep", "exit 1");
    assert.throws(
      () => run(PRELUDE, [], { AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon") }),
      /cannot remove the capabilities of a root agent/,
    );
    assert.throws(() => argvOf("daemon"));
  });

  it("leaves the session's own variables alone", () => {
    const own = { name: "N", value: "V", root: "R", path: "P", keep: "K", index: "I" };
    writeStub("daemon", `echo "$name$value$root$path$keep$index" > "${workDir}/daemon.argv"`);
    writeStub("cat", "");
    mkdirSync(join(workDir, "mounts", "p"), { recursive: true });
    run(PRELUDE, [], {
      ...own,
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_NAMESPACE_STAGE: "inside",
      AGENTA_SESSION_MOUNT_ROOT: join(workDir, "mounts"),
      AGENTA_SESSION_MOUNT_KEEP_PATHS: join(workDir, "mounts", "p"),
    });
    assert.deepEqual(argvOf("daemon"), ["NVRPKI"]);
  });

  it("refuses to start when isolation was asked for but cannot be built", () => {
    // The runner has already logged this session as isolated, and treats its mounts that way.
    // Starting on the shared view instead would make both wrong without a word to anyone.
    writeStub("unshare", "exit 1");

    assert.throws(() =>
      run(PRELUDE, ["server"], {
        AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
        AGENTA_SESSION_MOUNT_ISOLATION: "1",
        AGENTA_SESSION_MOUNT_ROOT: "/var/lib/agenta/mounts",
        AGENTA_SESSION_MOUNT_KEEP_PATHS: "/var/lib/agenta/mounts/p/m",
      }),
    );
    assert.throws(() => argvOf("daemon"), "the daemon must not have started");
  });

  it("re-enters itself under unshare, keeping the daemon's argv intact", () => {
    // `exec unshare ... "$0" "$@"` is how the second stage gets a namespace to build in. If the
    // argv were rebuilt rather than passed through, the daemon would start with the wrong flags.
    writeStub(
      "unshare",
      `for arg in "$@"; do echo "$arg" >> "${workDir}/unshare.argv"; done\n` +
        // --propagation takes a value, so it consumes two positions, not one.
        `while [ $# -gt 0 ]; do case "$1" in --propagation) shift 2 ;; --*) shift ;; *) break ;; esac; done\n` +
        `exec "$@"`,
    );

    // No drives are mounted, whatever runs on this host.
    writeStub("cat", "");

    // A root under the test's own directory, because the second stage really does `mkdir` inside
    // the cover it just laid down. The shape is what matters, not the literal path.
    const root = join(workDir, "mounts");
    const drive = join(root, "p", "m");
    mkdirSync(drive, { recursive: true });

    run(PRELUDE, ["server", "--port", "7"], {
      AGENTA_SESSION_DAEMON_BINARY: join(binDir, "daemon"),
      AGENTA_SESSION_MOUNT_ISOLATION: "1",
      AGENTA_SESSION_MOUNT_ROOT: root,
      AGENTA_SESSION_MOUNT_KEEP_PATHS: drive,
    });

    const argv = argvOf("unshare");
    assert.ok(argv.includes("--mount"), "the mount namespace is the point");
    assert.ok(
      argv.includes("--propagation"),
      "private propagation is what hides a drive mounted later for another session",
    );
    assert.ok(argv.includes(PRELUDE), "the script must re-enter itself");
    assert.deepEqual(argvOf("daemon"), ["server", "--port", "7"]);

    // The order is the safety property. Binding the session's own drive AFTER covering the root
    // would bind an empty tmpfs directory over it, and the harness would open an empty workspace
    // where its files used to be.
    const mounts: string[][] = [];
    let current: string[] = [];
    for (const token of argvOf("mount")) {
      if (token === "--") {
        mounts.push(current);
        current = [];
        continue;
      }
      current.push(token);
    }
    assert.equal(mounts.length, 3, "park, cover, restore");

    const [park, cover, restore] = mounts;
    assert.deepEqual(
      park.slice(0, 2),
      ["--bind", drive],
      "the drive is parked first",
    );
    assert.equal(cover.at(-1), root, "then the shared root is covered");
    assert.ok(cover.includes("tmpfs"), "the cover is an empty tmpfs");
    assert.equal(restore[0], "--bind");
    assert.equal(
      restore.at(-1),
      drive,
      "the drive returns to its original path",
    );
    assert.equal(
      restore[1],
      park[2],
      "the drive must come back from where it was parked, not from anywhere else",
    );

    // Retracting the holding bind leaves the drive reachable at exactly one path.
    assert.equal(argvOf("umount").length, 1);
  });

  it("refuses to start at all without a daemon binary", () => {
    // An empty variable would otherwise exec the empty string and fail with nothing to read.
    assert.throws(() =>
      run(PRELUDE, ["server"], { AGENTA_SESSION_MOUNT_ISOLATION: "0" }),
    );
  });
});
