import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "vitest";

import packageJson from "../../package.json" with { type: "json" };
import { PINNED_PI_VERSION } from "../../src/engines/sandbox_agent/daytona.ts";

// package.json is the one place for harness versions. Every other file that writes one must
// agree. The Pi cost patch has its own check in pi-provider-cost-patch-pi-version.test.ts.
const deps: Record<string, string> = packageJson.dependencies;
const runtimePins: Record<string, string> = packageJson.runtimeAgentPins;

const PI = deps["@earendil-works/pi-coding-agent"];
const PI_ACP = deps["pi-acp"];
const CLAUDE_ACP = deps["@agentclientprotocol/claude-agent-acp"];
const CODEX_ACP = runtimePins["@agentclientprotocol/codex-acp"];
const CODEX = runtimePins["@openai/codex"];

function read(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

function allMatches(source: string, pattern: RegExp): string[] {
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

describe("pinned harness versions agree with package.json", () => {
  it("daytona.ts installs the pinned Pi", () => {
    assert.equal(PINNED_PI_VERSION, PI, "daytona.ts PINNED_PI_VERSION");
  });

  it("build_snapshot.py bakes the pinned harnesses", () => {
    const source = read("images/sandbox/daytona/build_snapshot.py");
    const pins: Record<string, string> = {
      PI_VERSION: PI,
      PI_ACP_VERSION: PI_ACP,
      CODEX_ACP_VERSION: CODEX_ACP,
      CLAUDE_ACP_VERSION: CLAUDE_ACP,
    };
    for (const [name, expected] of Object.entries(pins)) {
      const found = allMatches(
        source,
        new RegExp(`^${name} = "([^"]+)"$`, "gm"),
      );
      assert.deepEqual(found, [expected], `build_snapshot.py ${name}`);
    }
  });

  for (const dockerfile of ["docker/Dockerfile.gh", "docker/Dockerfile.dev"]) {
    it(`${dockerfile} installs the pinned Codex adapter`, () => {
      const source = read(dockerfile);
      const adapter = [
        ...allMatches(source, /--agent-process-version (\d+\.\d+\.\d+)/g),
        ...allMatches(source, /codex-acp \^?(\d+\.\d+\.\d+)/g),
        ...allMatches(source, /`\^(\d+\.\d+\.\d+)`/g),
      ];
      assert.ok(adapter.length > 0, `${dockerfile}: no codex-acp version`);
      for (const version of adapter) {
        assert.equal(version, CODEX_ACP, `${dockerfile} codex-acp`);
      }

      const codex = allMatches(source, /@openai\/codex (\d+\.\d+\.\d+)/g);
      assert.ok(codex.length > 0, `${dockerfile}: no @openai/codex version`);
      for (const version of codex) {
        assert.equal(version, CODEX, `${dockerfile} @openai/codex`);
      }
    });
  }
});
