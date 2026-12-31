/**
 * Which (session, turn) pairs this runner process is serving right now.
 *
 * WHY IT EXISTS. The platform's admission is keyed by the turn id: the first heartbeat's `alive`
 * acquire admits a turn that already holds the lock (`refresh_alive` succeeds for its own id). So a
 * SECOND `/run` for a turn id that is already running here is admitted as if it were the same
 * turn. It then walks into the keepalive pool, finds the live turn's environment busy, and is
 * refused there. Every side effect of that refusal lands on the LIVE turn, because the two share
 * one turn id:
 *
 *  - the refusal is persisted as an `error` record plus a `done` record under that turn id, so
 *    the running turn reads as `failed` with the "already running a turn" sentence;
 *  - its final `is_running: false` beat names that turn id, so it releases the live turn's
 *    `running` lock, and the live turn's next beat reads `is_current_turn: false` and aborts;
 *  - `registerExecution` and `unregisterExecution` replace and then drop the live turn's Stop
 *    handle.
 *
 * Durable continuations already have an exactly-once boundary (`claimContinuationAdmission`).
 * Every other session-owned run that names its turn id is checked here, before the heartbeat,
 * the registry, or persistence is touched, so a duplicate is bounced with no side effect.
 *
 * Process-local on purpose: a duplicate that reaches ANOTHER replica is refused by the API's
 * replica binding on the first beat, which is the existing admission path.
 */

const inFlight = new Set<string>();

const keyOf = (sessionId: string, turnId: string): string =>
  JSON.stringify([sessionId, turnId]);

/**
 * Claim `(sessionId, turnId)` for this request. Returns the release function, or `undefined`
 * when another request on this process is already serving the same turn (a duplicate dispatch).
 * The release is idempotent and only frees the claim it took.
 */
export function claimTurnInFlight(
  sessionId: string,
  turnId: string,
): (() => void) | undefined {
  const key = keyOf(sessionId, turnId);
  if (inFlight.has(key)) return undefined;
  inFlight.add(key);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlight.delete(key);
  };
}

/** True while a request on this process serves `(sessionId, turnId)`. */
export function isTurnInFlight(sessionId: string, turnId: string): boolean {
  return inFlight.has(keyOf(sessionId, turnId));
}

/** Test seam: drop every claim. Never called by the server. */
export function resetTurnsInFlightForTest(): void {
  inFlight.clear();
}
