import { ownApiBasePaths } from "../apiBase.ts";
import { tenantDispatcher } from "./ssrf-guard.ts";

const GATEWAY_MCP_ROUTE = "/gateways/mcps/";

export function isOwnMcpGateway(rawUrl: string): boolean {
  const parsed = new URL(rawUrl);
  return (
    !parsed.username &&
    !parsed.password &&
    // URL drops tab, LF and CR, reads a backslash as a slash and normalizes encoded dot
    // segments, so check the original string.
    !/[\t\n\r\\]/.test(rawUrl) &&
    !/%2f|%5c|%2e%2e/i.test(rawUrl.split(/[?#]/, 1)[0]) &&
    ownApiBasePaths(parsed.origin).some((path) =>
      parsed.pathname.startsWith(path + GATEWAY_MCP_ROUTE),
    )
  );
}

export function mcpFetchOptions(url: string) {
  return isOwnMcpGateway(url) ? {} : { dispatcher: tenantDispatcher("mcp") };
}
