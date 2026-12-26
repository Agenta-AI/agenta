/**
 * An agent saved on a model the installed Pi no longer lists still runs in process.
 *
 * The whole path is real: `acquireEnvironment` plans the registration and writes the run's
 * models.json, the in-process host reads it, `setModel` selects the model and Pi calls the
 * provider. Only the provider's answer is scripted, at `fetch`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRunnerConfigCache } from "../../../src/config/runner-config.ts";
import { acquireEnvironment } from "../../../src/engines/sandbox_agent.ts";
import { loadPiBuiltinRegistry } from "../../../src/engines/sandbox_agent/pi-builtin-registry.ts";
import type { AgentRunRequest, ModelConnection } from "../../../src/protocol.ts";
import { capture, createHostFixture } from "../../utils/inprocess-host.ts";
import { TEST_CREDENTIALS, TEST_TRANSCRIPT_CREDENTIALS } from "../../utils/local-drive.ts";

const DIRECT_KEY = "test-key";
const GATEWAY_CREDENTIAL = "ApiKey org-a";

const direct = (provider: string, baseUrl: string, name: string): ModelConnection => ({
  provider,
  deployment: "direct",
  credentialMode: "env",
  endpoint: { baseUrl },
  credentials: [{ binding: { kind: "environment", name }, value: DIRECT_KEY, usage: "opaque_http" }],
});

/** A provider key behind the LLM gateway, as the SDK sends it. */
const gateway = (provider: string, route: string): ModelConnection => ({
  provider,
  deployment: "direct",
  credentialMode: "none",
  endpoint: { baseUrl: `https://gateway.example.test/gateways/llms/standard/${route}` },
  credentials: [],
  gatewayCredentials: { header: "X-AG-Credentials", value: GATEWAY_CREDENTIAL },
});

const ANTHROPIC = { model: "anthropic/claude-sonnet-4-5", selected: "anthropic/claude-sonnet-4-5", path: "/v1/messages" };
const OPENAI = { model: "openai/gpt-5-mini", selected: "openai/gpt-5-mini", path: "/responses" };
const GOOGLE = {
  model: "gemini/gemini-3.1-flash-lite-preview",
  selected: "google/gemini-3.1-flash-lite-preview",
  path: "/models/gemini-3.1-flash-lite-preview:streamGenerateContent",
};

/** `auth` is the header that must carry the run's credential. */
const CASES = [
  { route: "Anthropic direct", ...ANTHROPIC, connection: direct("anthropic", "https://api.anthropic.com", "ANTHROPIC_API_KEY"), auth: ["x-api-key", DIRECT_KEY] },
  { route: "OpenAI direct", ...OPENAI, connection: direct("openai", "https://api.openai.com/v1", "OPENAI_API_KEY"), auth: ["authorization", `Bearer ${DIRECT_KEY}`] },
  { route: "Google direct", ...GOOGLE, connection: direct("gemini", "https://generativelanguage.googleapis.com/v1beta", "GEMINI_API_KEY"), auth: ["x-goog-api-key", DIRECT_KEY] },
  { route: "Anthropic gateway", ...ANTHROPIC, connection: gateway("anthropic", "anthropic"), auth: ["x-ag-credentials", GATEWAY_CREDENTIAL] },
  { route: "OpenAI gateway", ...OPENAI, connection: gateway("openai", "openai/v1"), auth: ["x-ag-credentials", GATEWAY_CREDENTIAL] },
  { route: "Google gateway", ...GOOGLE, connection: gateway("gemini", "gemini/v1beta"), auth: ["x-ag-credentials", GATEWAY_CREDENTIAL] },
];

/** One streamed answer, "still here", in the format of the endpoint that was called. */
function answer(url: string, model: string): Response {
  const sse = (events: Array<Record<string, unknown>>) =>
    events.map((e) => `${e.type ? `event: ${e.type}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join("");
  const text = "still here";
  let body: string;
  if (url.includes("/messages")) {
    const usage = { input_tokens: 10, output_tokens: 5 };
    body = sse([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, usage } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage },
      { type: "message_stop" },
    ]);
  } else if (url.includes("/responses")) {
    const item = { id: "item_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
    const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
    body = sse([
      { type: "response.created", response: { id: "resp_1", model, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
      { type: "response.content_part.added", output_index: 0, content_index: 0, item_id: item.id, part: { type: "output_text", text: "", annotations: [] } },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: item.id, delta: text },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id: "resp_1", model, status: "completed", output: [item], usage } },
    ]);
  } else {
    body = sse([
      {
        candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      },
    ]);
  }
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("a retired model on an in-process run", () => {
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

  it.each(CASES)("$route: $model is selected and called", async ({ model, selected, path, connection, auth }) => {
    const [pi, modelId] = selected.split("/") as [string, string];
    const url = `${connection.endpoint!.baseUrl}${path}`;
    const registry = await loadPiBuiltinRegistry();
    expect(registry?.models(pi).some((m) => m.id === modelId), "Pi lists this model again: pick a retired one").toBe(false);

    const calls: Array<{ url: string; headers: Headers; body: string }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.startsWith(url)) return new Response("{}", { status: 404 });
      calls.push({ url: request.url, headers: request.headers, body: await request.text() });
      return answer(request.url, modelId);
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
      expect(acquired.env.model).toBe(selected);
      const session = acquired.env.session as Parameters<typeof capture>[0];
      const turn = capture(session);
      expect(await session.prompt([{ type: "text", text: "hello" }])).toEqual({ stopReason: "end_turn" });
      expect(turn.text()).toContain("still here");
      expect(calls).toHaveLength(1);
      expect(`${calls[0]!.url} ${calls[0]!.body}`).toContain(modelId);
      expect(calls[0]!.headers.get(auth[0]!)).toBe(auth[1]);
    } finally {
      await acquired.env.destroy();
    }
  }, 30_000);
});
