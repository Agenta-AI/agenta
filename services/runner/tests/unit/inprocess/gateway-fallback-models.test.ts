/**
 * Pi sends a `fallbacks` request field for a built-in model that lists `allowedFallbackModels`,
 * and the Agenta gateway refuses that field with HTTP 400. A gateway run must not send it.
 *
 * The path from the run request to the provider call is real, as in `retired-models.test.ts`:
 * only the provider's answer is scripted, at `fetch`.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "pi-coding-agent-pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRunnerConfigCache } from "../../../src/config/runner-config.ts";
import { createSessionModelRuntime } from "../../../src/engines/inprocess/pi/pi-session-factory.ts";
import { acquireEnvironment } from "../../../src/engines/sandbox_agent.ts";
import { loadPiBuiltinRegistry } from "../../../src/engines/sandbox_agent/pi-builtin-registry.ts";
import {
  buildPiGatewayOverridePlan,
  serializePiModelsJson,
  type PiModelsJsonPlan,
} from "../../../src/engines/sandbox_agent/pi-model-config.ts";
import type { AgentRunRequest, ModelConnection } from "../../../src/protocol.ts";
import { createHostFixture } from "../../utils/inprocess-host.ts";
import { TEST_CREDENTIALS, TEST_TRANSCRIPT_CREDENTIALS } from "../../utils/local-drive.ts";

const DIRECT: ModelConnection = {
  provider: "anthropic",
  deployment: "direct",
  credentialMode: "env",
  endpoint: { baseUrl: "https://api.anthropic.com" },
  credentials: [{ binding: { kind: "environment", name: "ANTHROPIC_API_KEY" }, value: "test-key", usage: "opaque_http" }],
};

const GATEWAY: ModelConnection = {
  provider: "anthropic",
  deployment: "direct",
  credentialMode: "none",
  endpoint: { baseUrl: "https://gateway.example.test/gateways/llms/standard/anthropic" },
  credentials: [],
  gatewayCredentials: { header: "X-AG-Credentials", value: "ApiKey org-a" },
};

const registry = await loadPiBuiltinRegistry();
const listed = (registry?.models("anthropic") ?? []).filter(
  (model) => (model.compat?.allowedFallbackModels as unknown[] | undefined)?.length,
);

function answer(model: string): Response {
  const usage = { input_tokens: 10, output_tokens: 5 };
  const events = [
    { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, usage } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage },
    { type: "message_stop" },
  ];
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** Run one turn and return the body Pi sent to the provider. */
async function sentBody(model: string, connection: ModelConnection): Promise<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${connection.endpoint!.baseUrl}/v1/messages`)) return new Response("{}", { status: 404 });
    const body = JSON.parse(await request.text());
    bodies.push(body);
    return answer(body.model);
  });
  const fixture = createHostFixture("http://unused.test/v1");
  const acquired = await acquireEnvironment(
    {
      harness: "pi_core",
      sandbox: "inprocess",
      sessionId: "conv-1",
      model,
      modelConnection: connection,
      telemetry: { exporters: { otlp: { headers: { authorization: "ApiKey run" } } } },
      messages: [{ role: "user", content: "hello" }],
    } as AgentRunRequest,
    {
      log: () => {},
      createLocalCwd: () => fixture.cwd,
      signSessionMountCredentials: async (_session, _deps, name) => (name === "pi-sessions" ? TEST_TRANSCRIPT_CREDENTIALS : TEST_CREDENTIALS),
      inRunnerHarness: fixture.runner().harness,
    },
  );
  if (!acquired.ok) throw new Error(acquired.error);
  try {
    await (acquired.env.session as { prompt(p: unknown[]): Promise<unknown> }).prompt([{ type: "text", text: "hello" }]);
  } finally {
    await acquired.env.destroy();
  }
  expect(bodies).toHaveLength(1);
  return bodies[0]!;
}

/** The model as the installed Pi resolves it, with the run's models.json when it has one. */
async function piModel(id: string, plan?: PiModelsJsonPlan) {
  const modelsPath = plan ? join(mkdtempSync(join(tmpdir(), "gateway-fallbacks-")), "models.json") : undefined;
  if (modelsPath) writeFileSync(modelsPath, serializePiModelsJson(plan!));
  const runtime = await createSessionModelRuntime({ credentials: new InMemoryCredentialStore(), modelsPath, modelEnv: {} });
  return runtime.getModel("anthropic", id)!;
}

const gatewayRequest = (over: Partial<AgentRunRequest> = {}) =>
  ({ harness: "pi_core", model: "anthropic/claude-fable-5-2", modelConnection: GATEWAY, ...over }) as AgentRunRequest;

describe("a built-in model with a fallback list", () => {
  beforeEach(() => {
    vi.stubEnv("AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS", "local,inprocess");
    vi.stubEnv("AGENTA_RUNNER_DAYTONA_API_KEY", "test-key");
    resetRunnerConfigCache();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetRunnerConfigCache();
  });

  it("is still in the installed Pi, so the cases below test something", () => {
    expect(listed.map((model) => model.id)).toContain("claude-fable-5-2");
  });

  it.each(listed.flatMap(({ id }) => [`anthropic/${id}`, id]))("%s sends no fallbacks through the gateway", async (model) => {
    const direct = await sentBody(model, DIRECT);
    expect(direct.fallbacks, "Pi no longer sends the field: the override can go").toBeDefined();

    expect(await sentBody(model, GATEWAY)).not.toHaveProperty("fallbacks");
  }, 30_000);

  it.each(listed.map(({ id }) => id))("%s keeps the rest of its definition", async (id) => {
    const builtin = await piModel(id);
    const overridden = await piModel(id, buildPiGatewayOverridePlan(gatewayRequest(), registry!));
    expect(overridden).toEqual({ ...builtin, compat: { ...builtin.compat, allowedFallbackModels: [] } });
  });

  it("plans nothing off the gateway, on another harness, or for a provider without such a model", () => {
    expect(buildPiGatewayOverridePlan(gatewayRequest({ modelConnection: DIRECT }), registry!)).toBeUndefined();
    expect(buildPiGatewayOverridePlan(gatewayRequest({ harness: "claude" }), registry!)).toBeUndefined();
    const openai = { ...GATEWAY, provider: "openai" };
    expect(buildPiGatewayOverridePlan(gatewayRequest({ modelConnection: openai }), registry!)).toBeUndefined();
  });
});
