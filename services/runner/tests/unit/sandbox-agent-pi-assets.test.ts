/**
 * Unit tests for sandbox-agent Pi asset preparation.
 *
 * Run: pnpm test (or: pnpm exec vitest run tests/unit/sandbox-agent-pi-assets.test.ts)
 */
import { afterEach, describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { AgentRunRequest } from "../../src/protocol.ts";
import { PI_MODEL_PROVIDER_OVERRIDE_ENV } from "../../src/extensions/model-provider-override.ts";
import { isOwnMcpGateway } from "../../src/tools/mcp-egress.ts";
import { PI_GATEWAY_MCP_SERVERS_ENV } from "../../src/extensions/pi-mcp.ts";
import { buildPiModelConfigPlan } from "../../src/engines/sandbox_agent/pi-model-config.ts";
import {
  buildPiExtensionEnv,
  configurePiSkillSnapshot,
  LOCAL_PI_SKILL_SNAPSHOT_TTL_MS,
  localPiSkillSnapshotRoot,
  GATEWAY_PI_RETRY,
  configurePiSessionWorkspace,
  materializeDaytonaPiSkillSnapshot,
  materializeLocalPiSkillSnapshot,
  PI_SKILL_SNAPSHOT_MARKER,
  PI_TOOL_SPECS_UNAVAILABLE_MESSAGE,
  piSessionWorkspaceDir,
  piToolSpecsFilePath,
  prepareLocalAgentDir,
  prepareLocalPiAssets,
  resolvePiSkillSnapshot,
  resolvePiToolSpecsDelivery,
  uploadDirToSandbox,
  uploadRunnerPiSettingsToSandbox,
  uploadPiToolSpecsToSandbox,
  uploadSystemPromptToSandbox,
  writePiModelsConfigLocal,
  writePiToolSpecsFileLocal,
  withRunnerPiSettings,
  writeSystemPromptLocal,
} from "../../src/engines/sandbox_agent/pi-assets.ts";
import { PUBLIC_SPECS_FILE_ENV } from "../../src/tools/tool-mcp-env.ts";
import {
  PI_BUILTIN_PROVIDER_HOSTS,
  piBuiltinServesBaseUrl,
  type PiModelConfigPlan,
} from "../../src/engines/sandbox_agent/pi-model-config.ts";
import { loadPiBuiltinRegistry } from "../../src/engines/sandbox_agent/pi-builtin-registry.ts";
import { InMemoryCredentialStore } from "pi-coding-agent-pi-ai";
import { createAgentaExtension } from "../../src/extensions/agenta.ts";
import { daytonaEnvVars } from "../../src/engines/sandbox_agent/daytona.ts";
import type { RunPlan } from "../../src/engines/sandbox_agent/run-plan.ts";
import { buildRuntimeEnvironment } from "../../src/environment/runtime-lifecycle.ts";
import { ExtensionUiChannel } from "../../src/engines/inprocess/pi/extension-ui-channel.ts";
import { openPiSession } from "../../src/engines/inprocess/pi/pi-session-factory.ts";

const MODEL_CONFIG_PLAN: PiModelConfigPlan = {
  providerId: "my-ollama",
  providerFamily: "openai",
  api: "openai-completions",
  baseUrl: "https://example.test/v1",
  apiKey: "$OPENAI_API_KEY",
  apiKeyEnv: "OPENAI_API_KEY",
  models: [{ id: "qwen2.5-coder:7b" }],
};

describe("Pi session workspace", () => {
  it("uses one stable transcript directory inside the conversation cwd", () => {
    assert.equal(
      piSessionWorkspaceDir("/work/session-1"),
      "/work/session-1/agents/sessions/pi",
    );

    const env: Record<string, string> = {};
    const sessionDir = configurePiSessionWorkspace(
      { isPi: true, workspace: { cwd: "/work/session-1" } },
      env,
    );

    assert.equal(sessionDir, "/work/session-1/agents/sessions/pi");
    assert.equal(
      env.PI_CODING_AGENT_SESSION_DIR,
      "/work/session-1/agents/sessions/pi",
    );
  });

  it("does not add Pi configuration to another harness", () => {
    const env: Record<string, string> = {};

    assert.equal(
      configurePiSessionWorkspace(
        { isPi: false, workspace: { cwd: "/work/session-1" } },
        env,
      ),
      undefined,
    );
    assert.equal(env.PI_CODING_AGENT_SESSION_DIR, undefined);
  });
});

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("buildPiExtensionEnv", () => {
  it("recognizes the same gateways in a separate Pi environment without runner secrets", () => {
    const route = "/gateways/mcps/custom/mock";
    const urls = [
      "https://localhost:8443/api" + route,
      "https://host.docker.internal:8443/api" + route,
      "http://api:8000" + route,
      "https://localhost:8443/other" + route,
    ];
    const original = process.env;
    try {
      process.env = {
        AGENTA_API_URL: "https://user:secret@localhost:8443/api/?token=secret#secret",
        AGENTA_API_INTERNAL_URL: "http://api:8000/",
        AGENTA_API_KEY: "runner-secret",
      };
      assert.deepEqual(urls.map(isOwnMcpGateway), [true, true, true, false]);
      const sandbox = buildPiExtensionEnv({
        mcpServers: [
          {
            name: "mock",
            connection: {
              type: "http",
              url: urls[0],
              credentials: [
                {
                  binding: { kind: "header", name: "X-AG-Credentials" },
                  value: "short-lived-gateway-token",
                  usage: "opaque_http",
                },
              ],
            },
            policy: { tools: { mode: "all" } },
          },
        ],
      } as AgentRunRequest);
      assert.equal(JSON.stringify(sandbox).includes("secret"), false);
      process.env = sandbox;
      assert.deepEqual(urls.map(isOwnMcpGateway), [true, true, true, false]);
    } finally {
      process.env = original;
    }
  });

  it("renders only the gateway route and short-lived gateway credential for Pi MCP", () => {
    const env = buildPiExtensionEnv({
      mcpServers: [
        {
          name: "mock",
          connection: {
            type: "http",
            url: "https://api.example.test/gateways/mcps/custom/mock",
            headers: { "X-Agenta-Mock-Profile": "mcp-custom-mock" },
            credentials: [
              {
                binding: { kind: "header", name: "X-AG-Credentials" },
                value: "short-lived-gateway-token",
                usage: "opaque_http",
              },
            ],
          },
          policy: { tools: { mode: "all" } },
        },
      ],
    } as AgentRunRequest);
    const rendered = env[PI_GATEWAY_MCP_SERVERS_ENV] ?? "";
    assert.deepEqual(JSON.parse(rendered), {
      version: 1,
      servers: [
        {
          name: "mock",
          url: "https://api.example.test/gateways/mcps/custom/mock",
          headers: {
            "X-Agenta-Mock-Profile": "mcp-custom-mock",
            "X-AG-Credentials": "short-lived-gateway-token",
          },
          policy: { tools: { mode: "all" } },
        },
      ],
    });
    assert.equal(rendered.includes("upstream-secret"), false);
    assert.equal(rendered.includes("mock-mcp-gateway"), false);
  });

  it("names Pi's own provider for an Agenta key Pi spells differently", () => {
    const env = buildPiExtensionEnv({
      modelConnection: {
        provider: "together_ai",
        endpoint: {
          baseUrl:
            "https://gw.example.test/api/gateways/llms/standard/together_ai/v1",
        },
        credentialMode: "none",
      },
    } as AgentRunRequest);

    assert.equal(
      JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]).provider,
      "together",
    );
  });

  describe("a direct Gemini connection", () => {
    const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
    const GEMINI_PROXY_BASE = "https://proxy.example.test/gemini";
    const gemini = (baseUrl: string) =>
      ({
        modelConnection: {
          provider: "gemini",
          deployment: "direct",
          endpoint: { baseUrl },
          credentialMode: "env",
          credentials: [],
        },
      }) as unknown as AgentRunRequest;

    it("overrides Pi's google provider with the base URL as written", () => {
      // Pi's Gemini models and GEMINI_API_KEY belong to its provider `google`; an override
      // named `gemini` reaches no Pi provider and the endpoint is ignored.
      for (const baseUrl of [
        "https://proxy.example.test/gemini",
        "https://proxy.example.test",
      ]) {
        const env = buildPiExtensionEnv(gemini(baseUrl));
        assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
          provider: "google",
          baseUrl,
        });
      }
    });

    /** A Pi run with only the fields `buildRuntimeEnvironment` reads. */
    const piPlan = (isDaytona: boolean): RunPlan =>
      ({
        acpAgent: "pi",
        isPi: true,
        isDaytona,
        driveOnRunner: !isDaytona,
        sandboxId: isDaytona ? "daytona" : "local",
        workspace: {
          cwd: "/workspace",
          relayDir: "/tmp/relay",
          telemetryDir: "/tmp/telemetry",
          toolMcpDir: "/tmp/toolmcp",
          skillDirs: [],
          skillsDropped: [],
          skillsCleanup: () => {},
          sourcePiAgentDir: "/tmp/pi",
        },
        tools: { builtinGatingActive: false, toolSpecs: [] },
        credentials: {
          modelEnvironment: {},
          sandboxEnvironment: {},
          harnessApiKeyVar: "GEMINI_API_KEY",
          hasApiKey: true,
          credentialMode: "env",
        },
      }) as unknown as RunPlan;

    it("puts the override in the environment a local and a Daytona Pi process start with", () => {
      for (const isDaytona of [false, true]) {
        const plan = piPlan(isDaytona);
        const runtime = buildRuntimeEnvironment({
          plan,
          request: gemini(GEMINI_PROXY_BASE),
          piSkillSnapshot: undefined,
          log: (() => {}) as never,
          deps: { buildDaemonEnv: (() => ({})) as never },
        });
        // A local Pi inherits the daemon env; a Daytona sandbox's daemon env is built from
        // `piExtEnv` and the model environment.
        const processEnv = isDaytona
          ? daytonaEnvVars(runtime.piExtEnv, plan.credentials.modelEnvironment)
          : runtime.env;
        // The Agenta extension inside that process registers the override with Pi.
        const registered: Array<{ name: string; config: unknown }> = [];
        createAgentaExtension(processEnv)({
          registerProvider: (name: string, config: unknown) =>
            registered.push({ name, config }),
          registerTool: () => {},
          on: () => {},
        } as never);

        assert.deepEqual(registered, [
          { name: "google", config: { baseUrl: GEMINI_PROXY_BASE } },
        ]);
      }
    });

    it("makes an in-process Pi session call Gemini under the given base URL", async () => {
      for (const baseUrl of [
        DEFAULT_GEMINI_BASE,
        "https://proxy.example.test/gemini",
      ]) {
        const cwd = tempDir("pi-gemini-inprocess-");
        const opened = await openPiSession({
          cwd,
          sessionDir: join(cwd, "sessions"),
          skillDir: undefined,
          modelsPath: undefined,
          modelEnv: { GEMINI_API_KEY: "not-a-real-gemini-key" },
          credentials: new InMemoryCredentialStore(),
          systemPrompt: undefined,
          appendSystemPrompt: undefined,
          tools: [],
          extensionEnv: buildPiExtensionEnv(gemini(baseUrl)),
          uiContext: new ExtensionUiChannel(),
          log: () => {},
        });
        const requested: string[] = [];
        vi.stubGlobal("fetch", async (input: string | URL | Request) => {
          requested.push(
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url,
          );
          return new Response(
            JSON.stringify({ error: { code: 400, message: "stub" } }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        });
        try {
          const model = opened.runtime.getModel("google", "gemini-2.5-flash");
          assert.ok(model, "Pi's google provider lists gemini-2.5-flash");
          await opened.runtime.complete(
            model,
            {
              messages: [
                { role: "user", content: "hi", timestamp: Date.now() },
              ],
            },
            { maxRetries: 0 } as never,
          );

          assert.ok(requested.length > 0, "Pi sent a request");
          for (const url of requested) {
            assert.ok(
              url.startsWith(`${baseUrl}/models/${model.id}:`),
              `${url} is not under ${baseUrl}/models/`,
            );
          }
        } finally {
          vi.unstubAllGlobals();
          opened.session.dispose();
          await opened.cleanup();
        }
      }
    });
  });

  describe("a Mistral connection", () => {
    const mistral = (baseUrl: string) =>
      ({
        modelConnection: {
          provider: "mistral",
          deployment: "direct",
          endpoint: { baseUrl },
          credentialMode: "env",
          credentials: [],
        },
      }) as unknown as AgentRunRequest;

    it("gives Pi the unversioned base its Mistral client appends v1 to", () => {
      for (const [baseUrl, expected] of [
        ["https://proxy.example.test/mistral/v1", "https://proxy.example.test/mistral"],
        ["https://proxy.example.test/mistral/v1/", "https://proxy.example.test/mistral"],
        [
          "https://gw.example.test/api/gateways/llms/standard/mistral",
          "https://gw.example.test/api/gateways/llms/standard/mistral",
        ],
      ]) {
        const env = buildPiExtensionEnv(mistral(baseUrl));
        assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
          provider: "mistral",
          baseUrl: expected,
        });
      }
    });

    it("makes an in-process Pi session call Mistral's chat completions route", async () => {
      const cwd = tempDir("pi-mistral-inprocess-");
      const opened = await openPiSession({
        cwd,
        sessionDir: join(cwd, "sessions"),
        skillDir: undefined,
        modelsPath: undefined,
        modelEnv: { MISTRAL_API_KEY: "not-a-real-mistral-key" },
        credentials: new InMemoryCredentialStore(),
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
        tools: [],
        extensionEnv: buildPiExtensionEnv(mistral("https://api.mistral.ai/v1")),
        uiContext: new ExtensionUiChannel(),
        log: () => {},
      });
      const requested: string[] = [];
      vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        requested.push(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        return new Response(JSON.stringify({ message: "stub" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      });
      try {
        const model = opened.runtime.getModel("mistral", "mistral-small-latest");
        assert.ok(model, "Pi's mistral provider lists mistral-small-latest");
        await opened.runtime.complete(
          model,
          { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
          { maxRetries: 0 } as never,
        );

        assert.ok(requested.length > 0, "Pi sent a request");
        for (const url of requested) {
          assert.equal(url, "https://api.mistral.ai/v1/chat/completions");
        }
      } finally {
        vi.unstubAllGlobals();
        opened.session.dispose();
        await opened.cleanup();
      }
    });
  });

  describe("a route to the provider's own host", () => {
    const direct = (provider: string, baseUrl: string) =>
      ({
        modelConnection: {
          provider,
          deployment: "direct",
          endpoint: { baseUrl },
          credentialMode: "env",
          credentials: [],
        },
      }) as unknown as AgentRunRequest;

    /** The URLs an in-process Pi session requests for one completion under `extensionEnv`. */
    async function requestedUrls(
      extensionEnv: Record<string, string>,
      modelEnv: Record<string, string>,
      piProvider: string,
      modelId: string,
    ): Promise<string[]> {
      const cwd = tempDir("pi-direct-host-inprocess-");
      const opened = await openPiSession({
        cwd,
        sessionDir: join(cwd, "sessions"),
        skillDir: undefined,
        modelsPath: undefined,
        modelEnv,
        credentials: new InMemoryCredentialStore(),
        systemPrompt: undefined,
        appendSystemPrompt: undefined,
        tools: [],
        extensionEnv,
        uiContext: new ExtensionUiChannel(),
        log: () => {},
      });
      const requested: string[] = [];
      vi.stubGlobal("fetch", async (input: string | URL | Request) => {
        requested.push(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        );
        return new Response(JSON.stringify({ error: { message: "stub" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      });
      try {
        const model = opened.runtime.getModel(piProvider, modelId);
        assert.ok(model, `Pi's ${piProvider} provider lists ${modelId}`);
        await opened.runtime.complete(
          model,
          { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] },
          { maxRetries: 0 } as never,
        );
      } finally {
        vi.unstubAllGlobals();
        opened.session.dispose();
        await opened.cleanup();
      }
      assert.ok(requested.length > 0, "Pi sent a request");
      return requested.map((url) => url.replace(/\?.*$/, ""));
    }

    it("sends no override when the base is on the host Pi's provider already calls", () => {
      for (const [provider, baseUrl] of [
        ["minimax", "https://api.minimax.io/v1"],
        ["openrouter", "https://openrouter.ai/api/v1"],
        ["mistral", "https://api.mistral.ai/v1"],
        ["openai", "https://api.openai.com/v1"],
        ["anthropic", "https://api.anthropic.com"],
        ["gemini", "https://generativelanguage.googleapis.com/v1beta"],
      ]) {
        const env = buildPiExtensionEnv(direct(provider, baseUrl));
        assert.equal(env[PI_MODEL_PROVIDER_OVERRIDE_ENV], undefined, provider);
      }
    });

    it("keeps the override for another port on the provider's host", () => {
      const env = buildPiExtensionEnv(direct("openai", "https://api.openai.com:8443/v1"));
      assert.equal(
        JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]).baseUrl,
        "https://api.openai.com:8443/v1",
      );
    });

    it("keeps the override for Together, whose resolved host is not the one Pi calls", () => {
      const env = buildPiExtensionEnv(direct("together_ai", "https://api.together.xyz/v1"));
      assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
        provider: "together",
        baseUrl: "https://api.together.xyz/v1",
      });
    });

    it("keeps the gateway override on a gateway route", () => {
      const request = {
        modelConnection: {
          provider: "openrouter",
          deployment: "direct",
          endpoint: { baseUrl: "https://gw.example.test/api/gateways/llms/standard/openrouter/v1" },
          credentialMode: "none",
          credentials: [],
          gatewayCredentials: { header: "X-AG-Credentials", value: "ApiKey mock" },
        },
      } as unknown as AgentRunRequest;
      assert.deepEqual(JSON.parse(buildPiExtensionEnv(request)[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
        provider: "openrouter",
        baseUrl: "https://gw.example.test/api/gateways/llms/standard/openrouter/v1",
        headers: { "X-AG-Credentials": "ApiKey mock" },
        apiKey: "agenta-gateway",
      });
    });

    it("makes Pi call MiniMax's Anthropic route", async () => {
      const urls = await requestedUrls(
        buildPiExtensionEnv(direct("minimax", "https://api.minimax.io/v1")),
        { MINIMAX_API_KEY: "not-a-real-key" },
        "minimax",
        "MiniMax-M2.7",
      );
      for (const url of urls) assert.equal(url, "https://api.minimax.io/anthropic/v1/messages");
    });

    it("makes Pi call OpenRouter's Anthropic route for a Claude model", async () => {
      const urls = await requestedUrls(
        buildPiExtensionEnv(direct("openrouter", "https://openrouter.ai/api/v1")),
        { OPENROUTER_API_KEY: "not-a-real-key" },
        "openrouter",
        "anthropic/claude-haiku-4.5",
      );
      for (const url of urls) assert.equal(url, "https://openrouter.ai/api/v1/messages");
    });

    it("makes Pi call OpenRouter's chat completions route for an OpenAI-style model", async () => {
      const urls = await requestedUrls(
        buildPiExtensionEnv(direct("openrouter", "https://openrouter.ai/api/v1")),
        { OPENROUTER_API_KEY: "not-a-real-key" },
        "openrouter",
        "openai/gpt-4o-mini",
      );
      for (const url of urls) assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    });

    it("makes Pi call Together on the resolved host", async () => {
      const urls = await requestedUrls(
        buildPiExtensionEnv(direct("together_ai", "https://api.together.xyz/v1")),
        { TOGETHER_API_KEY: "not-a-real-key" },
        "together",
        "zai-org/GLM-5.3",
      );
      for (const url of urls) assert.equal(url, "https://api.together.xyz/v1/chat/completions");
    });

    // The gateway serves these exact paths (`api/.../gateways/llms/proxy.py`): Pi's
    // Anthropic-style client appends `/v1/messages` to the provider's one `/v1` base.
    for (const [provider, modelId, path] of [
      ["openrouter", "anthropic/claude-haiku-4.5", "/v1/v1/messages"],
      ["openrouter", "openai/gpt-4o-mini", "/v1/chat/completions"],
      ["minimax", "MiniMax-M2.7", "/v1/v1/messages"],
    ]) {
      it(`makes Pi call the gateway's ${path} route for ${provider}/${modelId}`, async () => {
        const base = `https://gw.example.test/api/gateways/llms/standard/${provider}`;
        const request = {
          modelConnection: {
            provider,
            deployment: "direct",
            endpoint: { baseUrl: `${base}/v1` },
            credentialMode: "none",
            credentials: [],
            gatewayCredentials: { header: "X-AG-Credentials", value: "ApiKey mock" },
          },
        } as unknown as AgentRunRequest;
        const urls = await requestedUrls(buildPiExtensionEnv(request), {}, provider, modelId);
        for (const url of urls) assert.equal(url, `${base}${path}`);
      });
    }

    it("names the host every built-in model of Pi's providers calls", async () => {
      const registry = await loadPiBuiltinRegistry();
      assert.ok(registry, "Pi's built-in catalog loads");
      for (const provider of Object.keys(PI_BUILTIN_PROVIDER_HOSTS)) {
        const models = registry.models(provider).filter((model) => model.baseUrl);
        assert.ok(models.length > 0, `Pi lists ${provider} models`);
        for (const model of models) {
          assert.ok(
            piBuiltinServesBaseUrl(provider, model.baseUrl as string),
            `${provider}/${model.id} calls ${model.baseUrl}`,
          );
        }
      }
    });
  });

  it("carries only public provider endpoint config for Pi", () => {
    const request = {
      modelConnection: {
        provider: "anthropic",
        deployment: "claude-sonnet-4-5",
        endpoint: {
          baseUrl: "https://proxy.example.test/anthropic",
          headers: { Authorization: "Bearer do-not-expose" },
        },
        credentialMode: "env",
        environment: { PUBLIC_HINT: "not-needed-by-extension" },
        credentials: [
          {
            binding: { kind: "environment", name: "ANTHROPIC_API_KEY" },
            value: "secret-model-key",
            usage: "local_use",
          },
        ],
      },
    } as AgentRunRequest;

    const env = buildPiExtensionEnv(request);

    assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
      provider: "anthropic",
      baseUrl: "https://proxy.example.test/anthropic",
    });
    assert.equal(JSON.stringify(env).includes("do-not-expose"), false);
    assert.equal(JSON.stringify(env).includes("secret-model-key"), false);
    assert.equal(JSON.stringify(env).includes("PUBLIC_HINT"), false);
  });

  it("a direct-deployment gateway connection carries the base URL and X-AG-Credentials (WP13 reopen)", () => {
    // The majority case (a plain provider_key vault connection, deployment "direct") is NOT a
    // named custom-agenta connection, so isPiModelConfigApplicable is false and this extension
    // override is the only place the gateway route can reach Pi. Before this fix the override
    // carried baseUrl alone -- no header, so the gateway would refuse the call for missing
    // credentials with nothing telling the caller why.
    const request = {
      harness: "pi_core",
      modelConnection: {
        provider: "anthropic",
        deployment: "direct",
        endpoint: {
          baseUrl:
            "https://gateway.example.com/gateways/llms/standard/anthropic",
        },
        credentialMode: "none",
        credentials: [],
        gatewayCredentials: {
          header: "X-AG-Credentials",
          value: "ApiKey mock-gateway-credentials",
        },
      },
    } as AgentRunRequest;

    const env = buildPiExtensionEnv(request);

    assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
      provider: "anthropic",
      baseUrl: "https://gateway.example.com/gateways/llms/standard/anthropic",
      headers: { "X-AG-Credentials": "ApiKey mock-gateway-credentials" },
      apiKey: "agenta-gateway",
    });
  });

  describe("a gateway run on a Gemini key", () => {
    const geminiKeyRun = (
      provider: string,
      deployment: string,
      model: string,
      version: string,
    ) =>
      ({
        harness: "pi_core",
        model,
        modelConnection: {
          provider,
          deployment,
          endpoint: {
            baseUrl: `https://gateway.example.com/gateways/llms/standard/gemini/${version}`,
          },
          credentialMode: "none",
          credentials: [],
          gatewayCredentials: {
            header: "X-AG-Credentials",
            value: "ApiKey mock-gateway-credentials",
          },
        },
      }) as AgentRunRequest;

    // `v1beta` from an agent service that knows the native own-key route, `v1` from an older
    // one; the API serves Google's native operation under both.
    for (const version of ["v1beta", "v1"]) {
      it(`points Pi's own google provider at the ${version} route`, () => {
        // Pi keeps its Google client and its catalog facts for the model; no models.json
        // entry replaces them.
        const request = geminiKeyRun(
          "gemini",
          "direct",
          "gemini/gemini-3.5-flash",
          version,
        );

        const env = buildPiExtensionEnv(request);

        assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
          provider: "google",
          baseUrl: `https://gateway.example.com/gateways/llms/standard/gemini/${version}`,
          headers: { "X-AG-Credentials": "ApiKey mock-gateway-credentials" },
          apiKey: "agenta-gateway",
        });
        assert.equal(buildPiModelConfigPlan(request, {}), undefined);
      });
    }

    it("keeps the OpenAI-compatible plan for an older API's openai + custom answer", () => {
      const request = geminiKeyRun(
        "openai",
        "custom",
        "openai/gemini-3.5-flash",
        "v1",
      );

      const plan = buildPiModelConfigPlan(request, {});

      assert.equal(plan?.api, "openai-completions");
      assert.equal(
        plan?.baseUrl,
        "https://gateway.example.com/gateways/llms/standard/gemini/v1",
      );
      assert.deepEqual(plan?.models, [{ id: "gemini-3.5-flash" }]);
    });
  });

  it("a non-gateway direct-deployment connection carries no headers or placeholder key (unchanged)", () => {
    const request = {
      harness: "pi_core",
      modelConnection: {
        provider: "anthropic",
        deployment: "claude-sonnet-4-5",
        endpoint: { baseUrl: "https://proxy.example.test/anthropic" },
        credentialMode: "env",
        credentials: [],
      },
    } as AgentRunRequest;

    const env = buildPiExtensionEnv(request);

    assert.deepEqual(JSON.parse(env[PI_MODEL_PROVIDER_OVERRIDE_ENV]), {
      provider: "anthropic",
      baseUrl: "https://proxy.example.test/anthropic",
    });
  });

  it("rejects malformed provider endpoint overrides", () => {
    const request = (provider: string, baseUrl: string) =>
      ({
        modelConnection: {
          provider,
          deployment: "model",
          endpoint: { baseUrl },
          credentialMode: "none",
          credentials: [],
        },
      }) as AgentRunRequest;

    assert.throws(
      () =>
        buildPiExtensionEnv(
          request("bad/provider", "https://proxy.example.test"),
        ),
      /invalid provider/,
    );
    assert.throws(
      () =>
        buildPiExtensionEnv(request("anthropic", "http://proxy.example.test")),
      /must be HTTPS, or an HTTP Agenta gateway route/,
    );
    assert.throws(
      () =>
        buildPiExtensionEnv(
          request("anthropic", "https://user:pass@proxy.example.test"),
        ),
      /without credentials/,
    );
  });

  it("exposes tracing, usage, and public tool metadata only", () => {
    const request = {
      context: {
        propagation: {
          traceparent:
            "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01",
        },
      },
      telemetry: {
        capture: { content: { enabled: false } },
        exporters: {
          otlp: {
            endpoint: "https://otlp.example.test/v1/traces",
            headers: { authorization: "Bearer trace-token" },
          },
        },
      },
      customTools: [
        {
          name: "safe_tool",
          description: "safe",
          inputSchema: {
            type: "object",
            properties: { x: { type: "string" } },
          },
          callRef: "server-secret-ref",
          contextBindings: {
            "target.workflow_variant_id": "$ctx.workflow.variant.id",
          },
          timeoutMs: 120000,
          env: { SECRET: "do-not-expose" },
          kind: "callback",
        },
        {
          name: "client_only",
          description: "browser fulfilled",
          inputSchema: {
            type: "object",
            properties: { integration: { type: "string" } },
          },
          kind: "client",
          render: { kind: "connect" },
        },
      ],
    } as AgentRunRequest;

    const relayDir = join(tempDir("agenta-pi-specs-"), "relay");
    const env = buildPiExtensionEnv(request, {
      relayDir,
      usageOutPath: "/tmp/usage.json",
      telemetryControlPath: "/tmp/telemetry/current.control.json",
    });
    writePiToolSpecsFileLocal(
      resolvePiToolSpecsDelivery(request.customTools ?? [], relayDir)!,
    );

    assert.equal(
      env.AGENTA_AGENT_TELEMETRY_CONTROL_PATH,
      "/tmp/telemetry/current.control.json",
    );
    assert.equal(env.TRACEPARENT, undefined);
    assert.equal(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, undefined);
    assert.equal(env.OTEL_EXPORTER_OTLP_HEADERS, undefined);
    assert.equal(env.AGENTA_AGENT_CONTENT_CAPTURE_ENABLED, undefined);
    assert.equal(env.AGENTA_AGENT_TOOLS_RELAY_DIR, relayDir);
    assert.equal(env.AGENTA_AGENT_USAGE_CAPTURE_PATH, "/tmp/usage.json");

    // The environment carries only the tool-spec file path.
    assert.equal(env[PUBLIC_SPECS_FILE_ENV], `${relayDir}.tool-specs.json`);
    assert.equal(env.AGENTA_AGENT_TOOLS_PUBLIC_SPECS, undefined);
    const specs = JSON.parse(
      readFileSync(env[PUBLIC_SPECS_FILE_ENV] ?? "", "utf-8"),
    );
    assert.deepEqual(specs, [
      {
        name: "safe_tool",
        description: "safe",
        inputSchema: { type: "object", properties: { x: { type: "string" } } },
        kind: "callback",
        timeoutMs: 120000,
      },
      {
        name: "client_only",
        description: "browser fulfilled",
        inputSchema: {
          type: "object",
          properties: { integration: { type: "string" } },
        },
        kind: "client",
        render: { kind: "connect" },
      },
    ]);
    assert.equal(JSON.stringify(specs).includes("server-secret-ref"), false);
    assert.equal(JSON.stringify(specs).includes("contextBindings"), false);
    assert.equal(JSON.stringify(specs).includes("do-not-expose"), false);
  });

  it("omits trace and tool env when tracing and relay are disabled", () => {
    const env = buildPiExtensionEnv({
      context: {
        propagation: {
          traceparent:
            "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01",
        },
      },
      telemetry: { capture: { content: { enabled: true } } },
      customTools: [{ name: "safe_tool", kind: "callback" }],
    } as AgentRunRequest);

    assert.equal(env.TRACEPARENT, undefined);
    assert.equal(env[PUBLIC_SPECS_FILE_ENV], undefined);
    assert.equal(env.AGENTA_AGENT_TOOLS_RELAY_DIR, undefined);
    assert.equal(env[PI_MODEL_PROVIDER_OVERRIDE_ENV], undefined);
  });

  it("sets builtin gating env WITHOUT a relay dir (the gate rides the ACP dialog plane)", () => {
    const env = buildPiExtensionEnv({} as AgentRunRequest, {
      relayDir: "/tmp/relay",
      builtinGatingActive: true,
    });

    assert.equal(env.AGENTA_AGENT_BUILTIN_GATING, "1");
    assert.equal(env.AGENTA_AGENT_TOOLS_RELAY_DIR, undefined);
    assert.equal(env[PUBLIC_SPECS_FILE_ENV], undefined);
  });

  it("always sets the builtin activation env and never a grant list", () => {
    const gating = buildPiExtensionEnv({} as AgentRunRequest, {
      builtinGatingActive: true,
    });
    const noGating = buildPiExtensionEnv({} as AgentRunRequest, {});

    assert.equal(gating.AGENTA_AGENT_BUILTIN_ACTIVATION, "1");
    assert.equal(noGating.AGENTA_AGENT_BUILTIN_ACTIVATION, "1");
    assert.equal(noGating.AGENTA_AGENT_BUILTIN_GATING, undefined);
    assert.equal(gating.AGENTA_AGENT_BUILTIN_GRANTS, undefined);
    assert.equal(noGating.AGENTA_AGENT_BUILTIN_GRANTS, undefined);
  });

  it("accepts snake_case tool schemas from older Python wire payloads", () => {
    const customTools = [
      {
        name: "request_connection",
        kind: "client",
        input_schema: {
          type: "object",
          required: ["integration"],
          properties: { integration: { type: "string" } },
        },
      },
    ];
    const env = buildPiExtensionEnv(
      { customTools } as unknown as AgentRunRequest,
      { relayDir: "/tmp/relay" },
    );

    assert.equal(env[PUBLIC_SPECS_FILE_ENV], "/tmp/relay.tool-specs.json");
    const specs = JSON.parse(
      resolvePiToolSpecsDelivery(customTools as never, "/tmp/relay")!.contents,
    );
    assert.deepEqual(specs[0].inputSchema, {
      type: "object",
      required: ["integration"],
      properties: { integration: { type: "string" } },
    });
  });

  describe("hop-1 response-watch kill switch forwarding", () => {
    const FLAG = "AGENTA_AGENT_TOOLS_RELAY_RESPONSE_WATCH_ENABLED";
    const previous = process.env[FLAG];
    const relayRequest = {
      customTools: [{ name: "safe_tool", kind: "callback" }],
    } as AgentRunRequest;

    afterEach(() => {
      if (previous === undefined) delete process.env[FLAG];
      else process.env[FLAG] = previous;
    });

    it("forwards the flag verbatim into the sandbox env when the operator set it", () => {
      process.env[FLAG] = "false";
      const env = buildPiExtensionEnv(relayRequest, {
        relayDir: "/tmp/relay",
      });
      assert.equal(env[FLAG], "false");
    });

    it("omits the flag when the operator did not set it (writer defaults to true)", () => {
      delete process.env[FLAG];
      const env = buildPiExtensionEnv(relayRequest, {
        relayDir: "/tmp/relay",
      });
      assert.equal(env[FLAG], undefined);
    });
  });

  it("never leaks the bearer into env when no auth file path is given", () => {
    const env = buildPiExtensionEnv({
      telemetry: {
        exporters: {
          otlp: {
            endpoint: "https://otlp.example.test/v1/traces",
            headers: { authorization: "Bearer trace-token" },
          },
        },
      },
    } as AgentRunRequest);

    assert.equal(env.AGENTA_AGENT_TELEMETRY_CONTROL_PATH, undefined);
    assert.equal(env.OTEL_EXPORTER_OTLP_HEADERS, undefined);
    assert.equal(JSON.stringify(env).includes("trace-token"), false);
  });
});

/**
 * Tool specs are stored in a file so the environment remains bounded.
 */
const MAX_ARG_STRLEN = 131_072;

/** 44 tools with fat JSON Schemas: the shape that reproduced the failure in production. */
function fatToolSpecs(count = 44) {
  return Array.from({ length: count }, (_, i) => ({
    name: `composio_tool_${i}`,
    description: `Tool ${i}. ${"description text ".repeat(60)}`,
    kind: "callback" as const,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 40 }, (_, f) => [
          `field_${f}`,
          {
            type: "string",
            description: `Field ${f}. ${"schema prose ".repeat(20)}`,
          },
        ]),
      ),
    },
  }));
}

describe("Pi tool specs delivery", () => {
  it("keeps a 300 KB tool set out of the env and round-trips it through the file", () => {
    const relayDir = join(tempDir("agenta-pi-specs-e2big-"), "relay");
    const customTools = fatToolSpecs();
    const request = { customTools } as unknown as AgentRunRequest;

    const env = buildPiExtensionEnv(request, { relayDir });
    const delivery = resolvePiToolSpecsDelivery(customTools as never, relayDir);
    assert.ok(delivery);
    writePiToolSpecsFileLocal(delivery);

    assert.ok(
      Buffer.byteLength(delivery.contents, "utf-8") > 300_000,
      "the fixture must exceed the single-env-string limit several times over",
    );
    for (const [key, value] of Object.entries(env)) {
      assert.ok(
        Buffer.byteLength(value, "utf-8") < MAX_ARG_STRLEN,
        `env ${key} is ${Buffer.byteLength(value, "utf-8")} bytes; execve would fail with E2BIG`,
      );
    }
    assert.equal(env[PUBLIC_SPECS_FILE_ENV], piToolSpecsFilePath(relayDir));
    assert.equal(env.AGENTA_AGENT_TOOLS_PUBLIC_SPECS, undefined);
    assert.deepEqual(
      JSON.parse(readFileSync(env[PUBLIC_SPECS_FILE_ENV] ?? "", "utf-8")),
      JSON.parse(delivery.contents),
    );
    assert.equal(JSON.parse(delivery.contents).length, 44);
  });

  it("puts the file beside the relay dir, which is cleared every turn", () => {
    assert.equal(
      piToolSpecsFilePath("/tmp/agenta/relay/session-1"),
      "/tmp/agenta/relay/session-1.tool-specs.json",
    );
    assert.equal(
      resolvePiToolSpecsDelivery([], "/tmp/relay"),
      undefined,
      "no tools, nothing to deliver",
    );
    assert.equal(
      resolvePiToolSpecsDelivery([{ name: "t" }] as never, undefined),
      undefined,
      "no relay dir means no way to execute a tool, so none is advertised",
    );
  });

  it("fails loud when the file cannot be written, rather than dropping the tools", () => {
    const dir = tempDir("agenta-pi-specs-unwritable-");
    // A FILE where the parent directory must be: mkdir fails with ENOTDIR.
    const blocked = join(dir, "blocker");
    writeFileSync(blocked, "not a directory", "utf-8");
    const delivery = resolvePiToolSpecsDelivery(
      [{ name: "t" }] as never,
      join(blocked, "relay"),
    );
    assert.ok(delivery);

    assert.throws(
      () => writePiToolSpecsFileLocal(delivery),
      (err: Error) => err.message === PI_TOOL_SPECS_UNAVAILABLE_MESSAGE,
    );
  });

  it("uploads the same bytes to the deterministic in-sandbox path on Daytona", async () => {
    const writes: Array<{ path: string; contents: string }> = [];
    const madeDirs: string[] = [];
    const sandbox = {
      mkdirFs: async ({ path }: { path: string }) => {
        madeDirs.push(path);
      },
      writeFsFile: async ({ path }: { path: string }, contents: string) => {
        writes.push({ path, contents });
      },
    };
    const customTools = fatToolSpecs(2);
    const delivery = resolvePiToolSpecsDelivery(
      customTools as never,
      "/home/sandbox/agenta/relay/session-1",
    );
    assert.ok(delivery);

    await uploadPiToolSpecsToSandbox(sandbox, delivery);

    assert.deepEqual(madeDirs, ["/home/sandbox/agenta/relay"]);
    assert.deepEqual(writes, [
      {
        path: "/home/sandbox/agenta/relay/session-1.tool-specs.json",
        contents: delivery.contents,
      },
    ]);
    // The env the sandbox was created with names exactly this path.
    assert.equal(
      buildPiExtensionEnv({ customTools } as unknown as AgentRunRequest, {
        relayDir: "/home/sandbox/agenta/relay/session-1",
      })[PUBLIC_SPECS_FILE_ENV],
      writes[0].path,
    );
  });

  it("fails loud when the sandbox upload fails", async () => {
    const sandbox = {
      mkdirFs: async () => {},
      writeFsFile: async () => {
        throw new Error("sandbox is gone");
      },
    };
    const delivery = resolvePiToolSpecsDelivery(
      [{ name: "t" }] as never,
      "/home/sandbox/agenta/relay/session-1",
    );
    assert.ok(delivery);

    await assert.rejects(
      uploadPiToolSpecsToSandbox(sandbox, delivery),
      (err: Error) => err.message === PI_TOOL_SPECS_UNAVAILABLE_MESSAGE,
    );
  });
});

describe("writeSystemPromptLocal", () => {
  it("writes replacement and append prompt files", () => {
    const dir = tempDir("agenta-pi-prompt-test-");

    writeSystemPromptLocal(dir, "system text", "append text");

    assert.equal(readFileSync(join(dir, "SYSTEM.md"), "utf-8"), "system text");
    assert.equal(
      readFileSync(join(dir, "APPEND_SYSTEM.md"), "utf-8"),
      "append text",
    );
  });
});

describe("prepareLocalAgentDir", () => {
  it("seeds auth/settings without copying skills into the agent dir", () => {
    const source = tempDir("agenta-pi-source-test-");
    writeFileSync(join(source, "auth.json"), '{"token":"x"}', "utf-8");
    writeFileSync(join(source, "settings.json"), '{"model":"gpt"}', "utf-8");

    const { dir: runDir, extensionInstalled } = prepareLocalAgentDir(source);
    dirs.push(runDir);

    assert.notEqual(runDir, source);
    assert.equal(extensionInstalled, true);
    assert.equal(
      readFileSync(join(runDir, "auth.json"), "utf-8"),
      '{"token":"x"}',
    );
    assert.equal(
      readFileSync(join(runDir, "settings.json"), "utf-8"),
      '{"model":"gpt"}',
    );
    assert.equal(existsSync(join(runDir, "skills")), false);
  });

  it("reports failure when the extension cannot be installed (bundle missing)", () => {
    const source = tempDir("agenta-pi-source-nobundle-");
    const previous = process.env.SANDBOX_AGENT_EXTENSION_BUNDLE;
    process.env.SANDBOX_AGENT_EXTENSION_BUNDLE = join(
      tmpdir(),
      "agenta-nonexistent-extension-bundle.js",
    );
    try {
      const { dir: runDir, extensionInstalled } = prepareLocalAgentDir(source);
      dirs.push(runDir);
      assert.equal(extensionInstalled, false);
      assert.equal(existsSync(join(runDir, "extensions", "agenta.js")), false);
    } finally {
      if (previous === undefined)
        delete process.env.SANDBOX_AGENT_EXTENSION_BUNDLE;
      else process.env.SANDBOX_AGENT_EXTENSION_BUNDLE = previous;
    }
  });

  it("with seedCredentials=false, skips the operator's auth.json but keeps settings.json", () => {
    const source = tempDir("agenta-pi-source-nocreds-");
    writeFileSync(join(source, "auth.json"), '{"token":"personal"}', "utf-8");
    writeFileSync(join(source, "settings.json"), '{"model":"gpt"}', "utf-8");

    const { dir: runDir } = prepareLocalAgentDir(source, undefined, {
      seedCredentials: false,
    });
    dirs.push(runDir);

    // The operator's personal login never leaks into a managed custom run's isolated dir...
    assert.equal(existsSync(join(runDir, "auth.json")), false);
    // ...but non-credential settings are still carried.
    assert.equal(
      readFileSync(join(runDir, "settings.json"), "utf-8"),
      '{"model":"gpt"}',
    );
  });
});

describe("writePiModelsConfigLocal", () => {
  it("writes an exact 0600 models.json via an atomic temp-file + rename", () => {
    const dir = tempDir("agenta-pi-models-config-");

    writePiModelsConfigLocal(dir, MODEL_CONFIG_PLAN);

    const path = join(dir, "models.json");
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf-8")), {
      providers: {
        "my-ollama": {
          baseUrl: "https://example.test/v1",
          api: "openai-completions",
          apiKey: "$OPENAI_API_KEY",
          models: [{ id: "qwen2.5-coder:7b" }],
        },
      },
    });
    // No staging file lingers.
    assert.equal(
      readdirSync(dir).some((n) => n.startsWith(".models.json.")),
      false,
    );
  });

  it("throws when the target cannot be written (materialization is terminal)", () => {
    const dir = tempDir("agenta-pi-models-config-fail-");
    // A non-empty directory occupying models.json makes the rename fail.
    mkdirSync(join(dir, "models.json"));
    writeFileSync(join(dir, "models.json", "keep.txt"), "x", "utf-8");

    assert.throws(() => writePiModelsConfigLocal(dir, MODEL_CONFIG_PLAN));
  });
});

describe("prepareLocalPiAssets (managed/none routes through a throwaway dir)", () => {
  const plainPiPlan = {
    isPi: true,
    isDaytona: false,
    credentials: {},
    workspace: {
      skillDirs: [],
      sourcePiAgentDir: "/unused",
    },
    prompt: {
      hasSystemPrompt: false,
      systemPrompt: undefined,
      appendSystemPrompt: undefined,
    },
  };

  it("installs the extension into a per-run temp dir it owns, independent of PI_CODING_AGENT_DIR", () => {
    const env: Record<string, string> = {};

    const { dir: runDir, extensionInstalled } = prepareLocalPiAssets({
      plan: plainPiPlan,
      env,
    });

    assert.ok(runDir, "a plain local Pi run gets a throwaway per-run dir");
    assert.notEqual(runDir, "/unused");
    assert.equal(env.PI_CODING_AGENT_DIR, runDir);
    assert.equal(extensionInstalled, true);
    assert.equal(
      existsSync(join(runDir as string, "extensions", "agenta.js")),
      true,
    );
    dirs.push(runDir as string);
  });

  it("reports extensionInstalled=false when the extension could not be installed", () => {
    const previous = process.env.SANDBOX_AGENT_EXTENSION_BUNDLE;
    process.env.SANDBOX_AGENT_EXTENSION_BUNDLE = join(
      tmpdir(),
      "agenta-nonexistent-extension-bundle.js",
    );
    try {
      const { dir: runDir, extensionInstalled } = prepareLocalPiAssets({
        plan: plainPiPlan,
        env: {},
      });
      if (runDir) dirs.push(runDir);
      assert.equal(extensionInstalled, false);
    } finally {
      if (previous === undefined)
        delete process.env.SANDBOX_AGENT_EXTENSION_BUNDLE;
      else process.env.SANDBOX_AGENT_EXTENSION_BUNDLE = previous;
    }
  });

  it("reports modelConfigWritten=true for a plain run with no model-config plan", () => {
    const { dir: runDir, modelConfigWritten } = prepareLocalPiAssets({
      plan: plainPiPlan,
      env: {},
    });
    if (runDir) dirs.push(runDir);
    assert.equal(modelConfigWritten, true);
    assert.equal(existsSync(join(runDir as string, "models.json")), false);
  });

  it("still copies the operator's auth.json for a managed run WITHOUT a model-config plan (unchanged)", () => {
    const source = tempDir("agenta-pi-managed-noplan-source-");
    writeFileSync(join(source, "auth.json"), '{"token":"managed"}', "utf-8");

    const { dir: runDir } = prepareLocalPiAssets({
      plan: {
        ...plainPiPlan,
        workspace: { ...plainPiPlan.workspace, sourcePiAgentDir: source },
      },
      env: {},
    });
    assert.ok(runDir);
    dirs.push(runDir as string);
    assert.equal(
      readFileSync(join(runDir as string, "auth.json"), "utf-8"),
      '{"token":"managed"}',
    );
  });

  it("for a model-config plan: writes models.json, omits auth.json, and points PI_CODING_AGENT_DIR at the dir", () => {
    const source = tempDir("agenta-pi-managed-plan-source-");
    writeFileSync(join(source, "auth.json"), '{"token":"personal"}', "utf-8");
    writeFileSync(join(source, "settings.json"), '{"model":"x"}', "utf-8");
    const env: Record<string, string> = {};

    const { dir: runDir, modelConfigWritten } = prepareLocalPiAssets({
      plan: {
        ...plainPiPlan,
        workspace: { ...plainPiPlan.workspace, sourcePiAgentDir: source },
      },
      env,
      piModelConfig: MODEL_CONFIG_PLAN,
    });

    assert.ok(runDir);
    dirs.push(runDir as string);
    assert.equal(modelConfigWritten, true);
    assert.equal(env.PI_CODING_AGENT_DIR, runDir);
    // The managed custom run authenticates from $OPENAI_API_KEY, never the operator's login.
    assert.equal(existsSync(join(runDir as string, "auth.json")), false);
    // Non-credential settings are still carried.
    assert.deepEqual(
      JSON.parse(
        readFileSync(join(runDir as string, "settings.json"), "utf-8"),
      ),
      { model: "x", quietStartup: true },
    );
    // The exact models.json is present and references only the env var.
    const modelsText = readFileSync(
      join(runDir as string, "models.json"),
      "utf-8",
    );
    assert.equal(modelsText.includes("$OPENAI_API_KEY"), true);
    assert.deepEqual(JSON.parse(modelsText).providers["my-ollama"].models, [
      { id: "qwen2.5-coder:7b" },
    ]);
  });
});

describe("Pi skill snapshots", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Point `os.tmpdir()` (and so the shared snapshot root) at a fresh dir for one test. */
  function isolatedSnapshotRoot(): string {
    const tmp = tempDir("agenta-pi-snapshot-tmp-");
    vi.stubEnv("TMPDIR", tmp);
    return join(tmp, "agenta-pi-skills");
  }

  function oneSkill(content = "skill"): string {
    const skill = tempDir("agenta-pi-snapshot-skill-");
    mkdirSync(join(skill, "references"));
    writeFileSync(join(skill, "SKILL.md"), content, "utf-8");
    writeFileSync(join(skill, "references", "guide.md"), "guide", "utf-8");
    return skill;
  }

  function localSnapshot(skill: string, cwd = "/work/session") {
    const snapshot = resolvePiSkillSnapshot({
      isPi: true,
      driveOnRunner: true,
      workspace: { cwd, skillDirs: [{ name: "release-notes", dir: skill }] },
    });
    assert.ok(snapshot);
    return snapshot;
  }

  it("keeps a local snapshot on the runner disk, off the session cwd, and points Pi at it", () => {
    const root = isolatedSnapshotRoot();
    const snapshot = localSnapshot(oneSkill(), "/var/lib/agenta/mounts/p/s");
    assert.equal(snapshot.dir, join(root, snapshot.digest));
    assert.match(snapshot.digest, /^[a-f0-9]{64}$/);
    assert.equal(localPiSkillSnapshotRoot(), root);

    const env: Record<string, string> = {};
    configurePiSkillSnapshot(snapshot, env);
    assert.equal(env.PI_CODING_AGENT_SKILL_DIR, snapshot.dir);
  });

  it("gives two sessions with the same skills the same snapshot dir", () => {
    isolatedSnapshotRoot();
    const skill = oneSkill();
    const first = localSnapshot(skill, "/work/a");
    const second = localSnapshot(skill, "/work/b");
    assert.equal(first.dir, second.dir);
  });

  it("keeps a Daytona snapshot under the sandbox cwd", () => {
    isolatedSnapshotRoot();
    const snapshot = resolvePiSkillSnapshot({
      isPi: true,
      driveOnRunner: false,
      workspace: {
        cwd: "/workspace",
        skillDirs: [{ name: "release-notes", dir: oneSkill() }],
      },
    });
    assert.ok(snapshot);
    assert.equal(snapshot.dir, `/workspace/agents/skills/${snapshot.digest}`);
  });

  it("keeps an inprocess snapshot under the cwd, which it publishes to the drive", () => {
    isolatedSnapshotRoot();
    const snapshot = resolvePiSkillSnapshot({
      isPi: true,
      driveOnRunner: false,
      workspace: {
        cwd: "/var/lib/agenta/inprocess/s",
        skillDirs: [{ name: "release-notes", dir: oneSkill() }],
      },
    });
    assert.ok(snapshot);
    assert.equal(
      snapshot.dir,
      `/var/lib/agenta/inprocess/s/agents/skills/${snapshot.digest}`,
    );
  });

  it("publishes a new digest owner-only and reuses it on a hit", () => {
    const root = isolatedSnapshotRoot();
    const snapshot = localSnapshot(oneSkill());

    materializeLocalPiSkillSnapshot(snapshot);
    assert.equal(
      readFileSync(
        join(snapshot.dir, "release-notes", "references", "guide.md"),
        "utf-8",
      ),
      "guide",
    );
    assert.equal(
      readFileSync(join(snapshot.dir, PI_SKILL_SNAPSHOT_MARKER), "utf-8"),
      snapshot.marker,
    );
    assert.equal(statSync(root).mode & 0o777, 0o700);
    assert.equal(statSync(snapshot.dir).mode & 0o777, 0o700);

    // A hit leaves the copy in place and only refreshes its last-use time.
    const inode = statSync(join(snapshot.dir, "release-notes", "SKILL.md")).ino;
    const old = new Date(Date.now() - 60_000);
    utimesSync(snapshot.dir, old, old);
    materializeLocalPiSkillSnapshot(snapshot);
    assert.equal(
      statSync(join(snapshot.dir, "release-notes", "SKILL.md")).ino,
      inode,
    );
    assert.ok(statSync(snapshot.dir).mtimeMs > old.getTime() + 1_000);
    assert.deepEqual(readdirSync(root), [snapshot.digest]);
  });

  it("publishes a changed skill set as a new digest beside the old one", () => {
    isolatedSnapshotRoot();
    const skill = oneSkill("first");
    const first = localSnapshot(skill);
    materializeLocalPiSkillSnapshot(first);

    writeFileSync(join(skill, "SKILL.md"), "second", "utf-8");
    const second = localSnapshot(skill);
    assert.notEqual(second.dir, first.dir);
    materializeLocalPiSkillSnapshot(second);
    assert.equal(existsSync(first.dir), true);
    assert.equal(
      readFileSync(join(second.dir, "release-notes", "SKILL.md"), "utf-8"),
      "second",
    );
  });

  it("replaces a shared copy whose content or entries no longer match its digest", () => {
    isolatedSnapshotRoot();
    const snapshot = localSnapshot(oneSkill("original"));
    materializeLocalPiSkillSnapshot(snapshot);

    writeFileSync(join(snapshot.dir, "release-notes", "SKILL.md"), "edited");
    materializeLocalPiSkillSnapshot(snapshot);
    assert.equal(
      readFileSync(join(snapshot.dir, "release-notes", "SKILL.md"), "utf-8"),
      "original",
    );

    mkdirSync(join(snapshot.dir, "extra-skill"));
    writeFileSync(join(snapshot.dir, "extra-skill", "SKILL.md"), "extra");
    materializeLocalPiSkillSnapshot(snapshot);
    assert.equal(existsSync(join(snapshot.dir, "extra-skill")), false);

    rmSync(join(snapshot.dir, PI_SKILL_SNAPSHOT_MARKER));
    materializeLocalPiSkillSnapshot(snapshot);
    assert.equal(
      readFileSync(join(snapshot.dir, PI_SKILL_SNAPSHOT_MARKER), "utf-8"),
      snapshot.marker,
    );
    // Each damaged copy is moved aside for the sweep, never deleted under a reader.
    const leftovers = readdirSync(dirname(snapshot.dir)).filter((name) =>
      name.startsWith("."),
    );
    assert.equal(leftovers.length, 3);
    for (const name of leftovers) assert.match(name, /\.replaced-/);
  });

  it("removes snapshots and staging dirs unused past their TTL when it publishes", () => {
    const root = isolatedSnapshotRoot();
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const stale = join(root, "a".repeat(64));
    const recent = join(root, "b".repeat(64));
    const staleStaging = join(root, `.${"c".repeat(64)}.tmp-x`);
    const unrelated = join(root, "not-a-digest");
    for (const dir of [stale, recent, staleStaging, unrelated]) mkdirSync(dir);
    const longAgo = new Date(
      Date.now() - LOCAL_PI_SKILL_SNAPSHOT_TTL_MS - 60_000,
    );
    for (const dir of [stale, staleStaging, unrelated])
      utimesSync(dir, longAgo, longAgo);

    const snapshot = localSnapshot(oneSkill());
    materializeLocalPiSkillSnapshot(snapshot);
    assert.deepEqual(
      readdirSync(root).sort(),
      [snapshot.digest, "b".repeat(64), "not-a-digest"].sort(),
    );
  });

  it("refuses a shared root that is a symlink", () => {
    const root = isolatedSnapshotRoot();
    const elsewhere = tempDir("agenta-pi-snapshot-elsewhere-");
    symlinkSync(elsewhere, root);
    assert.throws(
      () => materializeLocalPiSkillSnapshot(localSnapshot(oneSkill())),
      /not a directory owned by the runner user/,
    );
    assert.deepEqual(readdirSync(elsewhere), []);
  });

  it("refuses a symlinked root even when the copy behind it is intact", () => {
    const root = isolatedSnapshotRoot();
    const snapshot = localSnapshot(oneSkill());
    materializeLocalPiSkillSnapshot(snapshot);
    const elsewhere = tempDir("agenta-pi-snapshot-moved-");
    rmSync(elsewhere, { recursive: true, force: true });
    renameSync(root, elsewhere);
    symlinkSync(elsewhere, root);
    assert.throws(
      () => materializeLocalPiSkillSnapshot(snapshot),
      /not a directory owned by the runner user/,
    );
  });

  it("starts the sweep clock of a replaced copy when it is moved aside", () => {
    isolatedSnapshotRoot();
    const snapshot = localSnapshot(oneSkill("original"));
    materializeLocalPiSkillSnapshot(snapshot);
    writeFileSync(join(snapshot.dir, "release-notes", "SKILL.md"), "edited");
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    utimesSync(snapshot.dir, old, old);
    materializeLocalPiSkillSnapshot(snapshot);
    const replaced = readdirSync(dirname(snapshot.dir)).filter((n) =>
      n.includes(".replaced-"),
    );
    // Not swept by the same publish, although the copy itself was three hours old.
    assert.equal(replaced.length, 1);
  });

  it("publishes one intact snapshot when several processes race on a new digest", async () => {
    const root = isolatedSnapshotRoot();
    const skill = oneSkill();
    const snapshot = localSnapshot(skill);
    const script =
      `import { materializeLocalPiSkillSnapshot } from ${JSON.stringify(
        join(process.cwd(), "src/engines/sandbox_agent/pi-assets.ts"),
      )};\n` +
      `materializeLocalPiSkillSnapshot(JSON.parse(process.argv[1]));\n`;
    const racers = Array.from(
      { length: 6 },
      () =>
        new Promise<number | null>((resolve) => {
          const child = spawn(
            process.execPath,
            [
              "--import",
              "tsx",
              "--input-type=module",
              "-e",
              script,
              JSON.stringify(snapshot),
            ],
            {
              env: { ...process.env, TMPDIR: dirname(root) },
              stdio: "inherit",
            },
          );
          child.on("exit", resolve);
        }),
    );
    assert.deepEqual(await Promise.all(racers), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(readdirSync(root), [snapshot.digest]);
    assert.equal(
      readFileSync(join(snapshot.dir, "release-notes", "SKILL.md"), "utf-8"),
      "skill",
    );
    assert.equal(
      readFileSync(join(snapshot.dir, PI_SKILL_SNAPSHOT_MARKER), "utf-8"),
      snapshot.marker,
    );
  }, 60_000);

  it("does not configure snapshots for non-Pi or empty-skill runs", () => {
    assert.equal(
      resolvePiSkillSnapshot({
        isPi: false,
        driveOnRunner: true,
        workspace: { cwd: "/work", skillDirs: [] },
      }),
      undefined,
    );
    assert.equal(
      resolvePiSkillSnapshot({
        isPi: true,
        driveOnRunner: true,
        workspace: { cwd: "/work", skillDirs: [] },
      }),
      undefined,
    );
    const env: Record<string, string> = {};
    configurePiSkillSnapshot(undefined, env);
    assert.equal(env.PI_CODING_AGENT_SKILL_DIR, undefined);
  });
});

/**
 * A local subscription (`runtime_provided`) run authenticates from the operator's READ-WRITE
 * mounted login, and the harness runs directly out of that mount: Pi refreshes its OAuth token
 * mid-run and writes the new one back, so a per-run copy would discard the refresh and the next
 * run would fail once the provider rotated the refresh token.
 */
describe("prepareLocalPiAssets (runtime_provided runs out of the mount, read-write)", () => {
  const subscriptionPlan = (
    mount: string,
    over: {
      credentials?: Record<string, unknown>;
      workspace?: Record<string, unknown>;
      prompt?: Record<string, unknown>;
    } = {},
  ) => ({
    isPi: true,
    isDaytona: false,
    credentials: {
      credentialMode: "runtime_provided",
      ...over.credentials,
    },
    workspace: {
      skillDirs: [],
      sourcePiAgentDir: mount,
      ...over.workspace,
    },
    prompt: {
      hasSystemPrompt: false,
      systemPrompt: undefined,
      appendSystemPrompt: undefined,
      ...over.prompt,
    },
  });

  it("points PI_CODING_AGENT_DIR at the mount itself, not at a per-run copy", () => {
    const mount = tempDir("agenta-pi-subscription-mount-");
    writeFileSync(join(mount, "auth.json"), '{"token":"live"}', "utf-8");
    const env: Record<string, string> = {};

    prepareLocalPiAssets({ plan: subscriptionPlan(mount) as never, env });

    assert.equal(
      env.PI_CODING_AGENT_DIR,
      mount,
      "a subscription run must run out of the operator's mount so a refreshed token persists",
    );
  });

  /**
   * The caller `rmSync`s whatever this returns at teardown. Returning the mount would delete the
   * operator's actual login, so the contract is: a subscription run reports NO throwaway dir.
   */
  it("returns undefined so teardown can never delete the operator's login", () => {
    const mount = tempDir("agenta-pi-subscription-mount-");
    writeFileSync(join(mount, "auth.json"), '{"token":"live"}', "utf-8");

    const { dir: runDir } = prepareLocalPiAssets({
      plan: subscriptionPlan(mount, {
        workspace: { skillDirs: [] },
        prompt: { hasSystemPrompt: true, appendSystemPrompt: "extra" },
      }) as never,
      env: {},
    });

    assert.equal(runDir, undefined);
    // The login itself survives: nothing moved it, and the harness still has its token to refresh.
    assert.ok(existsSync(join(mount, "auth.json")));
  });

  it("still isolates a MANAGED run's skills in a throwaway copy (no credential at stake)", () => {
    const source = tempDir("agenta-pi-managed-source-");
    writeFileSync(join(source, "auth.json"), '{"token":"managed"}', "utf-8");
    const env: Record<string, string> = {};

    const { dir: runDir } = prepareLocalPiAssets({
      plan: subscriptionPlan(source, {
        credentials: { credentialMode: "env" },
        prompt: { hasSystemPrompt: true, appendSystemPrompt: "extra" },
      }) as never,
      env,
    });

    assert.ok(
      runDir,
      "a managed run with a system prompt still gets a per-run dir",
    );
    assert.notEqual(runDir, source);
    assert.equal(env.PI_CODING_AGENT_DIR, runDir);
    dirs.push(runDir as string);
  });

  it("reports agentDirWritable=true and prepares sessions/ on a writable mount", () => {
    const mount = tempDir("agenta-pi-subscription-mount-");
    writeFileSync(join(mount, "auth.json"), '{"token":"live"}', "utf-8");

    const { agentDirWritable } = prepareLocalPiAssets({
      plan: subscriptionPlan(mount) as never,
      env: {},
    });

    assert.equal(agentDirWritable, true);
    // The probe's side effect is exactly what Pi needs at startup; no probe file survives.
    assert.ok(existsSync(join(mount, "sessions")));
    assert.equal(readdirSync(join(mount, "sessions")).length, 0);
  });

  /**
   * Pi persists session rollouts and its OAuth refresh into the mounted agent dir; on an
   * unwritable mount it dies at startup with zero output, which the user sees as a silently
   * stuck session. The probe must report it so the engine can fail closed with a visible error.
   */
  it("reports agentDirWritable=false when only sessions/ is writable", () => {
    const mount = tempDir("agenta-pi-subscription-mount-");
    const authFile = join(mount, "auth.json");
    const sessionsDir = join(mount, "sessions");
    writeFileSync(authFile, '{"token":"live"}', "utf-8");
    mkdirSync(sessionsDir);
    // Pi can write a rollout under
    // sessions/, but it cannot write at the agent-dir root to refresh auth.json.
    chmodSync(sessionsDir, 0o755);
    chmodSync(authFile, 0o444);
    chmodSync(mount, 0o555);
    try {
      const { agentDirWritable } = prepareLocalPiAssets({
        plan: subscriptionPlan(mount) as never,
        env: {},
      });
      if (typeof process.getuid === "function" && process.getuid() === 0) {
        // root bypasses mode bits, so the probe cannot fail in a root test run
        assert.equal(agentDirWritable, true);
      } else {
        assert.equal(agentDirWritable, false);
      }
    } finally {
      chmodSync(mount, 0o755);
      chmodSync(authFile, 0o644);
    }
  });

  it("managed runs always report agentDirWritable=true (per-run dir is runtime-owned)", () => {
    const source = tempDir("agenta-pi-managed-source-");
    writeFileSync(join(source, "auth.json"), '{"token":"managed"}', "utf-8");

    const result = prepareLocalPiAssets({
      plan: subscriptionPlan(source, {
        credentials: { credentialMode: "env" },
      }) as never,
      env: {},
    });

    assert.equal(result.agentDirWritable, true);
    if (result.dir) dirs.push(result.dir);
  });
});

/**
 * Every session on one hosted subscription connection shares ONE Pi agent dir, because that dir
 * holds `auth.json` and the lock that serializes Pi's OAuth refresh. Prompt files written there
 * are read by every other session on the connection, and two sessions that start at once race on
 * them. These tests drive the real wrapper `prepareLocalPiAssets` installs and resolve the prompt
 * the way pinned Pi 0.80.6 does.
 */
describe("prepareLocalPiAssets (per-session prompts on a shared connection dir)", () => {
  /** A stand-in `pi` that records the argument list it was called with. */
  function stubPiCommand(): { command: string; argvFile: string } {
    const dir = tempDir("agenta-pi-stub-");
    const argvFile = join(dir, "argv.json");
    const command = join(dir, "pi");
    writeFileSync(
      command,
      [
        "#!/bin/sh",
        `printf '%s\\n' "$@" > ${JSON.stringify(argvFile)}`,
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    return { command, argvFile };
  }

  /**
   * What Pi 0.80.6 would load for this run. `--system-prompt` and `--append-system-prompt`
   * SUPPRESS the agent-dir discovery (`resource-loader.js:332-340`); with no flag Pi falls back to
   * `<agentDir>/SYSTEM.md` and `<agentDir>/APPEND_SYSTEM.md` (`:750-770`). Either input may be a
   * path or literal text, and a path that exists is read (`resolvePromptInput`, `:15-29`).
   */
  function loadedPrompts(
    env: Record<string, string>,
    argvFile: string,
  ): { system?: string; append?: string } {
    spawnSync(env.PI_ACP_PI_COMMAND, ["--mode", "rpc", "--no-themes"], {
      encoding: "utf-8",
    });
    const argv = readFileSync(argvFile, "utf-8").split("\n").slice(0, -1);
    // THE AGENT DIR IS THE DAEMON ENV'S, exactly as Pi resolves it. Reading the run's own prompt
    // dir instead would hide the whole defect: production points Pi at the shared connection dir.
    const agentDir = env.PI_CODING_AGENT_DIR as string;
    const read = (path: string): string =>
      existsSync(path) ? readFileSync(path, "utf-8") : path;
    const discovered = (name: string): string | undefined => {
      const path = join(agentDir, name);
      return existsSync(path) ? readFileSync(path, "utf-8") : undefined;
    };
    /**
     * `systemPromptSource ?? discoverSystemPromptFile()`. A flag VALUE that is present, even an
     * empty one, is not nullish, so it suppresses the discovery; `resolvePromptInput("")` then
     * yields undefined, which is Pi's own default. Only an absent flag falls back to the dir.
     */
    const resolve = (flag: string, name: string): string | undefined => {
      const at = argv.indexOf(flag);
      if (at < 0) return discovered(name);
      const value = argv[at + 1] as string;
      return value === "" ? undefined : read(value);
    };
    return {
      system: resolve("--system-prompt", "SYSTEM.md"),
      append: resolve("--append-system-prompt", "APPEND_SYSTEM.md"),
    };
  }

  function subscriptionRun(
    connectionDir: string,
    prompt: {
      hasSystemPrompt: boolean;
      systemPrompt?: string;
      appendSystemPrompt?: string;
    },
  ): { env: Record<string, string>; argvFile: string; promptDir?: string } {
    const { command, argvFile } = stubPiCommand();
    const env: Record<string, string> = { PI_ACP_PI_COMMAND: command };
    const { promptDir } = prepareLocalPiAssets({
      plan: {
        isPi: true,
        isDaytona: false,
        credentials: {
          credentialMode: "runtime_provided",
          subscriptionHome: connectionDir,
        },
        workspace: { skillDirs: [], sourcePiAgentDir: "/unused" },
        prompt: {
          systemPrompt: undefined,
          appendSystemPrompt: undefined,
          ...prompt,
        },
      } as never,
      env,
    });
    if (promptDir) dirs.push(promptDir);
    return { env, argvFile, promptDir };
  }

  it("keeps two sessions' prompts apart, and leaves the shared dir with none", () => {
    const connectionDir = tempDir("agenta-pi-connection-");
    writeFileSync(join(connectionDir, "auth.json"), '{"t":"live"}', "utf-8");

    // Both sessions are prepared BEFORE either starts Pi: this is the concurrent case, where
    // deleting a leftover file at start time would not have been enough.
    const a = subscriptionRun(connectionDir, {
      hasSystemPrompt: true,
      systemPrompt: "you are agent A",
    });
    const b = subscriptionRun(connectionDir, {
      hasSystemPrompt: true,
      appendSystemPrompt: "agent B extra framing",
    });

    assert.deepEqual(loadedPrompts(a.env, a.argvFile), {
      system: "you are agent A",
      append: undefined,
    });
    assert.deepEqual(loadedPrompts(b.env, b.argvFile), {
      system: undefined,
      append: "agent B extra framing",
    });
    // Nothing was written into the dir the two sessions share.
    assert.equal(existsSync(join(connectionDir, "SYSTEM.md")), false);
    assert.equal(existsSync(join(connectionDir, "APPEND_SYSTEM.md")), false);
    // The login the dir exists for is untouched.
    assert.ok(existsSync(join(connectionDir, "auth.json")));
  });

  it("does not read a prompt file another writer left in the shared dir", () => {
    const connectionDir = tempDir("agenta-pi-connection-");
    // What an earlier runner build wrote, or anything else with access to the dir.
    writeFileSync(join(connectionDir, "SYSTEM.md"), "you are agent A", "utf-8");
    writeFileSync(
      join(connectionDir, "APPEND_SYSTEM.md"),
      "stale extra",
      "utf-8",
    );

    const run = subscriptionRun(connectionDir, { hasSystemPrompt: false });

    assert.deepEqual(loadedPrompts(run.env, run.argvFile), {
      system: undefined,
      append: undefined,
    });
    // Both were also cleared out of the dir the runner owns, so nothing is left to find.
    assert.equal(existsSync(join(connectionDir, "SYSTEM.md")), false);
    assert.equal(existsSync(join(connectionDir, "APPEND_SYSTEM.md")), false);
  });

  /**
   * The sequence the wrapper's empty flags exist for. Suppose the clearing step above had not run,
   * or another writer put the file back between the two runs: run B must still see nothing.
   */
  it("gives run B no prompt after run A had one, even with a file back in the shared dir", () => {
    const connectionDir = tempDir("agenta-pi-connection-");

    const a = subscriptionRun(connectionDir, {
      hasSystemPrompt: true,
      systemPrompt: "you are agent A",
      appendSystemPrompt: "agent A framing",
    });
    assert.deepEqual(loadedPrompts(a.env, a.argvFile), {
      system: "you are agent A",
      append: "agent A framing",
    });

    // Put both files back, as a writer this runner does not control would.
    writeFileSync(join(connectionDir, "SYSTEM.md"), "you are agent A", "utf-8");
    writeFileSync(
      join(connectionDir, "APPEND_SYSTEM.md"),
      "agent A framing",
      "utf-8",
    );

    const b = subscriptionRun(connectionDir, { hasSystemPrompt: false });
    assert.deepEqual(loadedPrompts(b.env, b.argvFile), {
      system: undefined,
      append: undefined,
    });
  });

  it("keeps an appended prompt from picking up a shared base prompt", () => {
    const connectionDir = tempDir("agenta-pi-connection-");
    const run = subscriptionRun(connectionDir, {
      hasSystemPrompt: true,
      appendSystemPrompt: "only framing",
    });
    // Between the wrapper being written and Pi starting, as a concurrent writer would.
    writeFileSync(join(connectionDir, "SYSTEM.md"), "you are agent A", "utf-8");

    assert.deepEqual(loadedPrompts(run.env, run.argvFile), {
      system: undefined,
      append: "only framing",
    });
  });

  it("reports no prompt dir when the daemon environment names no pi command", () => {
    const connectionDir = tempDir("agenta-pi-connection-");
    const env: Record<string, string> = {};

    const { promptDir } = prepareLocalPiAssets({
      plan: {
        isPi: true,
        isDaytona: false,
        credentials: {
          credentialMode: "runtime_provided",
          subscriptionHome: connectionDir,
        },
        workspace: { skillDirs: [], sourcePiAgentDir: "/unused" },
        prompt: {
          hasSystemPrompt: true,
          systemPrompt: "you are agent A",
          appendSystemPrompt: undefined,
        },
      } as never,
      env,
    });

    // The caller fails the run closed on this; it must never fall back to the shared dir.
    assert.equal(promptDir, undefined);
    assert.equal(existsSync(join(connectionDir, "SYSTEM.md")), false);
  });
});

describe("sandbox uploads", () => {
  it("makes the deepest folders first, then writes every file of the tree", async () => {
    const root = tempDir("agenta-pi-upload-test-");
    mkdirSync(join(root, "nested", "deep"), { recursive: true });
    mkdirSync(join(root, "empty"));
    writeFileSync(join(root, "top.txt"), "top", "utf-8");
    writeFileSync(join(root, "nested", "child.txt"), "child", "utf-8");
    writeFileSync(join(root, "nested", "deep", "leaf.txt"), "leaf", "utf-8");
    const calls: Array<{ op: "mkdir" | "write"; path: string; body?: string }> =
      [];
    const sandbox = {
      mkdirFs: async ({ path }: { path: string }) =>
        calls.push({ op: "mkdir", path }),
      writeFsFile: async ({ path }: { path: string }, body: string) =>
        calls.push({ op: "write", path, body }),
    };

    await uploadDirToSandbox(sandbox, root, "/agent/skills/custom");

    const mkdirs = calls.filter((c) => c.op === "mkdir").map((c) => c.path);
    const writes = calls.filter((c) => c.op === "write");
    // The daemon's mkdir makes the parents, so only the deepest folders are sent.
    assert.deepEqual(mkdirs.sort(), [
      "/agent/skills/custom/empty",
      "/agent/skills/custom/nested/deep",
    ]);
    assert.deepEqual(
      writes.map((c) => [c.path, c.body]).sort(),
      [
        ["/agent/skills/custom/nested/child.txt", "child"],
        ["/agent/skills/custom/nested/deep/leaf.txt", "leaf"],
        ["/agent/skills/custom/top.txt", "top"],
      ],
    );
    // Every folder exists before the first file is written.
    const firstWrite = calls.findIndex((c) => c.op === "write");
    assert.ok(calls.slice(firstWrite).every((c) => c.op === "write"));
  });

  it("keeps at most 8 requests in flight", async () => {
    const root = tempDir("agenta-pi-upload-test-");
    for (let i = 0; i < 20; i += 1) {
      writeFileSync(join(root, `f${i}.txt`), String(i), "utf-8");
    }
    let inFlight = 0;
    let maxInFlight = 0;
    let written = 0;
    const sandbox = {
      mkdirFs: async () => {},
      writeFsFile: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        written += 1;
      },
    };

    await uploadDirToSandbox(sandbox, root, "/agent/skills/many");

    assert.equal(written, 20);
    assert.equal(maxInFlight, 8);
  });

  it("starts no new write after the first failure, then rejects with it", async () => {
    const root = tempDir("agenta-pi-upload-test-");
    for (let i = 0; i < 20; i += 1) {
      writeFileSync(join(root, `f${i}.txt`), String(i), "utf-8");
    }
    let started = 0;
    const sandbox = {
      mkdirFs: async () => {},
      writeFsFile: async () => {
        started += 1;
        if (started === 1) throw new Error("disk full");
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
    };

    await assert.rejects(
      () => uploadDirToSandbox(sandbox, root, "/agent/skills/many"),
      /disk full/,
    );
    // The 8 writes already in flight finish; none of the other 12 starts.
    assert.equal(started, 8);
  });

  it("writes no file when a folder cannot be made", async () => {
    const root = tempDir("agenta-pi-upload-test-");
    mkdirSync(join(root, "nested"));
    writeFileSync(join(root, "nested", "child.txt"), "child", "utf-8");
    let writes = 0;
    const sandbox = {
      mkdirFs: async () => {
        throw new Error("mkdir refused");
      },
      writeFsFile: async () => {
        writes += 1;
      },
    };

    await assert.rejects(
      () => uploadDirToSandbox(sandbox, root, "/agent/skills/custom"),
      /mkdir refused/,
    );
    assert.equal(writes, 0);
  });

  /**
   * A Daytona subscription agent dir is keyed by connection and survives a warm reuse, so a
   * prompt this run does not have must be removed rather than left for the next session.
   */
  it("removes the prompt files a sandbox run does not have", async () => {
    const writes: Array<{ path: string; body: string }> = [];
    const commands: string[] = [];
    const sandbox = {
      mkdirFs: async () => {},
      writeFsFile: async ({ path }: { path: string }, body: string) =>
        writes.push({ path, body }),
      runProcess: async ({ args }: { args: string[] }) =>
        commands.push(args[1] as string),
    };

    await uploadSystemPromptToSandbox(
      sandbox,
      "/home/sandbox/agenta/subscriptions/c1",
      undefined,
      "only an append prompt",
    );

    assert.deepEqual(writes, [
      {
        path: "/home/sandbox/agenta/subscriptions/c1/APPEND_SYSTEM.md",
        body: "only an append prompt",
      },
    ]);
    assert.deepEqual(commands, [
      "rm -f '/home/sandbox/agenta/subscriptions/c1/SYSTEM.md'",
    ]);
  });

  it("removes both prompt files when a sandbox run has no prompt", async () => {
    const commands: string[] = [];
    const sandbox = {
      mkdirFs: async () => {},
      writeFsFile: async () => assert.fail("nothing to write"),
      runProcess: async ({ args }: { args: string[] }) =>
        commands.push(args[1] as string),
    };

    await uploadSystemPromptToSandbox(
      sandbox,
      "/pi-agent",
      undefined,
      undefined,
    );

    assert.deepEqual(commands, [
      "rm -f '/pi-agent/SYSTEM.md' '/pi-agent/APPEND_SYSTEM.md'",
    ]);
  });

  it("publishes and reuses a Daytona snapshot with a non-overwriting move", async () => {
    const skill = tempDir("agenta-pi-daytona-snapshot-skill-");
    writeFileSync(join(skill, "SKILL.md"), "skill", "utf-8");
    const snapshot = resolvePiSkillSnapshot({
      isPi: true,
      driveOnRunner: false,
      workspace: {
        cwd: "/workspace",
        skillDirs: [{ name: "release-notes", dir: skill }],
      },
    });
    assert.ok(snapshot);

    const files = new Map<string, string>();
    const moves: Array<{ from: string; to: string; overwrite: boolean }> = [];
    const sandbox = {
      mkdirFs: async () => {},
      writeFsFile: async ({ path }: { path: string }, body: string) => {
        files.set(path, body);
      },
      readFsFile: async ({ path }: { path: string }) => {
        const body = files.get(path);
        if (body === undefined) throw new Error("missing");
        return Buffer.from(body, "utf-8");
      },
      moveFs: async ({
        from,
        to,
        overwrite,
      }: {
        from: string;
        to: string;
        overwrite: boolean;
      }) => {
        moves.push({ from, to, overwrite });
        for (const [path, body] of [...files.entries()]) {
          if (path === from || path.startsWith(`${from}/`)) {
            files.set(`${to}${path.slice(from.length)}`, body);
            files.delete(path);
          }
        }
      },
    };

    await materializeDaytonaPiSkillSnapshot(sandbox, snapshot);
    assert.equal(moves.length, 1);
    assert.equal(moves[0]?.to, snapshot.dir);
    assert.equal(moves[0]?.overwrite, false);
    assert.equal(files.get(`${snapshot.dir}/release-notes/SKILL.md`), "skill");
    assert.equal(
      files.get(`${snapshot.dir}/${PI_SKILL_SNAPSHOT_MARKER}`),
      snapshot.marker,
    );

    await materializeDaytonaPiSkillSnapshot(sandbox, snapshot);
    assert.equal(moves.length, 1);
  });
});

describe("the runner's Pi settings (gateway retry and quietStartup)", () => {
  const plan = (throughGateway: boolean, sourcePiAgentDir = "/unused") => ({
    isPi: true,
    isDaytona: false,
    credentials: { throughGateway },
    workspace: { skillDirs: [], sourcePiAgentDir },
    prompt: {
      hasSystemPrompt: false,
      systemPrompt: undefined,
      appendSystemPrompt: undefined,
    },
  });

  it("keeps the operator's settings and their other retry fields", () => {
    const merged = JSON.parse(
      withRunnerPiSettings(
        '{"theme":"dark","retry":{"maxRetries":5,"baseDelayMs":10}}',
        true,
      ),
    );

    assert.deepEqual(merged, {
      theme: "dark",
      quietStartup: true,
      retry: { maxRetries: 1, baseDelayMs: 10 },
    });
    assert.deepEqual(JSON.parse(withRunnerPiSettings(undefined, true)), {
      quietStartup: true,
      retry: GATEWAY_PI_RETRY,
    });
    assert.deepEqual(JSON.parse(withRunnerPiSettings("not json", true)), {
      quietStartup: true,
      retry: GATEWAY_PI_RETRY,
    });
  });

  it("writes one retry into a local run's settings.json when the run goes through the gateway", () => {
    const source = tempDir("agenta-pi-gateway-retry-source-");
    writeFileSync(join(source, "settings.json"), '{"model":"x"}', "utf-8");

    const { dir: runDir } = prepareLocalPiAssets({
      plan: plan(true, source),
      env: {},
    });
    dirs.push(runDir as string);

    assert.deepEqual(
      JSON.parse(
        readFileSync(join(runDir as string, "settings.json"), "utf-8"),
      ),
      { model: "x", quietStartup: true, retry: { maxRetries: 1 } },
    );
  });

  it("leaves Pi's own retries on a run that goes straight to the provider, and quiets the banner", () => {
    const { dir: runDir } = prepareLocalPiAssets({
      plan: plan(false),
      env: {},
    });
    dirs.push(runDir as string);

    assert.deepEqual(
      JSON.parse(
        readFileSync(join(runDir as string, "settings.json"), "utf-8"),
      ),
      { quietStartup: true },
    );
  });

  it("merges the runner's settings into a Daytona sandbox's settings.json", async () => {
    const written: Record<string, string> = {};
    const sandbox = {
      readFsFile: async () => new TextEncoder().encode('{"model":"y"}'),
      mkdirFs: async () => {},
      writeFsFile: async ({ path }: { path: string }, body: string) => {
        written[path] = body;
      },
    };

    await uploadRunnerPiSettingsToSandbox(
      sandbox,
      "/home/sandbox/.pi/agent",
      true,
    );
    assert.deepEqual(
      JSON.parse(written["/home/sandbox/.pi/agent/settings.json"]),
      {
        model: "y",
        quietStartup: true,
        retry: { maxRetries: 1 },
      },
    );

    await uploadRunnerPiSettingsToSandbox(
      sandbox,
      "/home/sandbox/.pi/agent",
      false,
    );
    assert.deepEqual(
      JSON.parse(written["/home/sandbox/.pi/agent/settings.json"]),
      {
        model: "y",
        quietStartup: true,
      },
    );
  });

  it("gives an in-process session the retry it is handed", async () => {
    const cwd = tempDir("pi-gateway-retry-inprocess-");
    const opened = await openPiSession({
      cwd,
      sessionDir: join(cwd, "sessions"),
      skillDir: undefined,
      modelsPath: undefined,
      modelEnv: {},
      retry: GATEWAY_PI_RETRY,
      credentials: new InMemoryCredentialStore(),
      systemPrompt: undefined,
      appendSystemPrompt: undefined,
      tools: [],
      extensionEnv: {},
      uiContext: new ExtensionUiChannel(),
      log: () => {},
    });
    try {
      assert.equal(
        opened.session.settingsManager.getRetrySettings().maxRetries,
        1,
      );
    } finally {
      opened.session.dispose();
      await opened.cleanup();
    }
  });
});
