/**
 * The gateway-credentials field from the consumer side.
 *
 * Asserts the SAME golden the SDK producer asserts in
 * `sdks/python/oss/tests/pytest/unit/agents/test_gateway_credentials.py`, so a leg that drops
 * the field fails here rather than at a run that quietly authenticates as nobody.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { loadGolden } from "../utils/golden.ts";
import type { AgentRunRequest, ModelConnection } from "../../src/protocol.ts";
import {
  materializeGatewayHeaders,
  materializeModelEnvironment,
} from "../../src/engines/sandbox_agent/run-plan.ts";
import { requestSecretValues } from "../../src/redaction.ts";
import {
  applyClaudeConnectionEnv,
  applyCodexGatewayConnectionEnv,
} from "../../src/engines/sandbox_agent/runtime-policy.ts";
import { buildPiModelConfigPlan } from "../../src/engines/sandbox_agent/pi-model-config.ts";

const GOLDEN = loadGolden("model_connection.gateway.json") as ModelConnection;
const GEMINI_GOLDEN = loadGolden("model_connection.gateway_gemini.json") as ModelConnection;

function request(connection: ModelConnection): AgentRunRequest {
  return { modelConnection: connection } as AgentRunRequest;
}

describe("gateway credentials on the wire", () => {
  it("arrives from the shared golden with a header and a value", () => {
    assert.equal(GOLDEN.gatewayCredentials?.header, "X-AG-Credentials");
    assert.equal(
      GOLDEN.gatewayCredentials?.value,
      "ApiKey mock-gateway-credentials",
    );
  });

  it("materializes as a header, and not into the environment", () => {
    assert.deepEqual(materializeGatewayHeaders(request(GOLDEN)), {
      "X-AG-Credentials": "ApiKey mock-gateway-credentials",
    });

    const materialized = materializeModelEnvironment(request(GOLDEN));
    assert.equal(materialized.ok, true);
    assert.deepEqual(materialized.ok && materialized.environment, {});
  });

  it("seeds the run's redaction deny-set", () => {
    assert.ok(
      requestSecretValues(request(GOLDEN)).includes(
        "ApiKey mock-gateway-credentials",
      ),
    );
  });

  it("is absent, not empty, when the model is not reached through a gateway", () => {
    const direct = { ...GOLDEN, gatewayCredentials: undefined };
    assert.deepEqual(materializeGatewayHeaders(request(direct)), {});
  });

  it("refuses malformed header names and newline-bearing values", () => {
    for (const gatewayCredentials of [
      { header: "  ", value: "ApiKey something" },
      { header: "X-AG-Credentials", value: "" },
      { header: "X-AG-Credentials: injected", value: "ApiKey something" },
      { header: "X-AG-Credentials\r\nX-Injected", value: "ApiKey something" },
      {
        header: "X-AG-Credentials",
        value: "ApiKey something\r\nX-Injected: yes",
      },
    ]) {
      const result = materializeModelEnvironment(
        request({ ...GOLDEN, gatewayCredentials }),
      );
      assert.equal(result.ok, false);
    }
  });

  it("allows the normal HTTP API gateway route, which is loopback", () => {
    // Local development's API gateway is plain http to loopback, and D37 exempts exactly that
    // hop: it has no remote to leak a bearer to. This case used to assert a ROUTABLE
    // plain-http host (`http://gateway.example.com`) was accepted, which contradicted the SDK
    // producer's `test_plain_http_to_a_remote_host_is_refused` on the same URL — one leg
    // admitted what the other refused. That host now lives in the flag-gated block below.
    for (const baseUrl of [
      "http://localhost:8000/gateways",
      "http://127.0.0.1:8000/gateways",
      "http://host.docker.internal:8000/gateways",
    ]) {
      const normalApiRoute = materializeModelEnvironment(
        request({ ...GOLDEN, endpoint: { baseUrl } }),
      );
      assert.equal(normalApiRoute.ok, true, baseUrl);
    }
  });

  it("refuses provider credentials riding alongside a gateway credential", () => {
    const both = materializeModelEnvironment(
      request({
        ...GOLDEN,
        credentialMode: "env",
        credentials: [
          {
            binding: { kind: "environment", name: "OPENAI_API_KEY" },
            value: "sk-should-not-be-here",
            usage: "opaque_http",
          },
        ],
      }),
    );
    assert.equal(both.ok, false);
  });
});

describe("gateway credentials, per harness (WP13 Phase 2)", () => {
  const goldenRequest = request(GOLDEN);

  it("claude: carries the header and only the fixed non-secret selector", () => {
    const env: Record<string, string> = {};
    applyClaudeConnectionEnv(env, goldenRequest, "claude", () => {});
    assert.equal(
      env.ANTHROPIC_CUSTOM_HEADERS,
      "X-AG-Credentials: ApiKey mock-gateway-credentials",
    );
    assert.equal(env.ANTHROPIC_API_KEY, "agenta-gateway");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(env.MCP_PROTOCOL_NEGOTIATION, "auto");
  });

  it("pi: carries the header in models.json via $ENV indirection, and no raw value on disk", () => {
    const piRequest: AgentRunRequest = {
      ...goldenRequest,
      harness: "pi_core",
      connection: { mode: "agenta", slug: "gateway-conn" },
      model: "gpt-5.5",
    };
    const plan = buildPiModelConfigPlan(piRequest, {});
    assert.ok(plan);
    assert.deepEqual(plan.headers, {
      "X-AG-Credentials": "$AGENTA_GATEWAY_CREDENTIALS_VALUE",
    });
    assert.equal(plan.apiKey, "agenta-gateway");
    assert.equal(
      JSON.stringify(plan).includes("ApiKey mock-gateway-credentials"),
      false,
    );
  });

  it("claude never sees a provider API key on a gateway connection", () => {
    const env: Record<string, string> = {};
    applyClaudeConnectionEnv(env, goldenRequest, "claude", () => {});
    assert.equal(env.ANTHROPIC_API_KEY, "agenta-gateway");
    assert.notEqual(env.ANTHROPIC_API_KEY, GOLDEN.gatewayCredentials?.value);
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.ok(env.ANTHROPIC_CUSTOM_HEADERS);
  });

  it("claude: Bedrock through the gateway speaks Messages to the gateway, without Bedrock's betas", () => {
    // Bedrock's Messages endpoint answered Claude Code's newest betas with "Unexpected
    // value(s) ... for the `anthropic-beta` header", failing every turn; and
    // CLAUDE_CODE_USE_BEDROCK makes Claude Code call Bedrock itself, past the gateway.
    const env: Record<string, string> = {};
    applyClaudeConnectionEnv(
      env,
      request({ ...GOLDEN, provider: "anthropic", deployment: "bedrock" }),
      "claude",
      () => {},
    );
    assert.equal(env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, "1");
    assert.equal(env.CLAUDE_CODE_USE_BEDROCK, "0");
    assert.equal(env.ANTHROPIC_BASE_URL, GOLDEN.endpoint?.baseUrl);
  });

  it("claude: a custom Anthropic route through the gateway keeps every beta", () => {
    const env: Record<string, string> = {};
    applyClaudeConnectionEnv(
      env,
      request({ ...GOLDEN, provider: "anthropic", deployment: "custom" }),
      "claude",
      () => {},
    );
    assert.equal(env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, undefined);
  });

  it("claude: Bedrock reached without the gateway still drives Bedrock natively", () => {
    const env: Record<string, string> = {};
    applyClaudeConnectionEnv(
      env,
      request({
        ...GOLDEN,
        provider: "anthropic",
        deployment: "bedrock",
        endpoint: { baseUrl: undefined, region: "us-east-1" },
        gatewayCredentials: undefined,
      } as ModelConnection),
      "claude",
      () => {},
    );
    assert.equal(env.CLAUDE_CODE_USE_BEDROCK, "1");
    assert.equal(env.AWS_REGION, "us-east-1");
    assert.equal(env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS, undefined);
  });

  it("codex receives only the fixed selector placeholder on a gateway connection", () => {
    const env: Record<string, string> = {};
    applyCodexGatewayConnectionEnv(env, goldenRequest, "codex");
    assert.deepEqual(env, { OPENAI_API_KEY: "agenta-gateway" });
    assert.notEqual(env.OPENAI_API_KEY, GOLDEN.gatewayCredentials?.value);
  });
});

/**
 * Gateway credentials over plain http, from the runner's leg.
 *
 * The Python SDK (`connections/models.py`) applies the same rule: plain http only to loopback or
 * to the deployment's own api address. Each case sets `AGENTA_API_URL` and
 * `AGENTA_API_INTERNAL_URL` explicitly and restores them, because the ambient values belong to
 * whatever env file the shell loaded.
 */
describe("gateway credentials over plain http", () => {
  const LAN_API = "http://10.0.0.5/api";
  const LAN_ROUTE = "http://10.0.0.5/api/gateways/llms/standard/openai/v1";

  function withApi<T>(
    urls: { public?: string; internal?: string },
    run: () => T,
  ): T {
    const previous = {
      AGENTA_API_URL: process.env.AGENTA_API_URL,
      AGENTA_API_INTERNAL_URL: process.env.AGENTA_API_INTERNAL_URL,
    };
    const next = {
      AGENTA_API_URL: urls.public,
      AGENTA_API_INTERNAL_URL: urls.internal,
    };
    for (const [name, value] of Object.entries(next)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    try {
      return run();
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }

  function overHttp(baseUrl: string): ModelConnection {
    return {
      ...GOLDEN,
      endpoint: { ...GOLDEN.endpoint, baseUrl },
    } as ModelConnection;
  }

  it("is accepted to the deployment's own public api address", () => {
    withApi({ public: LAN_API }, () => {
      assert.equal(materializeModelEnvironment(request(overHttp(LAN_ROUTE))).ok, true);
      assert.deepEqual(materializeGatewayHeaders(request(overHttp(LAN_ROUTE))), {
        "X-AG-Credentials": "ApiKey mock-gateway-credentials",
      });
    });
  });

  it("is accepted to the in-network api address", () => {
    withApi({ public: LAN_API, internal: "http://api:8000" }, () => {
      const route = "http://api:8000/gateways/llms/standard/openai/v1";
      assert.equal(materializeModelEnvironment(request(overHttp(route))).ok, true);
    });
  });

  for (const [name, route] of [
    ["another host", "http://203.0.113.10/api/gateways/llms/standard/openai/v1"],
    ["the same host on another port", "http://10.0.0.5:8080/api/gateways/llms/standard/openai/v1"],
    ["a host that shares a prefix", "http://10.0.0.50/api/gateways/llms/standard/openai/v1"],
    ["a host that shares a suffix", "http://10.0.0.5.example.com/api/gateways/llms/standard/openai/v1"],
    ["user info before another host", "http://10.0.0.5@evil.example.com/api/gateways/llms/standard/openai/v1"],
    ["user info before the api host", "http://user:pass@10.0.0.5/api/gateways/llms/standard/openai/v1"],
  ] as const) {
    it(`is refused to ${name}`, () => {
      withApi({ public: LAN_API, internal: "http://api:8000" }, () => {
        const result = materializeModelEnvironment(request(overHttp(route)));
        assert.equal(result.ok, false);
        assert.equal(
          result.ok === false ? result.error : "",
          "gateway credentials require an effective HTTPS endpoint; serve the deployment over HTTPS",
        );
      });
    });
  }

  it("ignores the removed AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED that an older env file may still set", () => {
    // Mixed versions: an older services image composes the same route shape, and an env file
    // written for an older release may still set the removed flag. Neither changes the answer.
    process.env.AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED = "true";
    try {
      withApi({ public: LAN_API }, () => {
        assert.equal(materializeModelEnvironment(request(overHttp(LAN_ROUTE))).ok, true);
        const other = "http://203.0.113.10/api/gateways/llms/standard/openai/v1";
        assert.equal(materializeModelEnvironment(request(overHttp(other))).ok, false);
      });
    } finally {
      delete process.env.AGENTA_GATEWAYS_INSECURE_HTTP_ALLOWED;
    }
  });

  it("is refused when the api address is https", () => {
    withApi({ public: "https://10.0.0.5/api" }, () => {
      assert.equal(materializeModelEnvironment(request(overHttp(LAN_ROUTE))).ok, false);
    });
  });

  it("is refused without any api address", () => {
    withApi({}, () => {
      assert.equal(materializeModelEnvironment(request(overHttp(LAN_ROUTE))).ok, false);
    });
  });

  it("accepts an https gateway and keeps the loopback exemption", () => {
    withApi({}, () => {
      assert.equal(materializeModelEnvironment(request(GOLDEN)).ok, true);
      const loopback = overHttp("http://localhost:8680/api/gateways");
      assert.equal(materializeModelEnvironment(request(loopback)).ok, true);
    });
  });

  it("does not let the own address carry a provider secret over plain http", () => {
    withApi({ public: LAN_API }, () => {
      const providerSecretOverHttp = {
        ...GOLDEN,
        endpoint: { ...GOLDEN.endpoint, baseUrl: LAN_ROUTE },
        gatewayCredentials: undefined,
        credentialMode: "env",
        credentials: [
          {
            binding: { kind: "environment", name: "OPENAI_API_KEY" },
            value: "sk-provider",
            usage: "opaque_http",
          },
        ],
      } as unknown as ModelConnection;

      const result = materializeModelEnvironment(
        request(providerSecretOverHttp),
      );
      assert.equal(result.ok, false);
      assert.match(
        result.ok === false ? result.error : "",
        /opaque_http model credentials require an effective HTTPS endpoint/,
      );
    });
  });
});

describe("the native Gemini route on the wire", () => {
  it("arrives from the shared golden with its protocol, and Pi drives it with its Google client", () => {
    assert.equal(GEMINI_GOLDEN.protocol, "gemini");
    const plan = buildPiModelConfigPlan(
      {
        harness: "pi_core",
        connection: { mode: "agenta", slug: "agenta" },
        model: "openai/google/gemini-3.8-flash",
        modelConnection: GEMINI_GOLDEN,
      } as AgentRunRequest,
      {},
    );
    assert.equal(plan?.api, "google-generative-ai");
    assert.equal(
      (plan as { baseUrl: string }).baseUrl,
      "https://gateway.example.com/gateways/llms/builtin/agenta/v1beta",
    );
  });
});

