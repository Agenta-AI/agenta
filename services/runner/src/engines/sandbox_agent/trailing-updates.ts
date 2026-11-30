/**
 * Wait for a harness's last session updates after its prompt response.
 *
 * The prompt response and the session updates travel on two different HTTP streams.
 * `acp-http-client` posts `session/prompt` and reads its JSON response from that POST, while
 * every `session/update` notification (the assistant's text chunks among them) arrives on a
 * separate SSE stream and then passes through the SDK's async per-session persistence queue
 * before it reaches `onEvent`. Nothing orders the two, so the prompt can resolve while the last
 * text chunks are still in flight. The turn then finishes its tracer, which closes the message
 * and drops every later chunk, and the stored and displayed answer is cut off mid-sentence.
 *
 * The fix waits for the update stream to go quiet before the turn closes its tracer: it returns
 * once no update has arrived for `quietMs`, or after `maxMs` in total. A turn that received no
 * update at all returns at once. A busy stream keeps resetting the quiet window, so a backlog
 * drains completely as long as it drains within `maxMs`.
 */
export interface TrailingUpdatesWait {
  /** Time of the newest session update this turn received, or undefined for none. */
  lastUpdateAt: () => number | undefined;
  /** Return once no update has arrived for this long. */
  quietMs: number;
  /** Never wait longer than this in total. */
  maxMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Resolve with the milliseconds spent waiting. */
export async function awaitTrailingUpdates(
  opts: TrailingUpdatesWait,
): Promise<number> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const startedAt = now();
  if (opts.quietMs <= 0 || opts.maxMs <= 0) return 0;
  for (;;) {
    const last = opts.lastUpdateAt();
    if (last === undefined) return now() - startedAt;
    const current = now();
    const quietFor = current - last;
    if (quietFor >= opts.quietMs) return current - startedAt;
    const remaining = opts.maxMs - (current - startedAt);
    if (remaining <= 0) return current - startedAt;
    await sleep(Math.min(opts.quietMs - quietFor, remaining));
  }
}
