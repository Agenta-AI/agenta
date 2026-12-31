/**
 * Turn-start effectiveParameters persistence and keepalive config matching (#8902).
 *
 * A child update turn replays the calling turn's stored `parameters` so it runs the same
 * configuration as the parent turn instead of hydrating the committed revision and evicting
 * the warm sandbox.
 */
import assert from "node:assert/strict";
import { beforeEach, describe, it, vi } from "vitest";

import type { AgentRunRequest } from "../../src/protocol.ts";

const postedBodies: Array<{ url: string; body: Record<string, unknown> | undefined }> = [];

const fakeFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.toString();
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
  postedBodies.push({ url, body });
  return new Response(JSON.stringify({ count: 1 }), { status: 200 });
};

const { appendSessionTurn } = await import(
  "../../src/engines/sandbox_agent/session-continuity-durable.ts"
);
const { changedConfigFields, configFieldDigests } = await import(
  "../../src/engines/sandbox_agent/session-identity.ts"
);

const EFFECTIVE_PARAMETERS = {
  agent: {
    instructions: { agents_md: "Parent turn inline config." },
    llm: { model: "openai/gpt-5" },
  },
};

function baseRequest(overrides: Partial<AgentRunRequest> = {}): AgentRunRequest {
  return {
    harness: "pi_core",
    sandbox: "daytona",
    sessionId: "sess-parent",
    model: "openai/gpt-5",
    messages: [{ role: "user", content: "hi" }],
    runContext: {
      workflow: {
        artifact: { id: "wf-1" },
        variant: { id: "var-1", slug: "agent.default" },
      },
    },
    ...overrides,
  } as AgentRunRequest;
}

beforeEach(() => {
  postedBodies.length = 0;
});

describe("appendSessionTurn effective parameters (#8902)", () => {
  it("POSTs parameters verbatim when present", async () => {
    const ok = await appendSessionTurn(
      "sess-parent",
      "pi_core",
      0,
      {
        streamId: "stream-1",
        turnId: "turn-1",
        parameters: EFFECTIVE_PARAMETERS,
      },
      {
        apiBase: "http://api.local",
        authorization: "ApiKey test",
        fetchImpl: fakeFetch,
      },
    );

    assert.equal(ok, true);
    assert.equal(postedBodies.length, 1);
    assert.deepEqual(postedBodies[0].body?.parameters, EFFECTIVE_PARAMETERS);
  });

  it("omits the parameters key when absent", async () => {
    const ok = await appendSessionTurn(
      "sess-parent",
      "pi_core",
      0,
      {
        streamId: "stream-1",
        turnId: "turn-1",
      },
      {
        apiBase: "http://api.local",
        authorization: "ApiKey test",
        fetchImpl: fakeFetch,
      },
    );

    assert.equal(ok, true);
    assert.equal(postedBodies.length, 1);
    assert.equal("parameters" in (postedBodies[0].body ?? {}), false);
  });

  it("omits the parameters key when empty object", async () => {
    const ok = await appendSessionTurn(
      "sess-parent",
      "pi_core",
      0,
      {
        streamId: "stream-1",
        turnId: "turn-1",
        parameters: {},
      },
      {
        apiBase: "http://api.local",
        authorization: "ApiKey test",
        fetchImpl: fakeFetch,
      },
    );

    assert.equal(ok, true);
    assert.equal(postedBodies.length, 1);
    assert.equal("parameters" in (postedBodies[0].body ?? {}), false);
  });
});

describe("keepalive configFieldDigests mismatch regression (#8902)", () => {
  it("flags drives and homeDrive when child update hydrates committed revision instead of parent config", () => {
    const parentTurn = baseRequest({
      effectiveParameters: EFFECTIVE_PARAMETERS,
    });
    const hydratedCommittedRevision = baseRequest({
      drives: [{ slug: "docs", access: "read-write" }],
      homeDrive: "docs",
    });
    const replayedParentConfig = baseRequest({
      effectiveParameters: EFFECTIVE_PARAMETERS,
    });

    assert.deepEqual(
      changedConfigFields(
        configFieldDigests(hydratedCommittedRevision),
        configFieldDigests(parentTurn),
      ),
      ["drives", "homeDrive"],
    );
    assert.deepEqual(
      changedConfigFields(
        configFieldDigests(replayedParentConfig),
        configFieldDigests(parentTurn),
      ),
      [],
    );
  });
});
