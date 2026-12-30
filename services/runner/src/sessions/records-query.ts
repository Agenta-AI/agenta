/**
 * Read side of the session record log: fetch a session's durable records so the runner can
 * reconstruct prior conversation server-side (see `reconstruct.ts`). Mirrors `persist.ts`'s
 * ingest client — same apiBase + run-credential auth, project scope resolved server-side.
 */

import { fetchApi } from "../tools/api-fetch.ts";
import { fetchControlPlane } from "./control-plane-fetch.ts";
import { apiBase } from "../apiBase.ts";
import { envTimerMs } from "../env.ts";
import type { SessionRecordRow } from "./reconstruct.ts";
import { accessDeniedError, isAccessDeniedStatus } from "./access-denied.ts";

function log(msg: string): void {
  process.stderr.write(`[sessions/records-query] ${msg}\n`);
}

/** Bound the reconstruction fetch: it sits on the turn's critical path (the prompt waits on it),
 * so a stalled query must fail fast to the inbound-history fallback rather than hang on Undici's
 * long request-level timeout. */
const DEFAULT_QUERY_TIMEOUT_MS = 5_000;

/** Env-overridable for ops tuning; read at call time so it can be tuned per test. The floor
 * matters here: a timeout that resolved to 0 would abort every query on the spot, silently
 * pinning reconstruction to the inbound-history fallback. */
function queryTimeoutMs(): number {
  return envTimerMs(
    "AGENTA_SESSIONS_RECORDS_QUERY_TIMEOUT_MS",
    DEFAULT_QUERY_TIMEOUT_MS,
    { min: 1, log },
  );
}

/** A session's record log, and whether any runner reported that it lost a record. */
export interface SessionRecordLog {
  records: SessionRecordRow[];
  recordsIncomplete: boolean;
}

/**
 * Fetch a session's durable record log, ordered for reconstruction (the endpoint returns records
 * by ingest time, then per-turn `record_index`). Returns `null` on failure so the caller can fall
 * back to the inbound history rather than run with an empty context.
 *
 * Throws the `access_denied` public error on 403: the caller lost access to the project, which
 * is not an unreadable log, and the turn must say so.
 */
export async function fetchSessionRecords(
  sessionId: string,
  auth: () => string,
): Promise<SessionRecordLog | null> {
  const url = `${apiBase()}/sessions/records/query`;
  let denied = false;
  try {
    const res = await fetchControlPlane(
      (signal) =>
        fetchApi(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: auth(),
          },
          body: JSON.stringify({ session_id: sessionId }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(queryTimeoutMs())]),
        }),
    );
    // Prefixed so a runner-side 401 is distinguishable from a provider refusal; see
    // `RUNNER_INTERNAL_401` in engines/sandbox_agent/errors.ts.
    if (!res.ok) {
      denied = isAccessDeniedStatus(res.status);
      await res.body?.cancel().catch(() => {});
      throw new Error(`session records query failed: HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      records?: SessionRecordRow[];
      records_incomplete?: boolean;
    };
    return {
      records: Array.isArray(body?.records) ? body.records : [],
      recordsIncomplete: body?.records_incomplete === true,
    };
  } catch (err) {
    const detail = String(err instanceof Error ? err.message : err).slice(
      0,
      120,
    );
    log(`query FAILED session=${sessionId}: ${detail}`);
    if (denied) throw accessDeniedError();
    return null;
  }
}
