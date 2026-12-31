/** External HTTP MCP conversion, typed credential materialization, and SSRF policy. */
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import assert from "node:assert/strict";

import { toAcpMcpServers } from "../../src/engines/sandbox_agent.ts";
import {
  validateUserMcpServers,
  type McpServerHttp,
} from "../../src/engines/sandbox_agent/mcp.ts";
import type { McpServerConfig } from "../../src/protocol.ts";

const dnsLookupMock = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup: dnsLookupMock }));

const credential = (name = "Authorization", value = "Bearer secret") => ({
  binding: { kind: "header" as const, name },
  value,
  usage: "opaque_http" as const,
});

const http = (
  url: string,
  headers: Record<string, string> = { Authorization: "Bearer secret" },
): McpServerConfig[] => [
  {
    name: "s",
    connection: { type: "http", url, headers },
    policy: { tools: { mode: "all" } },
  },
];

describe("toAcpMcpServers", () => {
  it("maps empty input to []", async () => {
    assert.deepEqual(await toAcpMcpServers(undefined), [], "undefined -> []");
    assert.deepEqual(await toAcpMcpServers([]), [], "[] -> []");
  });

  it("delivers an HTTP server with resolved headers", async () => {
    const servers = http("https://93.184.216.34/sse", {
      Authorization: "Bearer secret-token-value",
    });
    servers[0].name = "linear";
    const out = await toAcpMcpServers(servers);

    assert.equal(out.length, 1, "one server delivered");
    const server = out[0] as McpServerHttp;
    assert.equal(server.type, "http", "ACP http variant");
    assert.equal(server.name, "linear");
    assert.equal(server.url, "https://93.184.216.34/sse");
    assert.deepEqual(
      server.headers,
      [{ name: "Authorization", value: "Bearer secret-token-value" }],
      "resolved header is delivered to ACP",
    );
  });

  it("combines public headers and secret credential bindings only at the ACP boundary", async () => {
    const out = await toAcpMcpServers([
      {
        name: "linear",
        connection: {
          type: "http",
          url: "https://93.184.216.34:8443/sse",
          headers: { "X-Client": "agenta" },
          credentials: [
            credential("Authorization", "Bearer secret-token-value"),
          ],
        },
        policy: { tools: { mode: "all" } },
      },
    ]);
    const server = out[0] as McpServerHttp;
    assert.equal(
      server.url,
      "https://93.184.216.34:8443/sse",
      "exact URL and port preserved",
    );
    assert.deepEqual(server.headers, [
      { name: "X-Client", value: "agenta" },
      { name: "Authorization", value: "Bearer secret-token-value" },
    ]);
  });

  it("delivers an http server with no secrets as an empty header list", async () => {
    const out = await toAcpMcpServers(http("https://93.184.216.34/sse", {}));
    const server = out[0] as McpServerHttp;
    assert.equal(server.type, "http");
    assert.deepEqual(server.headers, [], "no headers stays empty");
  });

  it("skips a url-less server and still delivers the valid one", async () => {
    const out = await toAcpMcpServers([
      {
        name: "remote",
        connection: {
          type: "http",
          url: "https://93.184.216.34/mcp",
          credentials: [credential("X-Api-Key", "k-secret")],
        },
        policy: { tools: { mode: "all" } },
      },
      // A url-less server was never deliverable and is skipped, not fatal.
      {
        name: "no-url",
        connection: { type: "http" },
        policy: { tools: { mode: "all" } },
      } as unknown as McpServerConfig,
    ]);
    assert.deepEqual(
      out.map((server) => server.name),
      ["remote"],
    );
  });
});

describe("validateUserMcpServers structural validation", () => {
  const server = (
    connection: Partial<McpServerConfig["connection"]>,
  ): McpServerConfig[] => [
    {
      name: "s",
      connection: {
        type: "http",
        url: "https://93.184.216.34",
        ...connection,
      },
      policy: { tools: { mode: "all" } },
    },
  ];

  it("requires a url", async () => {
    await assert.rejects(
      () =>
        validateUserMcpServers([
          {
            name: "no-url",
            connection: { type: "http" },
            policy: { tools: { mode: "all" } },
          } as unknown as McpServerConfig,
        ]),
      /requires url/,
    );
  });

  it("rejects empty or malformed credentials and headers", async () => {
    const cases: McpServerConfig[][] = [
      server({ headers: { "": "x" } }),
      server({ headers: { X: "" } }),
      server({ credentials: [credential("", "secret")] }),
      server({ credentials: [credential("X", "")] }),
      server({
        credentials: [
          { ...credential("X", "secret"), usage: "environment" as never },
        ],
      }),
      server({
        credentials: [
          {
            ...credential("X", "secret"),
            binding: { kind: "environment" as never, name: "X" },
          },
        ],
      }),
    ];
    for (const servers of cases)
      await assert.rejects(() => validateUserMcpServers(servers));
  });

  it("rejects duplicate public and secret bindings case-insensitively", async () => {
    await assert.rejects(
      () =>
        validateUserMcpServers(
          server({
            headers: { Authorization: "public" },
            credentials: [credential("authorization", "secret")],
          }),
        ),
      /duplicate HTTP MCP header binding/,
    );
  });

  it("accepts a well-formed credentialed server", async () => {
    await assert.doesNotReject(() =>
      validateUserMcpServers(
        server({
          headers: { "X-Client": "agenta" },
          credentials: [credential()],
        }),
      ),
    );
  });
});

describe("toAcpMcpServers SSRF guard (http url scheme/host)", () => {
  const previousAllowlist = process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST;
  beforeEach(() => {
    process.env.AGENTA_INSECURE_EGRESS_ALLOWED = "false";
  });
  afterEach(() => {
    delete process.env.AGENTA_INSECURE_EGRESS_ALLOWED;
    if (previousAllowlist === undefined)
      delete process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST;
    else process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST = previousAllowlist;
  });

  describe("MCP gateway routes", () => {
    beforeEach(() => {
      vi.stubEnv("AGENTA_API_URL", "http://localhost/api/");
      vi.stubEnv("AGENTA_API_INTERNAL_URL", "http://api:8000");
      vi.stubEnv("AGENTA_AGENT_MCPS_HOST_ALLOWLIST", "");
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each(["http://localhost/api", "http://api:8000"])(
      "allows an HTTP gateway route on %s",
      async (base) => {
        await validateUserMcpServers(http(`${base}/gateways/mcps/demo`));
      },
    );

    it.each([
      "http://localhost/api/direct",
      "http://localhost/api/gateways/mcps/..%2Fx",
      "http://localhost/api/gateways/mcps/..%5cx",
      "http://localhost/api/gateways/mcps/%2e%2e/x",
      "http://localhost/api/gateways/mcps/demo/%2E%2e/x",
      "http://localhost/api/gateways/mcps/..%2\tfx",
      "http://localhost/api/gateways/mcps/..%\n2fx",
      "http://localhost/api/gateways/mcps/..%5\rcx",
      "http://localhost/api/other/gateways/mcps/demo",
      "http://localhost/gateways/mcps/demo",
      "http://api:8000/api/gateways/mcps/demo",
      "http://other/api/gateways/mcps/demo",
      "http://x@localhost/api/gateways/mcps/demo",
      "http://localhost\\api\\gateways\\mcps\\demo",
      "http://localhost:8080/api/gateways/mcps/demo",
      "http://api:8001/api/gateways/mcps/demo",
      "http://localhost.example/api/gateways/mcps/demo",
      "http://localhost/api.example/gateways/mcps/demo",
    ])("still checks %s", async (url) => {
      await assert.rejects(
        () => validateUserMcpServers(http(url)),
        /must use https/,
      );
    });
  });

  it("rejects a non-https url (the secret would ride in clear text)", async () => {
    await assert.rejects(
      () => toAcpMcpServers(http("http://93.184.216.34/sse")),
      /must use https/,
    );
  });

  it("rejects the cloud metadata host (169.254.169.254)", async () => {
    await assert.rejects(
      () => toAcpMcpServers(http("https://169.254.169.254/latest/meta-data/")),
      /internal\/metadata host/,
    );
  });

  it("rejects localhost and loopback / private literals", async () => {
    for (const url of [
      "https://localhost/mcp",
      "https://127.0.0.1/mcp",
      "https://10.0.0.5/mcp",
      "https://192.168.1.10/mcp",
      "https://172.16.4.4/mcp",
      "https://[::1]/mcp",
    ]) {
      await assert.rejects(
        () => toAcpMcpServers(http(url)),
        /internal\/metadata host/,
        `should reject ${url}`,
      );
    }
  });

  it("rejects hex/octal/integer IPv4 and IPv4-mapped IPv6 evasions", async () => {
    for (const url of [
      "https://0x7f000001/mcp", // hex IPv4 -> 127.0.0.1
      "https://017700000001/mcp", // octal IPv4 -> 127.0.0.1
      "https://2130706433/mcp", // integer IPv4 -> 127.0.0.1
      "https://[::ffff:127.0.0.1]/mcp", // IPv4-mapped IPv6 loopback
      "https://[::ffff:169.254.169.254]/mcp", // IPv4-mapped IPv6 metadata host
    ]) {
      await assert.rejects(
        () => toAcpMcpServers(http(url)),
        /internal\/metadata host/,
        `should reject ${url}`,
      );
    }
  });

  it.each([
    "%38.8",
    "８.８",
    "８.８.８.８",
    "8.0x.0.8",
    "%30x08.8.8.8",
    "0x08.8.8.8",
    "0x08.8.8.8.",
    "user:pass@0x08.8.8.8:443",
    "[::1]:443",
  ])("rejects %s before allowing 8.8.8.8", async (authority) => {
    process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST = "8.8.8.8";
    await assert.rejects(
      () => validateUserMcpServers(http(`https://${authority}/mcp`)),
      /internal\/metadata host/,
    );
  });

  it("skips the IPv4 spelling check when insecure egress is enabled", async () => {
    process.env.AGENTA_INSECURE_EGRESS_ALLOWED = "true";
    await validateUserMcpServers(http("https://0x08.8.8.8/mcp"));
  });

  it("allows a public IPv4 literal with a trailing dot without DNS", async () => {
    delete process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST;
    dnsLookupMock.mockClear();
    await validateUserMcpServers(http("https://8.8.8.8./mcp"));
    assert.equal(dnsLookupMock.mock.calls.length, 0);
  });

  it.each([
    "8.8.8.8",
    "8.8.8.8.",
    "%38.8.8.8",
    "8.8.8.8:8443",
    "user:pass@8.8.8.8:443",
  ])("allows the canonical allowlisted host in %s", async (authority) => {
    process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST = "8.8.8.8";
    await validateUserMcpServers(http(`https://${authority}/mcp`));
  });

  it("rejects a malformed url", async () => {
    await assert.rejects(
      () => toAcpMcpServers(http("not a url")),
      /not a valid URL/,
    );
  });

  it("allows a public ip literal unchanged", async () => {
    const out = await toAcpMcpServers(http("https://93.184.216.34/sse"));
    assert.equal(out.length, 1);
    assert.equal((out[0] as McpServerHttp).url, "https://93.184.216.34/sse");
  });

  it("guards a credentialed server the same way (typed credentials ride headers)", async () => {
    await assert.rejects(
      () =>
        toAcpMcpServers([
          {
            name: "s",
            connection: {
              type: "http",
              url: "https://169.254.169.254/mcp",
              credentials: [credential()],
            },
            policy: { tools: { mode: "all" } },
          },
        ]),
      /internal\/metadata host/,
    );
  });

  it("allowlist opts a host out of the https + internal-host checks", async () => {
    process.env.AGENTA_AGENT_MCPS_HOST_ALLOWLIST = "localhost,10.0.0.5";
    // http://localhost is normally rejected twice over (non-https + internal); allowlisted -> ok.
    const out = await toAcpMcpServers(http("http://localhost:9000/mcp"));
    assert.equal(out.length, 1, "allowlisted host is delivered");
    assert.equal((out[0] as McpServerHttp).url, "http://localhost:9000/mcp");
    // A private IP literal in the allowlist is also permitted.
    assert.equal(
      (await toAcpMcpServers(http("https://10.0.0.5/mcp"))).length,
      1,
      "allowlisted private literal delivered",
    );
    // A host NOT in the allowlist is still rejected.
    await assert.rejects(
      () => toAcpMcpServers(http("https://127.0.0.1/mcp")),
      /internal\/metadata host/,
    );
  });
});
