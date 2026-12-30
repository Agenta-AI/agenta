/**
 * Send a harness that runs on the runner to the model and MCP gateways over the in-network api hop.
 *
 * The platform writes the gateway routes into the run against the PUBLIC api base
 * (`PlatformConnection.gateway_base_url` in the SDK), because a Daytona sandbox can only reach the
 * public one. In-process Pi runs in the runner itself, and a `local` harness is a child process in
 * the runner's container: both reach the api directly at `AGENTA_API_INTERNAL_URL`, the same hop
 * the runner already uses for sessions and traces. Through the public base every gateway call
 * leaves the cluster and comes back in through the load balancer, a `localhost` public base points
 * at the runner itself, and a public name that only the users' network resolves (a VPN, for
 * example) does not resolve from the runner at all.
 *
 * Only a gateway route on the configured public base is moved, and only for a provider whose
 * harness runs on the runner. A model route is a gateway route when the request carries gateway
 * credentials; an MCP route is one by its path. Daytona runs, direct endpoints, and deployments
 * without an internal api base keep the route they were handed.
 *
 * The public proxy sets the client address headers of a request. The in-network hop has no proxy,
 * so a moved MCP route drops the ones its author configured.
 */

import { inNetworkApiRoute } from "../../apiBase.ts";
import { sandboxProviderTraits } from "../../config/runner-config.ts";
import type { AgentRunRequest } from "../../protocol.ts";
import { isOwnMcpGateway } from "../../tools/mcp-egress.ts";
import { resolveSandboxProviderId } from "./run-plan.ts";

type Log = (message: string) => void;

/** The headers the api reads a client address from (`api/oss/src/utils/client_ip.py`). */
const CLIENT_ADDRESS_HEADERS = new Set(["x-forwarded-for", "x-real-ip", "cf-connecting-ip"]);

/** Move `request`'s gateway routes onto the in-network hop. Called once, after sandbox routing. */
export function routeGatewayInNetwork(request: AgentRunRequest, log: Log = () => {}): void {
  const traits = sandboxProviderTraits(resolveSandboxProviderId(request));
  if (!traits.harnessInRunner && traits.commandsInRemoteSandbox) return;
  routeModelGateway(request, log);
  routeMcpGateways(request, log);
}

function routeModelGateway(request: AgentRunRequest, log: Log): void {
  const connection = request.modelConnection;
  const baseUrl = connection?.endpoint?.baseUrl;
  if (!connection?.gatewayCredentials || !baseUrl) return;
  const inNetwork = inNetworkApiRoute(baseUrl);
  if (!inNetwork) return;
  connection.endpoint = { ...connection.endpoint, baseUrl: inNetwork };
  log("[gateway-route] model gateway reached over the in-network api base");
}

function routeMcpGateways(request: AgentRunRequest, log: Log): void {
  let moved = 0;
  for (const server of request.mcpServers ?? []) {
    const url = server.connection?.url;
    if (!url || !URL.canParse(url) || !isOwnMcpGateway(url)) continue;
    const inNetwork = inNetworkApiRoute(url);
    if (!inNetwork) continue;
    const headers = Object.fromEntries(
      Object.entries(server.connection.headers ?? {}).filter(
        ([name]) => !CLIENT_ADDRESS_HEADERS.has(name.trim().toLowerCase()),
      ),
    );
    server.connection = { ...server.connection, url: inNetwork, headers };
    moved += 1;
  }
  if (moved) log(`[gateway-route] ${moved} MCP server(s) reached over the in-network api base`);
}
