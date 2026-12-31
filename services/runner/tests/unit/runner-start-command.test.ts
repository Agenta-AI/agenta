/** Runs each start command written in this repository and checks every Node process it creates. */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";

import { PKG_ROOT } from "../../src/engines/sandbox_agent/daemon.ts";

const REPO = join(PKG_ROOT, "..", "..");
const FILES = [
  "services/runner/docker/Dockerfile.gh",
  "services/runner/docker/Dockerfile.dev",
  "services/runner/package.json",
  "hosting/docker-compose/oss/docker-compose.dev.yml",
  "hosting/docker-compose/ee/docker-compose.dev.yml",
  "hosting/railway/oss/runner/Dockerfile",
  "hosting/railway/oss/scripts/deploy-from-images.sh",
  "hosting/railway/oss/template/template.json",
];

/** The command lines in a file that start the server, exec form and shell form alike. */
function startCommands(file: string): string[] {
  return readFileSync(join(REPO, file), "utf8")
    .split("\n")
    .filter(
      (line) =>
        line.includes("src/server.ts") && !line.trimStart().startsWith("#"),
    )
    .map((line) => {
      const words = line
        .replace(/[[\]",]/g, " ")
        .trim()
        .split(/\s+/);
      const start = words.findIndex((word) => /^(node|.*\btsx)$/.test(word));
      const command = words.slice(start, words.indexOf("src/server.ts") + 1);
      // `node scripts/build-extension.mjs && exec <start command>`
      return command.slice(command.indexOf("exec") + 1).join(" ");
    });
}

/** The runner refuses port 0, so ask the system for a free one. */
async function freePort(): Promise<string> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return String(port);
}

/** Start `command`, send SIGUSR1 to each of its Node processes, and return what it printed. */
async function signalEachNodeProcess(command: string, ready: string) {
  const home = mkdtempSync(join(tmpdir(), "runner-start-"));
  const [bin, ...args] = command.split(" ");
  const child = spawn(bin, args, {
    cwd: PKG_ROOT,
    detached: true, // its own process group, so the test finds and stops all of it
    env: {
      PATH: `${join(PKG_ROOT, "node_modules/.bin")}:${process.env.PATH}`,
      HOME: home,
      AGENTA_RUNNER_PORT: await freePort(),
      AGENTA_RUNNER_TOKEN: "test",
      AGENTA_UNSANDBOXED_CODE_ALLOWED: "true",
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  try {
    await expect.poll(() => output, { timeout: 20_000 }).toContain(ready);
    const pids = spawnSync("ps", ["-Ao", "pid=,pgid=,args="], {
      encoding: "utf8",
    })
      .stdout.split("\n")
      .map((row) => row.trim().split(/\s+/))
      .filter(
        ([, group, exe]) =>
          Number(group) === child.pid && /(^|\/)node$/.test(exe),
      )
      .map(([pid]) => Number(pid));
    for (const pid of pids) process.kill(pid, "SIGUSR1");
    await sleep(1_000);
    return { output, processes: pids.length };
  } finally {
    process.kill(-child.pid!, "SIGKILL");
    rmSync(home, { recursive: true, force: true });
  }
}

const commands = new Map<string, string[]>();
for (const file of FILES) {
  for (const command of startCommands(file)) {
    commands.set(command, [...(commands.get(command) ?? []), file]);
  }
}

describe("the runner's start commands", () => {
  it("are found in every file", () => {
    expect(new Set([...commands.values()].flat())).toEqual(new Set(FILES));
  });

  it.each([...commands.keys()])(
    "%s keeps the Node debugger off",
    async (command) => {
      const { output, processes } = await signalEachNodeProcess(
        command,
        "http server listening",
      );
      expect(processes).toBe(command.includes(" watch ") ? 2 : 1);
      expect(output).not.toMatch(/debugger|inspector/i);
    },
  );

  it("the check sees a debugger that opens", async () => {
    const { output } = await signalEachNodeProcess(
      "node -e setInterval(Date,1e3);console.log('ready')",
      "ready",
    );
    expect(output).toMatch(/debugger|inspector/i);
  });
});
