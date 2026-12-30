import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The API base for runner→API calls (sessions, mounts, interactions).
 *
 * `AGENTA_API_INTERNAL_URL` is the direct in-network hop (`http://api:8000`) — the runner's
 * preferred route. `AGENTA_API_URL` is the platform-wide PUBLIC base (`http://<host>/api`,
 * proxy-shaped) and only a fallback: inside a container, a `localhost`-shaped public URL is
 * unreachable, which is why the two must stay distinct env vars. When neither is set, the base
 * inferred from a request's telemetry is scoped to that request (not a process global), so
 * concurrent requests with different bases never bleed into each other.
 *
 * A request chooses the inferred base, so it can name an external collector. The runner sends its
 * own token only to `trustedApiBase()`: the env base, or the fixed `http://api:8000` default.
 */
const requestApiBase = new AsyncLocalStorage<string>();

const DEFAULT_API_BASE = "http://api:8000";

/** Run `fn` with `base` as this request's inferred API base. */
export function runWithRequestApiBase<T>(base: string, fn: () => T): T {
  return requestApiBase.run(base, fn);
}

/**
 * An api base env var, or undefined when it is unset, empty or whitespace only. Compose and Helm
 * pass an unset variable through as `""`, and `??` does not treat that as unset.
 */
export function envApiUrl(
  name: "AGENTA_API_INTERNAL_URL" | "AGENTA_API_URL",
): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function configuredApiBase(): string | undefined {
  return envApiUrl("AGENTA_API_INTERNAL_URL") ?? envApiUrl("AGENTA_API_URL");
}

// Trim trailing slashes off the BASE only: callers append paths, and collection
// endpoints keep their own trailing slash (`${base}/sessions/streams/`).
export function trimBase(base: string): string {
  return base.replace(/\/+$/, "");
}

/** The API base that no request can choose: the env base, or the fixed default. */
export function trustedApiBase(): string {
  return trimBase(configuredApiBase() ?? DEFAULT_API_BASE);
}

export function apiBase(): string {
  return trimBase(
    configuredApiBase() ?? requestApiBase.getStore() ?? DEFAULT_API_BASE,
  );
}

/**
 * Hosts the platform rewrites to `host.docker.internal` before it dispatches a run. Must equal the
 * hosts both copies of `parse_url` rewrite (`sdks/python/agenta/sdk/utils/helpers.py` and
 * `api/oss/src/utils/helpers.py`), or the runner stops recognizing its own API.
 */
export const BRIDGE_REWRITTEN_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
]);

/**
 * The origins a gateway route on the PUBLIC api base can have. The SDK writes a local public host
 * as `host.docker.internal` (see `BRIDGE_REWRITTEN_HOSTS`), so that alias counts too.
 */
function publicApiOrigins(base: URL): string[] {
  const origins = [base.origin];
  if (BRIDGE_REWRITTEN_HOSTS.has(base.hostname)) {
    const alias = new URL(base.href);
    alias.hostname = "host.docker.internal";
    origins.push(alias.origin);
  }
  return origins;
}

/**
 * `url` moved onto the in-network hop, when it is a route on this deployment's public api base.
 *
 * The platform composes the gateway routes it hands a run against the PUBLIC base, because a
 * Daytona sandbox has no route to the in-network one. A harness that runs on the runner does
 * have that route, and through the public base its calls leave the cluster, cross the NAT and
 * the load balancer, and come back in, or never arrive when the public host is `localhost`. Only
 * an exact route on the configured public base is moved: same origin (see `publicApiOrigins`),
 * and a path at or under the base's path. Undefined when either base is unset or `url` is
 * anything else.
 */
export function inNetworkApiRoute(url: string): string | undefined {
  const internal = envApiUrl("AGENTA_API_INTERNAL_URL");
  const publicBase = envApiUrl("AGENTA_API_URL");
  if (!internal || !publicBase) return undefined;
  let target: URL;
  let base: URL;
  try {
    target = new URL(url);
    base = new URL(publicBase);
    new URL(internal);
  } catch {
    return undefined;
  }
  if (!publicApiOrigins(base).includes(target.origin) || target.username || target.password) {
    return undefined;
  }
  const basePath = trimBase(base.pathname);
  if (target.pathname !== basePath && !target.pathname.startsWith(`${basePath}/`)) {
    return undefined;
  }
  return `${trimBase(internal)}${target.pathname.slice(basePath.length)}${target.search}`;
}

/**
 * Is `url` on this deployment's own api: the public base (`AGENTA_API_URL`, see
 * `publicApiOrigins`) or the in-network hop (`AGENTA_API_INTERNAL_URL`)? The operator chose both
 * addresses for the whole install, so a gateway credential may travel to them over plain http.
 */
export function isOwnApiEndpoint(url: string | undefined): boolean {
  if (!url) return false;
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.username || target.password) return false;
  return ownApiBasePaths(target.origin).length > 0;
}

// Gateway identity needs only the origin and path. Never forward URL credentials,
// query parameters or fragments to the sandbox.
export function gatewayApiBases(): Record<string, string> {
  const bases: Record<string, string> = {};
  for (const name of ["AGENTA_API_URL", "AGENTA_API_INTERNAL_URL"] as const) {
    const value = envApiUrl(name);
    if (!value || !URL.canParse(value)) continue;
    const base = new URL(value);
    if (base.protocol === "http:" || base.protocol === "https:") {
      bases[name] = base.origin + trimBase(base.pathname);
    }
  }
  return bases;
}

export function ownApiBasePaths(origin: string): string[] {
  const paths: string[] = [];
  for (const [name, value] of Object.entries(gatewayApiBases())) {
    const base = new URL(value);
    const origins = name === "AGENTA_API_URL" ? publicApiOrigins(base) : [base.origin];
    if (origins.includes(origin)) paths.push(trimBase(base.pathname));
  }
  return paths;
}
