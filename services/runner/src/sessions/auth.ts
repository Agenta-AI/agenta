/**
 * Runner-side credential refresh.
 *
 * The runner authenticates session calls AS the invoke caller, using the ephemeral Secret
 * token it received (≈15-min TTL). A session-owned turn can outlive that, so the watchdog
 * periodically re-checks to mint a fresh-expiry token: `/access/permissions/check` always
 * re-mints a Secret and returns it under `credentials`, so it doubles as a refresh.
 */

import { fetchApi } from "../tools/api-fetch.ts";
import { trimBase, trustedApiBase } from "../apiBase.ts";

function log(msg: string): void {
  process.stderr.write(`[sessions/auth] ${msg}\n`);
}

export const DEFAULT_CREDENTIAL_REFRESH_TIMEOUT_MS = 30_000;

/**
 * Exchange a still-valid credential for a fresh one via `/access/permissions/check`.
 * Returns the new `Authorization` value, or null on failure (caller keeps the old one).
 */
export async function refreshCredential(
  apiBase: string,
  authorization: string,
  timeoutMs: number = DEFAULT_CREDENTIAL_REFRESH_TIMEOUT_MS,
): Promise<string | null> {
  // The fetch signal also aborts `res.json()`, so a stalled body cannot hold the lease.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${apiBase}/access/permissions/check?action=run_service&resource_type=service`;
    const res = await fetchApi(url, {
      headers: { authorization },
      signal: controller.signal,
    });
    if (!res.ok) {
      log(`refresh HTTP ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { credentials?: string };
    return body.credentials ?? null;
  } catch (err) {
    log(
      `refresh failed: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The shared runner token for a call to `base`, the base the caller actually posts to. It is
 * undefined when the process has none, or when `base` is not `trustedApiBase()`. The decision
 * follows the destination, not the async context, so a call that leaves the request scope with a
 * base it captured inside (a meter's final flush on `/kill`) still sends no token to a base a
 * request chose.
 */
export function runnerToken(base: string): string | undefined {
  if (trimBase(base) !== trustedApiBase()) return undefined;
  return process.env.AGENTA_RUNNER_TOKEN?.trim() || undefined;
}

/** `runnerToken(base)` as a header that rides beside the caller's credential, or no header. */
export function runnerTokenHeader(base: string): Record<string, string> {
  const token = runnerToken(base);
  return token ? { "x-agenta-runner-token": token } : {};
}

export const DEFAULT_PLATFORM_CREDENTIAL_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

export interface PlatformCredentialLease {
  credential: () => string;
  /** The credential the lease started from. */
  seed: string;
  release: () => void;
}

/** The read side of a lease, as long-turn consumers receive it. */
export type PlatformCredentialSource = Pick<
  PlatformCredentialLease,
  "credential" | "seed"
>;

/**
 * Keep one Agenta platform credential fresh for the lifetime of a runner-owned operation.
 *
 * The lease is deliberately target-agnostic: callers create it only after classifying the
 * destination as Agenta ingest. External collector credentials must never enter this exchange.
 * Refresh is proactive, bounded to one in-flight request, and fail-open: a failed refresh keeps
 * the last credential so tracing or session cleanup never changes agent-result semantics.
 */
export function startPlatformCredentialLease(
  baseUrl: string,
  authorization: string,
  options: {
    intervalMs?: number;
    refresh?: typeof refreshCredential;
  } = {},
): PlatformCredentialLease {
  let credential = authorization;
  let released = false;
  let refreshInFlight = false;
  const refresh = options.refresh ?? refreshCredential;
  const intervalMs =
    options.intervalMs ?? DEFAULT_PLATFORM_CREDENTIAL_REFRESH_INTERVAL_MS;

  if (!credential) {
    return { credential: () => credential, seed: authorization, release: () => {} };
  }

  const interval = setInterval(() => {
    if (released || refreshInFlight) return;
    refreshInFlight = true;
    void refresh(baseUrl, credential)
      .then((fresh) => {
        if (!released && fresh) credential = fresh;
      })
      .catch((err) => {
        log(
          `refresh failed: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`,
        );
      })
      .finally(() => {
        refreshInFlight = false;
      });
  }, intervalMs);
  interval.unref?.();

  return {
    credential: () => credential,
    seed: authorization,
    release: () => {
      released = true;
      clearInterval(interval);
    },
  };
}
