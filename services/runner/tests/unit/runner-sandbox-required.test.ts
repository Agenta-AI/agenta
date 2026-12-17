/**
 * With AGENTA_UNSANDBOXED_CODE_ALLOWED turned off, the runner refuses agent commands on the runner
 * host: at boot (the HTTP server), and per run in the plan gate and the provider build (every
 * caller, the CLI included). Unset means allowed, so an older env file keeps working.
 *
 * Run: pnpm exec vitest run tests/unit/runner-sandbox-required.test.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  RunnerConfigError,
  SANDBOXED_PROVIDER_IDS,
  UNSANDBOXED_RUN_REFUSED_MESSAGE,
  assertProvidersSandboxed,
  parseRunnerConfig,
  resetRunnerConfigCache,
} from "../../src/config/runner-config.ts";
import { buildSandboxProvider } from "../../src/engines/sandbox_agent/provider.ts";
import { buildRunPlan } from "../../src/engines/sandbox_agent/run-plan.ts";

const DAYTONA_KEY = { AGENTA_RUNNER_DAYTONA_API_KEY: "test-daytona-key" };

function check(env: Record<string, string | undefined>) {
  assertProvidersSandboxed(parseRunnerConfig(env).providers);
}

function buildLocal(env: Record<string, string | undefined>) {
  return buildSandboxProvider("local", {}, undefined, {}, {}, undefined, undefined, {
    config: parseRunnerConfig(env),
  });
}

const OFF = { AGENTA_UNSANDBOXED_CODE_ALLOWED: "false" };

describe("runner start check: agent commands run in a sandbox", () => {
  it("starts with the default provider list (local) when the setting is unset", () => {
    check({});
    assert.equal(parseRunnerConfig({}).providers.unsandboxedCodeAllowed, true);
  });

  it("treats an exactly empty setting as unset", () => {
    check({ AGENTA_UNSANDBOXED_CODE_ALLOWED: "" });
  });

  it("refuses the default provider list (local) with the setting off", () => {
    assert.throws(() => check(OFF), RunnerConfigError);
    assert.throws(() => check(OFF), /AGENTA_UNSANDBOXED_CODE_ALLOWED/);
  });

  it("names both provider settings in the fix", () => {
    assert.throws(() => check(OFF), /AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER=daytona/);
  });

  it("refuses local next to daytona with the setting off", () => {
    assert.throws(
      () => check({ AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS: "daytona,local", ...DAYTONA_KEY, ...OFF }),
      RunnerConfigError,
    );
  });

  it("allows only daytona and inprocess with the setting off", () => {
    assert.deepEqual([...SANDBOXED_PROVIDER_IDS].sort(), ["daytona", "inprocess"]);
  });

  // The value is not trimmed: the API and the services container read the odd ones the same.
  const notTrue = ["false", "FALSE", "0", "no", "off", "maybe", "enabled", " ", "  ", " false "].concat([
    " true ",
    "true\n",
    "\ttrue",
    "\ufefftrue",
    "true\u001f",
    "true\u0085",
    '"true"',
  ]);
  for (const value of notTrue) {
    it(`refuses local when the setting is ${JSON.stringify(value)}`, () => {
      assert.throws(() => check({ AGENTA_UNSANDBOXED_CODE_ALLOWED: value }), RunnerConfigError);
    });
  }

  for (const value of ["true", "TRUE", "1", "yes", "on"]) {
    it(`allows local when the setting is '${value}'`, () => {
      check({ AGENTA_UNSANDBOXED_CODE_ALLOWED: value });
    });
  }

  it("allows daytona (and the implied inprocess) with the setting off", () => {
    check({
      ...OFF,
      AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS: "daytona",
      AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER: "daytona",
      ...DAYTONA_KEY,
    });
  });

  it("allows inprocess alone with the setting off", () => {
    check({
      ...OFF,
      AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS: "inprocess",
      AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER: "inprocess",
      ...DAYTONA_KEY,
    });
  });

  it("is called at boot, before the server listens, and the refusal is written to stderr", () => {
    const server = readFileSync(fileURLToPath(new URL("../../src/server.ts", import.meta.url)), "utf8");
    const record = server.indexOf("refusing to start: event=unsandboxed_provider_refused providers=");
    const rethrow = server.indexOf("throw error;", record);
    assert.ok(record > 0 && rethrow > record, "server.ts does not write the refusal record before it stops");
    const at = server.indexOf("assertProvidersSandboxed(runnerConfig.providers);");
    const listen = server.indexOf("createAgentServer().listen(");
    assert.ok(at > 0, "server.ts does not call assertProvidersSandboxed at boot");
    assert.ok(at < listen, "assertProvidersSandboxed runs after the server listens");
  });
});

describe("the run error for a person names no setting", () => {
  it("has no environment variable name and no setting value", () => {
    assert.doesNotMatch(UNSANDBOXED_RUN_REFUSED_MESSAGE, /[A-Z]{2,}_[A-Z_]+|daytona|=/);
  });
});

describe("per run: the local provider is refused with the setting off", () => {
  it("refuses to build the local provider (covers the CLI, which skips the HTTP boot)", () => {
    assert.throws(() => buildLocal(OFF), RunnerConfigError);
    assert.throws(() => buildLocal(OFF), { message: UNSANDBOXED_RUN_REFUSED_MESSAGE });
  });

  it("writes the refusal record, with the operator's fix, to stderr", () => {
    const written: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      assert.throws(() => buildLocal(OFF), RunnerConfigError);
    } finally {
      process.stderr.write = write;
    }
    const record = written.find((line) => line.includes('event=unsandboxed_provider_refused provider="local"'));
    assert.ok(record, "no refusal record on stderr");
    assert.match(record, /setting=AGENTA_UNSANDBOXED_CODE_ALLOWED/);
    assert.match(record, /AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=daytona/);
    assert.throws(() => buildLocal({ AGENTA_UNSANDBOXED_CODE_ALLOWED: "maybe" }), RunnerConfigError);
  });

  it("builds the local provider when the setting is unset or true", () => {
    assert.doesNotThrow(() => buildLocal({}));
    assert.doesNotThrow(() => buildLocal({ AGENTA_UNSANDBOXED_CODE_ALLOWED: "true" }));
  });
});

describe("per run: the plan refuses the local provider before any mount or file", () => {
  afterEach(() => {
    delete process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED;
    resetRunnerConfigCache();
  });

  const localRun = { harness: "pi_core", sandbox: "local", messages: [{ role: "user", content: "hi" }] };

  it("refuses a local run with the setting off, and logs the refusal", () => {
    process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED = "false";
    resetRunnerConfigCache();
    const lines: string[] = [];
    let createdCwd = false;
    const built = buildRunPlan(localRun as never, {
      log: (line) => lines.push(line),
      createLocalCwd: () => {
        createdCwd = true;
        return "/nonexistent";
      },
    });
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.equal(built.error, UNSANDBOXED_RUN_REFUSED_MESSAGE);
    assert.equal(createdCwd, false, "the plan created a working folder before it refused");
    const record = lines.find((line) => line.includes("event=unsandboxed_provider_refused provider=\"local\""));
    assert.ok(record, "no refusal record");
    // The operator's fix is in the runner log, not in the run's error.
    assert.match(record, /AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=daytona/);
  });

  it("quotes a request id with a line break in the log line, and calls it unknown", () => {
    process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED = "false";
    resetRunnerConfigCache();
    const lines: string[] = [];
    const built = buildRunPlan(
      { ...localRun, sandbox: "x\nsecond line", sessionId: "s-1" } as never,
      { log: (line) => lines.push(line), createLocalCwd: () => "/nonexistent" },
    );
    assert.equal(built.ok, false);
    if (built.ok) return;
    assert.match(built.error, /Unknown sandbox id/);
    const line = lines.find((entry) => entry.includes("event=unsandboxed_provider_refused"));
    assert.ok(line, "no refusal line");
    assert.ok(!line.includes("\n"), "the line holds a raw line break");
    assert.ok(line.includes('session="s-1"'));
  });

  it("logs the record also when local is refused as not enabled, with the project", () => {
    process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED = "false";
    resetRunnerConfigCache();
    const lines: string[] = [];
    const built = buildRunPlan({ ...localRun, projectId: "p-1" } as never, {
      log: (line) => lines.push(line),
      enabledProviders: ["daytona"],
      createLocalCwd: () => "/nonexistent",
    });
    assert.equal(built.ok, false);
    assert.ok(
      lines.some((line) => line.includes("event=unsandboxed_provider_refused") && line.includes('project="p-1"')),
    );
  });

  for (const value of [undefined, "true"]) {
    it(`does not refuse a local run when the setting is ${value ?? "unset"}`, () => {
      if (value === undefined) delete process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED;
      else process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED = value;
      resetRunnerConfigCache();
      const lines: string[] = [];
      const built = buildRunPlan(localRun as never, {
        log: (line) => lines.push(line),
        createLocalCwd: () => "/tmp",
      });
      assert.ok(built.ok || built.error !== UNSANDBOXED_RUN_REFUSED_MESSAGE);
      assert.ok(!lines.some((line) => line.includes("event=unsandboxed_provider_refused")));
    });
  }

  it("writes no sandbox refusal record for a not-enabled local run when the setting is unset", () => {
    delete process.env.AGENTA_UNSANDBOXED_CODE_ALLOWED;
    resetRunnerConfigCache();
    const lines: string[] = [];
    const built = buildRunPlan(localRun as never, {
      log: (line) => lines.push(line),
      enabledProviders: ["daytona"],
      createLocalCwd: () => "/nonexistent",
    });
    assert.equal(built.ok, false);
    assert.ok(!lines.some((line) => line.includes("event=unsandboxed_provider_refused")));
  });
});

describe("inprocess counts as sandboxed only while its host-side limits hold", () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

  it("loads no extension, theme, prompt template or skill from disk into the runner", () => {
    const factory = read("../../src/engines/inprocess/pi/pi-session-factory.ts");
    for (const option of ["noExtensions: true", "noThemes: true", "noPromptTemplates: true", "noSkills: true"]) {
      assert.ok(factory.includes(option), `pi-session-factory.ts lost '${option}'`);
    }
    assert.match(factory, /extensionFactories: \[\{ name: "agenta", factory: createAgentaExtension\(/);
  });

  it("runs the agent's setup.sh in the command sandbox, never with the host executor", () => {
    const environment = read("../../src/engines/sandbox_agent/environment.ts");
    const inRunner = environment.indexOf("if (home && plan.harnessInRunner) {");
    const elseBranch = environment.indexOf("} else if (home) {", inRunner);
    assert.ok(inRunner > 0 && elseBranch > inRunner, "the inprocess branch of the tools restore moved");
    const branch = environment.slice(inRunner, elseBranch);
    assert.ok(branch.includes(".onFirstCommand("), "inprocess setup no longer runs through the command sandbox");
    assert.ok(!branch.includes("localAgentToolsExec"), "inprocess setup uses the host executor");
  });
});
