import { runWithRequestApiBase } from "../../src/apiBase.ts";
import { claimAttachments } from "../../src/sessions/attachments.ts";
import { createServer } from "node:http";
import { once } from "node:events";
import net, { type AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { probeMcpServerHandshake } from "../../src/engines/sandbox_agent/mcp-handshake.ts";
import { validateUserMcpUrl } from "../../src/engines/sandbox_agent/mcp.ts";
import { tenantDispatcher } from "../../src/tools/ssrf-guard.ts";
import { exportOtlpBytes } from "../../src/tracing/otlp-bytes-export.ts";

const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({ lookup }));

const publicIp = { address: "93.184.216.34", family: 4 };
const loopback = { address: "127.0.0.1", family: 4 };

function probe(url: string) {
  return probeMcpServerHandshake({
    name: "test",
    connection: { type: "http", url },
  });
}

async function listen() {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.method + " " + req.url);
    req.resume();
    if (req.url === "/redirect") {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/private` });
    } else if (req.url === "/session" && req.method === "POST") {
      res.setHeader("mcp-session-id", "test");
    }
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const origin = "http://127.0.0.1:" + port;
  return {
    requests,
    origin,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

beforeEach(() => {
  vi.stubEnv("AGENTA_INSECURE_EGRESS_ALLOWED", "false");
  vi.stubEnv("AGENTA_AGENT_MCPS_HOST_ALLOWLIST", "");
  lookup.mockReset().mockResolvedValue([loopback]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("checks the address of an MCP server when the connection opens", async () => {
  lookup.mockResolvedValueOnce([publicIp]);
  const url = "https://server.test/mcp";
  expect(await validateUserMcpUrl(url)).toBeUndefined();
  expect(await probe(url)).toMatchObject({
    reasonCode: "handshake_unreachable",
  });
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("passes the first lookup's public address to the socket without resolving again", async () => {
  lookup.mockResolvedValueOnce([publicIp]);
  // Stop the connection at Node's socket boundary, without sending traffic.
  const blockList = new net.BlockList();
  blockList.addAddress(publicIp.address);
  const connect = net.connect;
  const seen: string[] = [];
  vi.spyOn(net, "connect").mockImplementationOnce(((
    options: net.TcpNetConnectOpts,
  ) =>
    connect({ ...options, blockList }).on("lookup", (_err, address) =>
      seen.push(address),
    )) as typeof net.connect);
  await expect(
    fetch("http://pin.test/", { dispatcher: tenantDispatcher("mcp") }),
  ).rejects.toThrow();
  expect(seen).toEqual([publicIp.address]);
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("refuses the whole answer if a fallback address is private", async () => {
  lookup.mockResolvedValueOnce([publicIp, loopback]);
  await expect(
    fetch("http://mixed.test/", { dispatcher: tenantDispatcher() }),
  ).rejects.toMatchObject({
    cause: { message: expect.stringContaining("blocked IP") },
  });
});

it.each(["10.0.0.5", "[::ffff:127.0.0.1]", "[::1]"])(
  "rejects literal %s before opening a socket",
  async (host) => {
    const connect = vi.spyOn(net, "connect");
    await expect(
      fetch("http://" + host + "/", { dispatcher: tenantDispatcher("mcp") }),
    ).rejects.toMatchObject({ cause: { message: "host is not allowed" } });
    expect(connect).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  },
);

it("ends a stalled lookup after ten seconds, and names the reason", async () => {
  vi.useFakeTimers();
  try {
    lookup.mockReturnValue(new Promise(() => {}));
    const answer = validateUserMcpUrl("https://timeout.test/mcp");
    const settled = vi.fn();
    void answer.then(settled);
    await vi.advanceTimersByTimeAsync(9_900);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(await answer).toContain("could not be resolved");
  } finally {
    vi.useRealTimers();
  }
});

it("does not reuse a permissive keep-alive connection after the setting changes", async ({
  onTestFinished,
}) => {
  const { origin, requests, close } = await listen();
  onTestFinished(close);
  vi.stubEnv("AGENTA_INSECURE_EGRESS_ALLOWED", "true");
  expect(await probe(origin + "/")).toBeUndefined();
  vi.stubEnv("AGENTA_INSECURE_EGRESS_ALLOWED", "false");
  expect(await probe(origin + "/")).toMatchObject({
    reasonCode: "handshake_unreachable",
  });
  expect(requests).toEqual(["POST /"]);
});

it("pins allow-listed MCP requests and keeps OTLP out of their pool", async ({
  onTestFinished,
}) => {
  const { origin, requests, close } = await listen();
  onTestFinished(close);
  vi.stubEnv("AGENTA_AGENT_MCPS_HOST_ALLOWLIST", "allowed.test");
  const url = origin.replace("127.0.0.1", "allowed.test");
  expect(await probe(url + "/session")).toBeUndefined();
  expect(lookup).toHaveBeenCalled();
  const result = await exportOtlpBytes({
    body: new Uint8Array([1]),
    target: { endpoint: url + "/traces", authorization: () => undefined },
    diagnostics: { traceId: "a".repeat(32) },
  });
  expect(result.outcome).toBe("failed");
  expect(requests).toEqual(["POST /session", "DELETE /session"]);
});

it("exempts only the gateway path on the configured API", async ({
  onTestFinished,
}) => {
  const { origin, requests, close } = await listen();
  onTestFinished(close);
  vi.stubEnv("AGENTA_API_URL", origin + "/api");
  expect(
    await probe(origin + "/api/gateways/mcps/custom/test"),
  ).toBeUndefined();
  expect(await probe(origin + "/api/other")).toMatchObject({
    reasonCode: "handshake_unreachable",
  });
  expect(requests).toEqual(["POST /api/gateways/mcps/custom/test"]);
});

it("stops at a redirect to a private address", async ({ onTestFinished }) => {
  const { origin, requests, close } = await listen();
  onTestFinished(close);
  vi.stubEnv("AGENTA_AGENT_MCPS_HOST_ALLOWLIST", "redirect.test");
  expect(
    await probe(origin.replace("127.0.0.1", "redirect.test") + "/redirect"),
  ).toMatchObject({ status: 302 });
  expect(requests).toEqual(["POST /redirect"]);
});

it("guards an API base inferred from telemetry while preserving configured API requests", async ({
  onTestFinished,
}) => {
  const { origin, requests, close } = await listen();
  onTestFinished(close);
  vi.stubEnv("AGENTA_API_URL", "");
  vi.stubEnv("AGENTA_API_INTERNAL_URL", "");
  const claim = () => claimAttachments("session", ["attachment"], () => "test");
  expect(await runWithRequestApiBase(origin, claim)).toBe(false);
  expect(requests).toEqual([]);
  vi.stubEnv("AGENTA_API_INTERNAL_URL", origin);
  expect(await claim()).toBe(true);
  expect(requests).toEqual(["POST /sessions/attachments/reference"]);
});
