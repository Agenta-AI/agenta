import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  isPiTraceSpoolFileName,
  parsePiTurnTraceControl,
  piTraceDoneFileName,
  piTraceFileName,
} from "../../src/tracing/pi-spool-protocol.ts";

const CHANNEL = "0123456789abcdef0123456789abcdef";

describe("Pi trace spool protocol", () => {
  it("parses the bounded per-turn control contract", () => {
    assert.deepEqual(
      parsePiTurnTraceControl({
        version: 2,
        channelId: CHANNEL,
        sessionTurnId: "turn-1",
        sessionId: "session-1",
        propagation: { traceparent: "00-a-b-01", baggage: "tenant=x" },
        capture: { content: false },
        skills: ["one", 2, "two"],
        skillsDropped: ["gone: duplicate name", 3],
        redaction: { knownValues: ["secret-value", null] },
      }),
      {
        version: 2,
        channelId: CHANNEL,
        sessionTurnId: "turn-1",
        sessionId: "session-1",
        propagation: { traceparent: "00-a-b-01", baggage: "tenant=x" },
        capture: { content: false },
        skills: ["one", "two"],
        skillsDropped: ["gone: duplicate name"],
        redaction: { knownValues: ["secret-value"] },
      },
    );
  });

  it("carries the custom connection flag only when it is true", () => {
    const base = { version: 2, channelId: CHANNEL };
    assert.equal(
      parsePiTurnTraceControl({ ...base, customConnection: true })
        .customConnection,
      true,
    );
    for (const value of [false, "true", 1, undefined]) {
      assert.equal(
        "customConnection" in
          parsePiTurnTraceControl({ ...base, customConnection: value }),
        false,
      );
    }
  });

  it("carries the selected model, and the substitution flag only when it is true", () => {
    const base = { version: 2, channelId: CHANNEL };
    const parsed = parsePiTurnTraceControl({
      ...base,
      selectedModel: "google/gemini-4-neon",
      modelSubstituted: true,
    });
    assert.equal(parsed.selectedModel, "google/gemini-4-neon");
    assert.equal(parsed.modelSubstituted, true);
    for (const value of [false, "true", 1, undefined]) {
      const other = parsePiTurnTraceControl({
        ...base,
        selectedModel: 7,
        modelSubstituted: value,
      });
      assert.equal("modelSubstituted" in other, false);
      assert.equal("selectedModel" in other, false);
    }
  });

  it("rejects unknown versions and malformed channel ids", () => {
    assert.throws(
      () => parsePiTurnTraceControl({ version: 1, channelId: CHANNEL }),
      /Unsupported Pi trace control version/,
    );
    assert.throws(
      () => parsePiTurnTraceControl({ version: 2, channelId: "../escape" }),
      /channelId is invalid/,
    );
  });

  it("recognizes only owned control, final, and temporary files", () => {
    const final = piTraceFileName(CHANNEL, 3);
    assert.equal(final, `${CHANNEL}.3.otlp.pb`);
    assert.equal(isPiTraceSpoolFileName("current.control.json"), true);
    assert.equal(isPiTraceSpoolFileName(final), true);
    assert.equal(isPiTraceSpoolFileName(`${final}.tmp.nonce`), true);
    assert.equal(isPiTraceSpoolFileName(piTraceDoneFileName(CHANNEL)), true);
    assert.equal(isPiTraceSpoolFileName(`${CHANNEL}.done.x`), false);
    assert.equal(isPiTraceSpoolFileName("unrelated.txt"), false);
    assert.equal(isPiTraceSpoolFileName("../escape.0.otlp.pb"), false);
  });
});
