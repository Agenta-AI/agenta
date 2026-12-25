/**
 * Several accounts of one integration on one agent.
 *
 * An account entry is keyed `<integration>:<account>` and carries `integration` and `account`.
 * The runner reads the integration from the entry, never by splitting the key, and routes a
 * `run_tool` call by the `account` the model passes. The policy here is the one in the
 * `run_request.gateway_connection.multi_account.json` golden: Gmail `work` and `personal`, and a
 * Slack entry without an account.
 *
 * Run: pnpm exec vitest run tests/unit/gateway-multi-account.test.ts
 */
import { afterEach, describe, it } from "vitest";
import assert from "node:assert/strict";

import type { AgentRunRequest, GatewayPolicy } from "../../src/protocol.ts";
import { approvedCallKey } from "../../src/responder.ts";
import {
  filterGatewaySearchResult,
  gatewayToolUnavailableText,
  normalizeGatewayPolicy,
  planGatewayRun,
  planGatewaySearch,
  sanitizeGatewayRunError,
} from "../../src/tools/gateway-policy.ts";
import { loadGolden } from "../utils/golden.ts";
import {
  cleanupRelayDirs,
  forgeRelayRequest,
  interactionRequests,
  readRelayResponse,
  startGatewayRelay,
  stubToolCall,
} from "../utils/gateway.ts";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  cleanupRelayDirs();
});

const WIRE_POLICY = (
  loadGolden("run_request.gateway_connection.multi_account.json") as AgentRunRequest
).gatewayPolicy as GatewayPolicy;
const POLICY = normalizeGatewayPolicy(WIRE_POLICY);

function run(args: Record<string, unknown>) {
  return planGatewayRun({ arguments: {}, ...args }, POLICY);
}

function refusal(plan: ReturnType<typeof planGatewayRun>): string {
  assert.equal(plan.ok, false);
  return (plan as { reason: string }).reason;
}

describe("intake", () => {
  it("reads each entry's integration from its field, else from its key", () => {
    assert.deepEqual(
      Object.entries(POLICY.integrations).map(([key, entry]) => [
        key,
        entry.integration,
        entry.account,
      ]),
      [
        ["gmail:work", "gmail", "work"],
        ["gmail:personal", "gmail", "personal"],
        ["slack", "slack", undefined],
      ],
    );
  });
});

describe("run_tool routing", () => {
  it("routes to the named account's connection and checks that account's policy", () => {
    const plan = run({ integration: "gmail", account: "work", tool: "SEND_EMAIL" });
    assert.ok(plan.ok);
    assert.equal(plan.permission, "ask");
    assert.equal(plan.context.connection, "gmail-main-7mx");
    assert.equal(plan.context.integration, "gmail");
    assert.equal(plan.target.policyKey, "gmail:work");
    assert.equal(plan.display, "gmail (work).SEND_EMAIL");
    // The account never travels to the API: the connection slug is the routing.
    assert.equal("account" in plan.context, false);
  });

  it("applies each account's own permission", () => {
    const personal = run({
      integration: "gmail",
      account: "personal",
      tool: "SEND_EMAIL",
    });
    // The plan carries the compiled permission; the gate refuses a `deny` without running it.
    assert.ok(personal.ok);
    assert.equal(personal.permission, "deny");
    const read = run({
      integration: "gmail",
      account: "personal",
      tool: "FETCH_EMAILS",
    });
    assert.ok(read.ok);
    assert.equal(read.context.connection, "gmail-secondary-xyz");
  });

  it("refuses a call with no account and lists the account names", () => {
    assert.equal(
      refusal(run({ integration: "gmail", tool: "FETCH_EMAILS" })),
      "gmail on this agent needs an account: personal, work. Pass `account`.",
    );
  });

  it("still requires the account when only one named entry is left after resolve", () => {
    const { ["gmail:work"]: _dropped, ...rest } = WIRE_POLICY.integrations;
    const policy = normalizeGatewayPolicy({ integrations: rest });
    const plan = planGatewayRun(
      { integration: "gmail", tool: "FETCH_EMAILS", arguments: {} },
      policy,
    );
    assert.equal(
      refusal(plan),
      "gmail on this agent needs an account: personal. Pass `account`.",
    );
  });

  it("refuses an unknown account and lists the configured names", () => {
    assert.equal(
      refusal(run({ integration: "gmail", account: "sales", tool: "FETCH_EMAILS" })),
      "The account 'sales' is not configured for gmail on this agent. Configured " +
        "accounts: personal, work. Pass one of them as `account`.",
    );
  });

  it("refuses an account on an integration whose entry has none", () => {
    assert.equal(
      refusal(run({ integration: "slack", account: "work", tool: "SEND_MESSAGE" })),
      "The account 'work' is not configured for slack on this agent. slack has no " +
        "named accounts: call `run_tool` without `account`.",
    );
  });

  it("runs an integration without accounts as before, with no account argument", () => {
    const plan = run({ integration: "slack", tool: "SEND_MESSAGE" });
    assert.ok(plan.ok);
    assert.equal(plan.display, "slack.SEND_MESSAGE");
    assert.equal(plan.context.connection, "slack-main-q2c");
  });

  it("never reads a policy key as an integration name", () => {
    const plan = run({ integration: "gmail:work", tool: "FETCH_EMAILS" });
    assert.equal(refusal(plan), gatewayToolUnavailableText());
  });

  it("refuses an account that is not a string as a malformed call", () => {
    const reason = refusal(
      run({ integration: "gmail", account: 7, tool: "FETCH_EMAILS" }),
    );
    assert.match(reason, /^This 'run_tool' call was not sent: `account`/);
  });
});

describe("approval scope", () => {
  it("an approval for one account does not cover the other", () => {
    const work = { integration: "gmail", account: "work", tool: "SEND_EMAIL", arguments: {} };
    const personal = { ...work, account: "personal" };
    assert.notEqual(
      approvedCallKey("run_tool", work),
      approvedCallKey("run_tool", personal),
    );
  });

  it("the approval card names the account", async () => {
    const relay = await startGatewayRelay({ policy: WIRE_POLICY });
    const calls = stubToolCall({ ok: true });
    try {
      await forgeRelayRequest(relay.dir, "ask-work", {
        integration: "gmail",
        account: "work",
        tool: "SEND_EMAIL",
        arguments: { to: "a@example.com" },
      });
      await readRelayResponse(relay.dir, "ask-work");
      const payload = interactionRequests(relay.harness.events)[0]
        .payload as Record<string, any>;
      assert.equal(payload.display, "gmail (work).SEND_EMAIL");
      assert.equal(payload.toolCall.displayName, "gmail (work).SEND_EMAIL");
      // The entry the call runs under, for the card's "Always auto-approve".
      assert.equal(payload.integration, "gmail");
      assert.equal(payload.account, "work");
      assert.equal(payload.tool, "SEND_EMAIL");
      assert.equal(calls.bodies.length, 0, "an ask parks and sends nothing");
    } finally {
      await relay.stop();
    }
  });

  it("a call on the account that denies the tool is refused and sends nothing", async () => {
    const relay = await startGatewayRelay({ policy: WIRE_POLICY });
    const calls = stubToolCall({ ok: true });
    try {
      await forgeRelayRequest(relay.dir, "send-personal", {
        integration: "gmail",
        account: "personal",
        tool: "SEND_EMAIL",
        arguments: {},
      });
      const response = await readRelayResponse(relay.dir, "send-personal");
      assert.equal(response.ok, false);
      assert.equal(calls.bodies.length, 0);
    } finally {
      await relay.stop();
    }
  });

  it("an allowed call is sent with the selected account's connection", async () => {
    const relay = await startGatewayRelay({ policy: WIRE_POLICY });
    const calls = stubToolCall({ ok: true });
    try {
      await forgeRelayRequest(relay.dir, "read-personal", {
        integration: "gmail",
        account: "personal",
        tool: "FETCH_EMAILS",
        arguments: {},
      });
      const response = await readRelayResponse(relay.dir, "read-personal");
      assert.equal(response.ok, true);
      const sent = JSON.stringify(calls.bodies);
      assert.ok(sent.includes("gmail-secondary-xyz"));
      assert.ok(!sent.includes("gmail-main-7mx"));
    } finally {
      await relay.stop();
    }
  });
});

describe("search", () => {
  function hit(integration: string, tool: string) {
    return {
      integration,
      tool,
      name: tool,
      input_schema: { type: "object", properties: {} },
    };
  }

  it("lists the accounts that may run each hit, and keeps an unnamed hit's shape", () => {
    const outcome = filterGatewaySearchResult(
      JSON.stringify({
        results: [
          hit("gmail", "SEND_EMAIL"),
          hit("gmail", "FETCH_EMAILS"),
          hit("slack", "SEND_MESSAGE"),
        ],
      }),
      POLICY,
    );
    const body = JSON.parse(outcome.payload);
    assert.deepEqual(
      body.results.map((r: Record<string, unknown>) => [r.tool, r.accounts]),
      [
        ["SEND_EMAIL", ["work"]],
        ["FETCH_EMAILS", ["personal", "work"]],
        ["SEND_MESSAGE", undefined],
      ],
    );
    assert.equal("accounts" in body.results[2], false);
    assert.deepEqual(body.connected_integrations, ["gmail", "slack"]);
    assert.deepEqual(outcome.offered, [
      "gmail.SEND_EMAIL",
      "gmail.FETCH_EMAILS",
      "slack.SEND_MESSAGE",
    ]);
  });

  it("drops a hit that no account may run", () => {
    const policy = normalizeGatewayPolicy({
      integrations: {
        "gmail:work": {
          ...WIRE_POLICY.integrations["gmail:work"],
          tools: { SEND_EMAIL: { permission: "deny", readOnly: false } },
        },
        "gmail:personal": WIRE_POLICY.integrations["gmail:personal"],
      },
    });
    const outcome = filterGatewaySearchResult(
      JSON.stringify({ results: [hit("gmail", "SEND_EMAIL")] }),
      policy,
    );
    assert.equal(outcome.drops.denied, 1);
    assert.match(
      JSON.parse(outcome.payload).message,
      /Connected integrations: gmail \(personal, work\)\./,
    );
  });

  it("an unscoped search sends one toolkit version per integration", () => {
    const plan = planGatewaySearch({ query: "send an email" }, POLICY);
    assert.ok(plan.ok);
    assert.deepEqual({ ...plan.context.toolkit_versions }, {
      gmail: "20250901_00",
      slack: "20250827_00",
    });
  });

  it("a scoped search names the integration, and a wrong one lists the accounts", () => {
    const scoped = planGatewaySearch({ query: "send", integration: "gmail" }, POLICY);
    assert.ok(scoped.ok);
    assert.deepEqual({ ...scoped.context.toolkit_versions }, { gmail: "20250901_00" });
    const wrong = planGatewaySearch({ query: "send", integration: "outlook" }, POLICY);
    assert.equal(wrong.ok, false);
    assert.match(
      (wrong as { reason: string }).reason,
      /Connected integrations: gmail \(personal, work\), slack\./,
    );
  });
});

describe("run error suggestions", () => {
  it("are filtered against the selected account's tool table", () => {
    const envelope = JSON.stringify({
      code: "tool_not_found",
      details: { suggestions: ["SEND_EMAIL", "FETCH_EMAILS"] },
    });
    const personal = JSON.parse(
      sanitizeGatewayRunError(envelope, "gmail:personal", POLICY),
    );
    assert.deepEqual(personal.details.suggestions, ["FETCH_EMAILS"]);
    const work = JSON.parse(sanitizeGatewayRunError(envelope, "gmail:work", POLICY));
    assert.deepEqual(work.details.suggestions, ["SEND_EMAIL", "FETCH_EMAILS"]);
  });
});
