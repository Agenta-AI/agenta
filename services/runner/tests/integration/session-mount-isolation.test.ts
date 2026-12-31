/**
 * Two local sessions at the same time, on real mounts and with the real scripts: each deletes
 * everything it can reach, and the other's files must survive.
 *
 * Needs root to mount (`sudo -n` is enough, as on the CI hosts); skipped elsewhere. Everything runs
 * in a mount namespace of its own, so nothing stays mounted on the host.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

import { PKG_ROOT } from "../../src/engines/sandbox_agent/daemon.ts";

const PRELUDE = join(PKG_ROOT, "scripts", "session-mount-namespace.sh");

const asRoot = process.getuid?.() === 0 ? [] : ["sudo", "-n"];
const inNamespace = [...asRoot, "unshare", "--mount", "--propagation", "private"];
const canMount =
  spawnSync(inNamespace[0]!, [...inNamespace.slice(1), "true"]).status === 0;

/** What each session runs. It waits until both are up, so the two really overlap. */
const SESSION = `#!/bin/sh
me="$1"; other="$2"
touch "$SYNC/$me"
i=0; while [ ! -e "$SYNC/$other" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i + 1)); done
[ -e "$SYNC/$other" ] || { echo "$me never met $other"; exit 1; }
echo "$me sees: $(cd "$ROOT/p" && echo *)"
echo "$me from its folder sees: $(ls .. | xargs)"
echo "$me capabilities: $(grep -E 'Cap(Inh|Prm|Eff|Amb)' /proc/self/status | grep -vc '0000000000000000$')"
umount "$ROOT" 2>/dev/null && echo "$me removed the cover"
setpriv-sys-admin --inh-caps=-all,+sys_admin --ambient-caps=-all,+sys_admin true 2>/dev/null && echo "$me took the capability"
echo "$me TMPDIR: $TMPDIR"
touch "$ROOT/p/$me/written-by-$me"
[ "$me" = A ] && rm -rf "$ROOT"/p/*/victim
exit 0
`;

/** The runner's side: root mounts the drives, then an ordinary user without a capability starts the sessions. */
const RUNNER = `set -eu
# As in the images: no setuid bit on these two, and a copy of setpriv with the file capability.
mkdir -p "$BIN"; cp "$(command -v mount)" "$(command -v umount)" "$BIN"; PATH="$BIN:$PATH"
cp "$(command -v setpriv)" "$BIN/setpriv-sys-admin"; setcap cap_sys_admin+p "$BIN/setpriv-sys-admin"
mkdir -p "$ROOT/p" "$SYNC"
for d in A A-drive-x B B-drive-x; do
    mkdir -p "$ROOT/p/$d"; mount -t tmpfs -o mode=0777 tmpfs "$ROOT/p/$d"; touch "$ROOT/p/$d/victim"
    chmod 666 "$ROOT/p/$d/victim"
done
chmod 777 "$SYNC"
start() {
    cd "$ROOT/p/$1"
    AGENTA_SESSION_DAEMON_BINARY="$SESSION_FILE" AGENTA_SESSION_MOUNT_ISOLATION=1 \\
    AGENTA_SESSION_MOUNT_ROOT="$ROOT" \\
    AGENTA_SESSION_MOUNT_KEEP_PATHS="$ROOT/p/$1 $ROOT/p/$1-drive-x" \\
        setpriv --reuid=nobody --regid="$(id -g nobody)" --clear-groups \\
        --inh-caps=-all --ambient-caps=-all env TMPDIR=/tmp "$PRELUDE" "$1" "$2"
}
start A B & a=$!
start B A & b=$!
wait $a; wait $b
cd "$ROOT/p"
echo "left: $(echo */*)"
`;

describe.skipIf(!canMount)("two local sessions at the same time", () => {
  let dir: string;
  let out: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "agenta-mount-isolation-"));
    chmodSync(dir, 0o755);
    const sessionFile = join(dir, "session.sh");
    writeFileSync(sessionFile, SESSION);
    chmodSync(sessionFile, 0o755);
    // The sessions run as `nobody`, who may not be able to enter the folder of this checkout.
    const prelude = join(dir, "session-mount-namespace.sh");
    copyFileSync(PRELUDE, prelude);
    chmodSync(prelude, 0o755);
    const env = {
      ROOT: join(dir, "mounts"),
      SYNC: join(dir, "sync"),
      BIN: join(dir, "bin"),
      SESSION_FILE: sessionFile,
      PRELUDE: prelude,
    };
    const argv = [
      ...inNamespace,
      "env",
      ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
      "sh",
      "-c",
      RUNNER,
    ];
    const res = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8" });
    out = `${res.stdout}\n${res.stderr}`;
    assert.equal(res.status, 0, out);
  }, 30_000);

  afterAll(() => {
    // The mount points were made by root.
    const rm = [...asRoot, "rm", "-rf", dir];
    spawnSync(rm[0]!, rm.slice(1));
  });

  it("shows each session its own drives only, also through `..`", () => {
    for (const me of ["A", "B"]) {
      assert.ok(out.includes(`${me} sees: ${me} ${me}-drive-x\n`), out);
      assert.ok(
        out.includes(`${me} from its folder sees: ${me} ${me}-drive-x\n`),
        out,
      );
    }
  });

  it("leaves the session no capability and no way to remove the cover", () => {
    assert.ok(out.includes("A capabilities: 0\n"), out);
    assert.ok(out.includes("B capabilities: 0\n"), out);
    assert.ok(!out.includes("removed the cover"), out);
    assert.ok(!out.includes("took the capability"), out);
    assert.ok(out.includes("A TMPDIR: /tmp\n"), out);
  });

  it("keeps B's files when A deletes everything it can reach, and A's writes land", () => {
    assert.ok(
      out.includes("left: A/written-by-A B-drive-x/victim B/victim B/written-by-B\n"),
      out,
    );
  });
});
