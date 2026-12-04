/**
 * What a first per-tool MCP entry does to the server's OTHER tools (PR 8878 review, item 1).
 *
 * A server with no `permission` and no per-tool table leaves each of its tools to the run's own
 * ladder: authored rules, then the run default. A Codex rule names one tool (`mcp.<server>.<tool>`
 * is not dropped from the runner wire; only `mcp__` patterns are), so two tools of one server can
 * inherit different answers. Once a table exists it is authoritative, and a tool it does not name
 * gets the floor, never the ladder. No floor value means "inherit", so the approval card must not
 * open a table on such a server.
 *
 * Run: pnpm exec vitest run tests/unit/mcp-grant-inheritance.test.ts
 */
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { buildGateDescriptor } from "../../src/engines/sandbox_agent/acp-interactions.ts";
import {
  normalizeMcpServerPermissions,
  type McpPermissionTable,
} from "../../src/mcp-permission.ts";
import {
  effectivePermission,
  type PermissionPlan,
} from "../../src/permission-plan.ts";

const plan: PermissionPlan = {
  default: "allow",
  rules: [{ pattern: "mcp.acme.delete", permission: "ask" }],
};

function codexPermission(table: McpPermissionTable, name: string) {
  const { gate } = buildGateDescriptor(
    undefined,
    { toolCallId: "tool-1", name },
    { events: () => [] },
    table,
    undefined,
    true,
  );
  return effectivePermission(gate, plan);
}

describe("a first per-tool MCP entry and the server's other tools", () => {
  it("two tools of a server with no policy can inherit different answers", () => {
    const table: McpPermissionTable = new Map([
      ["acme", normalizeMcpServerPermissions({})],
    ]);
    assert.equal(codexPermission(table, "mcp.acme.search"), "allow");
    assert.equal(codexPermission(table, "mcp.acme.delete"), "ask");
  });

  it("a table that names only the granted tool makes the other tool stricter", () => {
    // The policy a grant would write if it opened the table on the `ask` floor.
    const table: McpPermissionTable = new Map([
      [
        "acme",
        normalizeMcpServerPermissions({ toolPermissions: { delete: "allow" } }),
      ],
    ]);
    assert.equal(codexPermission(table, "mcp.acme.delete"), "allow");
    assert.equal(codexPermission(table, "mcp.acme.search"), "ask");
  });

  it("a whole-server permission decides for every tool, above the rules", () => {
    // Why carrying `permission` into the floor is safe: the rules never reached these tools.
    for (const permission of ["allow", "ask", "deny"] as const) {
      const table: McpPermissionTable = new Map([
        ["acme", normalizeMcpServerPermissions({ permission })],
      ]);
      assert.equal(codexPermission(table, "mcp.acme.search"), permission);
      assert.equal(codexPermission(table, "mcp.acme.delete"), permission);
    }
  });
});
