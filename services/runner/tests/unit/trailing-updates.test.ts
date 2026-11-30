/**
 * `awaitTrailingUpdates`: after the prompt response, wait until the session-update stream has
 * been quiet for `quietMs`, capped at `maxMs`. Driven by a fake clock.
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { awaitTrailingUpdates } from "../../src/engines/sandbox_agent/trailing-updates.ts";

function fakeClock(start = 1_000) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("awaitTrailingUpdates", () => {
  it("returns at once when the turn received no update", async () => {
    const clock = fakeClock();
    const waited = await awaitTrailingUpdates({
      lastUpdateAt: () => undefined,
      quietMs: 200,
      maxMs: 2_000,
      ...clock,
    });
    assert.equal(waited, 0);
  });

  it("returns at once when the stream is already quiet", async () => {
    const clock = fakeClock();
    const last = clock.now() - 500;
    const waited = await awaitTrailingUpdates({
      lastUpdateAt: () => last,
      quietMs: 200,
      maxMs: 2_000,
      ...clock,
    });
    assert.equal(waited, 0);
  });

  it("waits out the rest of the quiet window after a recent update", async () => {
    const clock = fakeClock();
    const last = clock.now() - 50;
    const waited = await awaitTrailingUpdates({
      lastUpdateAt: () => last,
      quietMs: 200,
      maxMs: 2_000,
      ...clock,
    });
    assert.equal(waited, 150);
  });

  it("restarts the window while updates keep arriving", async () => {
    const clock = fakeClock();
    let last = clock.now();
    let arrivals = 3;
    const waited = await awaitTrailingUpdates({
      lastUpdateAt: () => last,
      quietMs: 200,
      maxMs: 2_000,
      now: clock.now,
      sleep: async (ms) => {
        clock.advance(ms);
        if (arrivals-- > 0) last = clock.now();
      },
    });
    assert.equal(waited, 800, "three late arrivals, then one quiet window");
  });

  it("never waits longer than maxMs", async () => {
    const clock = fakeClock();
    let last = clock.now();
    const waited = await awaitTrailingUpdates({
      lastUpdateAt: () => last,
      quietMs: 200,
      maxMs: 500,
      now: clock.now,
      sleep: async (ms) => {
        clock.advance(ms);
        last = clock.now();
      },
    });
    assert.equal(waited, 500);
  });
});
