/**
 * Does a fresh Daytona sandbox reach the model gateway its harness will call?
 *
 * The gateway route is composed on the deployment's PUBLIC api address, which the operator
 * chose for browsers and which a remote sandbox may not resolve or reach at all (a LAN name, a
 * firewall). Without this check the run starts and the harness fails on its first model call
 * with a transport error that names neither the address nor the setting. One request from inside
 * the sandbox before the harness starts turns that into one message.
 *
 * Any HTTP status counts as reachable: the request carries no credential, so the gateway answers
 * 401 or 404 and that is enough. curl writes `000` when no answer came (DNS, refused connection,
 * TLS, the time limit). It does not follow redirects. A failure of the exec channel itself, or
 * output this module cannot read, proceeds: the check must not fail a run it cannot judge.
 */

import {
  throwIfAcquireAborted,
  waitForAcquire,
} from "../../environment/acquire-abort.ts";
import type { PreflightSandbox } from "./credential-preflight.ts";
import { SandboxUnreachableGatewayError } from "./errors.ts";

export const GATEWAY_REACHABILITY_TIMEOUT_S = 10;

/** The curl arguments, passed without a shell so the route needs no quoting. */
export function gatewayReachabilityArgs(url: string): string[] {
  return [
    "-s",
    "-o",
    "/dev/null",
    "-m",
    String(GATEWAY_REACHABILITY_TIMEOUT_S),
    "-w",
    "%{http_code}",
    url,
  ];
}

/** Throws `SandboxUnreachableGatewayError` when the sandbox got no HTTP answer from `url`. */
export async function assertSandboxReachesGateway(input: {
  sandbox: PreflightSandbox;
  url: string;
  signal?: AbortSignal;
  log: (message: string) => void;
}): Promise<void> {
  let stdout: string | undefined;
  try {
    const result = await waitForAcquire(
      () =>
        input.sandbox.runProcess({
          command: "curl",
          args: gatewayReachabilityArgs(input.url),
          timeoutMs: (GATEWAY_REACHABILITY_TIMEOUT_S + 4) * 1000,
        }),
      input.signal,
    );
    stdout = result?.stdout;
  } catch (error) {
    throwIfAcquireAborted(input.signal);
    input.log(
      `[gateway-reachability] check errored, proceeding: ${String(
        error instanceof Error ? error.message : error,
      ).slice(0, 120)}`,
    );
    return;
  }
  const status = (stdout ?? "").trim();
  if (status === "000") {
    throw new SandboxUnreachableGatewayError(new URL(input.url).origin);
  }
  if (!/^\d{3}$/.test(status)) {
    input.log("[gateway-reachability] unreadable check output, proceeding");
  }
}
