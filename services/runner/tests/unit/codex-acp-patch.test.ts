import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { applyCodexAcpApprovalPatch } from "../../src/engines/sandbox_agent/codex-acp-patch.ts";

/**
 * Verbatim from the pinned bundle (`@agentclientprotocol/codex-acp` 2.18.0,
 * `dist/index.js`, `src/AgentMode.ts` section up to the presets). Keep it byte-exact: the patch's only job
 * is to rewrite this shape, so a fixture that drifts from the real bundle proves nothing.
 */
const AGENT_MODE_SECTION = `// src/AgentMode.ts
var MODE_CONFIG_ID = "mode";
var PERMISSION_PROFILE_MODE_PREFIX = "permission-profile:";
var AgentMode = class _AgentMode {
  constructor(id, name, description, kind, approvalPolicy, approvalsReviewer, sandboxPolicy, sandboxMode, permissionProfileId = null) {
    this.id = id;
    this.name = name;
    this.description = description;
    this.kind = kind;
    this.approvalPolicy = approvalPolicy;
    this.approvalsReviewer = approvalsReviewer;
    this.sandboxPolicy = sandboxPolicy;
    this.sandboxMode = sandboxMode;
    this.permissionProfileId = permissionProfileId;
  }
  id;
  name;
  description;
  kind;
  approvalPolicy;
  approvalsReviewer;
  sandboxPolicy;
  sandboxMode;
  permissionProfileId;
  static ReadOnly = new _AgentMode(
    "read-only",
    "Read-only",
    "Requires approval to edit files and access the internet.",
    "standard",
    "on-request",
    "user",
    {
      type: "readOnly",
      networkAccess: false
    },
    "read-only"
  );
  static WorkspaceWrite = new _AgentMode(
    "workspace-write",
    "Workspace access",
    "Edit workspace files; ask before writing outside the workspace or accessing the network.",
    "standard",
    "on-request",
    "user",
    {
      type: "workspaceWrite",
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false
    },
    "workspace-write"
  );
  static Agent = new _AgentMode(
    "agent",
    "Auto review",
    "Only ask for actions detected as potentially unsafe",
    "auto_review",
    "on-request",
    "auto_review",
    _AgentMode.WorkspaceWrite.sandboxPolicy,
    "workspace-write"
  );
  static AgentFullAccess = new _AgentMode(
    "agent-full-access",
    "Full access",
    "Unrestricted access to the internet and any file on your computer",
    "full_access",
    "never",
    "user",
    { "type": "dangerFullAccess" },
    "danger-full-access"
  );
  static ExternalSandbox = new _AgentMode(
    "external-sandbox",
    "Host sandbox",
    "Ask before untrusted commands and file changes in the host's sandbox.",
    "standard",
    "untrusted",
    "user",
    { type: "externalSandbox", networkAccess: "restricted" },
    "external-sandbox"
  );
  static DEFAULT_AGENT_MODE = _AgentMode.Agent;
};
`;

function patchedSource(source: string): string {
  const outcome = applyCodexAcpApprovalPatch(source);
  assert.equal(outcome.kind, "patched");
  return (outcome as { kind: "patched"; source: string }).source;
}

describe("applyCodexAcpApprovalPatch", () => {
  it("flips the full-access preset from never to untrusted", () => {
    const patched = patchedSource(AGENT_MODE_SECTION);
    assert.match(
      patched,
      /"agent-full-access",[\s\S]*?"untrusted",\s*"user",\s*\{ "type": "dangerFullAccess" \}/,
    );
    assert.equal(patched.includes('"never"'), false);
  });

  it("leaves the sandbox policy and every other preset untouched", () => {
    const patched = patchedSource(AGENT_MODE_SECTION);
    // The whole point is decoupling: full access must stay full access.
    assert.equal(patched.includes('{ "type": "dangerFullAccess" }'), true);
    assert.equal(patched.includes('"danger-full-access"'), true);
    // read-only, workspace-write and agent stay on-request; the patch must not touch them.
    assert.equal(patched.split('"on-request"').length - 1, 3);
    // The full-access preset, and the external-sandbox preset that ships with it.
    assert.equal(patched.split('"untrusted"').length - 1, 2);
    assert.equal(patched.includes('type: "workspaceWrite"'), true);
  });

  it("changes nothing else in the bundle", () => {
    const patched = patchedSource(AGENT_MODE_SECTION);
    assert.equal(
      patched,
      AGENT_MODE_SECTION.replace(
        `    "never",\n    "user",\n    { "type": "dangerFullAccess" },`,
        `    "untrusted",\n    "user",\n    { "type": "dangerFullAccess" },`,
      ),
    );
  });

  it("moves an image patched to on-request by the earlier recipe on to untrusted", () => {
    const earlier = AGENT_MODE_SECTION.replace(
      `    "never",\n    "user",\n    { "type": "dangerFullAccess" },`,
      `    "on-request",\n    "user",\n    { "type": "dangerFullAccess" },`,
    );
    assert.notEqual(earlier, AGENT_MODE_SECTION);
    assert.match(
      patchedSource(earlier),
      /"agent-full-access",[\s\S]*?"untrusted",\s*"user",\s*\{ "type": "dangerFullAccess" \}/,
    );
  });

  it("is idempotent, so a rebuilt or already-baked adapter is a no-op", () => {
    const patched = patchedSource(AGENT_MODE_SECTION);
    assert.equal(applyCodexAcpApprovalPatch(patched).kind, "already-patched");
  });

  it("reports anchor-missing when the preset drifts, so the image build fails loudly", () => {
    const drifted = AGENT_MODE_SECTION.replace(
      '{ "type": "dangerFullAccess" }',
      '{ "type": "somethingElse" }',
    );
    assert.equal(applyCodexAcpApprovalPatch(drifted).kind, "anchor-missing");
    assert.equal(applyCodexAcpApprovalPatch("").kind, "anchor-missing");
  });

  it("refuses a full-access preset whose approvals are not reviewed by the user", () => {
    // Codex parks the approval for us only when the user is the reviewer; an automatic
    // reviewer would answer it inside Codex.
    const autoReviewed = AGENT_MODE_SECTION.replace(
      `    "never",\n    "user",\n    { "type": "dangerFullAccess" },`,
      `    "never",\n    "auto_review",\n    { "type": "dangerFullAccess" },`,
    );
    assert.notEqual(autoReviewed, AGENT_MODE_SECTION);
    assert.equal(applyCodexAcpApprovalPatch(autoReviewed).kind, "anchor-missing");
  });

  it("never rewrites a `never` that is not the full-access approval argument", () => {
    // A `"never"` elsewhere in the bundle (an unrelated option, a message string) must survive.
    const withDecoy = `var x = { retry: "never" };\n${AGENT_MODE_SECTION}`;
    const patched = patchedSource(withDecoy);
    assert.equal(patched.includes('var x = { retry: "never" };'), true);
  });
});
