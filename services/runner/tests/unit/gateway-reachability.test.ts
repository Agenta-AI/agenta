/**
 * A Daytona run checks that its sandbox reaches the model gateway before the harness starts:
 * a loopback address is refused while the run is planned (`run-plan.ts`), and any other address
 * gets one request from inside the sandbox (`gateway-reachability.ts`).
 *
 * Run: pnpm exec vitest run tests/unit/gateway-reachability.test.ts
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "vitest";

import { resetRunnerConfigCache } from "../../src/config/runner-config.ts";
import {
  acquireEnvironment,
  type SandboxAgentDeps,
} from "../../src/engines/sandbox_agent.ts";
import { AcquireAbortedError } from "../../src/environment/acquire-abort.ts";
import { classifyRunError } from "../../src/engines/sandbox_agent/errors.ts";
import {
  assertSandboxReachesGateway,
  gatewayReachabilityArgs,
} from "../../src/engines/sandbox_agent/gateway-reachability.ts";
import { buildRunPlan } from "../../src/engines/sandbox_agent/run-plan.ts";
import type { AgentRunRequest, ModelConnection } from "../../src/protocol.ts";

const ROUTE = "/api/gateways/llms/standard/openai/v1";

function gatewayRun(sandbox: string, baseUrl: string): AgentRunRequest {
  const modelConnection: ModelConnection = {
    provider: "openai",
    deployment: "direct",
    credentialMode: "none",
    credentials: [],
    endpoint: { baseUrl },
    gatewayCredentials: { header: "X-AG-Credentials", value: "Secret run" },
  };
  return {
    harness: "pi_core",
    sandbox,
    messages: [{ role: "user", content: "hello" }],
    modelConnection,
  } as AgentRunRequest;
}

function message(origin: string): string {
  return `The sandbox cannot reach the Agenta API at ${origin}. Set AGENTA_API_URL to an address that the sandbox can reach.`;
}

const saved = { ...process.env };
beforeEach(() => {
  process.env.AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS = "local,daytona";
  process.env.AGENTA_RUNNER_DAYTONA_API_KEY = "test-key";
  delete process.env.AGENTA_API_URL;
  delete process.env.AGENTA_API_INTERNAL_URL;
  resetRunnerConfigCache();
});
afterEach(() => {
  process.env = { ...saved };
  resetRunnerConfigCache();
});

describe("a Daytona run with a loopback gateway address", () => {
  for (const origin of [
    "http://localhost",
    "http://127.0.0.1:8080",
    "http://[::1]",
    "http://host.docker.internal",
  ]) {
    it(`is refused before a sandbox exists: ${origin}`, () => {
      let cwdCreated = false;
      const result = buildRunPlan(gatewayRun("daytona", `${origin}${ROUTE}`), {
        createDaytonaCwd: () => {
          cwdCreated = true;
          return "/sandbox/cwd";
        },
      });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.error, message(origin));
      assert.equal(result.errorCode, "sandbox_unreachable_gateway");
      assert.equal(cwdCreated, false);
    });
  }

  it("is not refused on the local sandbox", () => {
    const result = buildRunPlan(gatewayRun("local", `http://localhost${ROUTE}`), {
      createLocalCwd: () => "/tmp/cwd",
    });
    assert.equal(result.ok, true);
  });

  it("is not refused for a public address", () => {
    const result = buildRunPlan(
      gatewayRun("daytona", `https://agenta.example.com${ROUTE}`),
      { createDaytonaCwd: () => "/sandbox/cwd" },
    );
    assert.equal(result.ok, true);
  });
});

describe("the in-sandbox reachability request", () => {
  const URL_ = `https://agenta.example.com${ROUTE}`;

  function sandbox(answer: () => Promise<{ exitCode?: number; stdout: string }>) {
    const calls: { command: string; args?: string[] }[] = [];
    return {
      calls,
      runProcess: (request: { command: string; args?: string[] }) => {
        calls.push(request);
        return answer();
      },
    };
  }

  it("passes on any HTTP status, whatever API version answers the unauthenticated GET", async () => {
    // Mixed versions: an older or newer API may answer 401, 404 or 405 on this route.
    for (const status of ["200", "401", "404", "405", "502"]) {
      const fake = sandbox(async () => ({ exitCode: 0, stdout: status }));
      await assertSandboxReachesGateway({ sandbox: fake, url: URL_, log: () => {} });
    }
  });

  it("fails with the operator's message when no answer came", async () => {
    const fake = sandbox(async () => ({ exitCode: 6, stdout: "000" }));
    const error = await assertSandboxReachesGateway({
      sandbox: fake,
      url: URL_,
      log: () => {},
    }).then(
      () => undefined,
      (err: unknown) => err,
    );
    assert.ok(error instanceof Error);
    const classified = classifyRunError(error, "pi_core");
    assert.equal(classified.code, "sandbox_unreachable_gateway");
    assert.equal(classified.message, message("https://agenta.example.com"));
  });

  it("asks curl for one request, 10 seconds, no redirects, no shell", async () => {
    const fake = sandbox(async () => ({ exitCode: 0, stdout: "401" }));
    await assertSandboxReachesGateway({ sandbox: fake, url: URL_, log: () => {} });
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].command, "curl");
    assert.deepEqual(fake.calls[0].args, gatewayReachabilityArgs(URL_));
    assert.deepEqual(gatewayReachabilityArgs(URL_), [
      "-s",
      "-o",
      "/dev/null",
      "-m",
      "10",
      "-w",
      "%{http_code}",
      URL_,
    ]);
    assert.ok(!gatewayReachabilityArgs(URL_).includes("-L"));
  });

  it("proceeds when it cannot judge: the exec channel failed or the output is unreadable", async () => {
    const thrown = sandbox(async () => {
      throw new Error("daemon hiccup");
    });
    await assertSandboxReachesGateway({ sandbox: thrown, url: URL_, log: () => {} });
    const unreadable = sandbox(async () => ({ exitCode: 127, stdout: "" }));
    await assertSandboxReachesGateway({ sandbox: unreadable, url: URL_, log: () => {} });
  });

  it("stops at once when the run is stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    const fake = sandbox(async () => ({ exitCode: 0, stdout: "401" }));
    await assert.rejects(
      assertSandboxReachesGateway({
        sandbox: fake,
        url: URL_,
        signal: controller.signal,
        log: () => {},
      }),
      AcquireAbortedError,
    );
  });
});

describe("acquire on a fresh Daytona sandbox", () => {
  function fixture(curlStdout: string) {
    const calls: string[] = [];
    const deps: SandboxAgentDeps = {
      log: () => {},
      createDaytonaCwd: (durable?: string) => durable ?? "/home/sandbox/agenta-fake-cwd",
      resolveSkillDirs: () => ({ skills: [], dropped: [], cleanup: () => {} }),
      buildDaemonEnv: () => ({}),
      resolveDaemonBinary: () => "/bin/sandbox-agent",
      signSessionMountCredentials: (async () => null) as never,
      signAgentMountCredentials: (async () => null) as never,
      readStoredSandboxPointer: (async () => undefined) as never,
      buildSandboxProvider: (() => ({ name: "daytona" })) as never,
      createPersist: () => ({}) as never,
      startSandboxAgent: (async () => ({
        sandboxId: "daytona/sandbox-1",
        async runProcess(request: { command: string }) {
          calls.push(`run:${request.command}`);
          return { exitCode: curlStdout === "000" ? 6 : 0, stdout: curlStdout };
        },
        async createSession() {
          calls.push("createSession");
          return {
            id: "session-1",
            agentSessionId: "agent-1",
            onEvent() {},
            onPermissionRequest() {},
          };
        },
        async destroySession() {},
        async destroySandbox() {
          calls.push("destroySandbox");
        },
        async dispose() {},
      })) as never,
      prepareWorkspace: (async () => ({ cleanup: async () => {} })) as never,
      prepareDaytonaPiAssets: (async () => true) as never,
      discoverTunnelEndpoint: (async () => null) as never,
      probeCapabilities: (async () => {
        calls.push("probeCapabilities");
        return {
          source: "probed",
          capabilities: { mcpTools: true, toolCalls: true, usage: true, streamingDeltas: true },
        };
      }) as never,
      applyModel: (async (_session: unknown, model: string | undefined) =>
        model ?? "resolved-model") as never,
      startToolRelay: (() => ({ stop: async () => {} })) as never,
      localRelayHost: (() => "local-relay-host") as never,
      sandboxRelayHost: (() => "sandbox-relay-host") as never,
    };
    return { deps, calls };
  }

  const request = {
    ...gatewayRun("daytona", `https://agenta.example.com${ROUTE}`),
    harness: "claude",
    sessionId: "sess-1",
    streamId: "stream-1",
    telemetry: { exporters: { otlp: { headers: { authorization: "ApiKey abc" } } } },
  } as AgentRunRequest;

  it("stops before the harness starts when the sandbox gets no answer", async () => {
    process.env.AGENTA_RUNNER_DAYTONA_OPAQUE_SECRETS = "off";
    const { deps, calls } = fixture("000");
    const emitted: Array<Record<string, unknown>> = [];

    const result = await acquireEnvironment(request, deps, undefined, undefined, (event) =>
      emitted.push(event as Record<string, unknown>),
    );

    assert.equal(result.ok, false);
    assert.equal((result as { error: string }).error, message("https://agenta.example.com"));
    assert.deepEqual(
      emitted.filter((event) => event.type === "error"),
      [
        {
          type: "error",
          message: message("https://agenta.example.com"),
          code: "sandbox_unreachable_gateway",
        },
      ],
    );
    assert.ok(calls.includes("run:curl"));
    assert.ok(!calls.includes("probeCapabilities"), "the harness must not start");
    assert.ok(!calls.includes("createSession"), "the harness must not start");
  });

  it("continues when the sandbox gets any HTTP answer", async () => {
    process.env.AGENTA_RUNNER_DAYTONA_OPAQUE_SECRETS = "off";
    const { deps, calls } = fixture("401");

    const result = await acquireEnvironment(request, deps);

    assert.ok(calls.includes("run:curl"));
    assert.ok(calls.includes("createSession"), `acquire failed: ${(result as any).error}`);
    if (result.ok) await result.env.destroy({ reason: "failed-turn" });
  });
});
