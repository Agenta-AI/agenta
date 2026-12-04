"""Egress delivery of the approval manifest (slice S3b).

When a gated commit references workspace files, the runner resolves and freezes them at the
permission gate and puts a manifest — the imported files, and a unified diff for a field
replaced from one file — on the ``interaction_request`` payload. The human approves THAT.

It cannot ride ``tool-approval-request``: that chunk is a strict object with an exact key set
(``{type, approvalId, toolCallId}``), pinned by the conformance test. It also must not ride the
tool's ``input``, which is the model's own arguments — the manifest is runner-derived, and
folding it in would show the human a payload the model never wrote. So it travels as its own
``data-approval-manifest`` part, which the AI SDK schema passes through untouched.

Without this the manifest reaches the FE only on a cold replay, so the card would be empty
live and populated after a page reload — exactly backwards.
"""

from __future__ import annotations

from typing import Any, AsyncIterator, Dict, List

import pytest

from agenta.sdk.agents.adapters.vercel.stream import agent_run_to_vercel_parts
from agenta.sdk.agents.streaming import AgentStream

MANIFEST: Dict[str, Any] = {
    "version": 1,
    "files": [
        {
            "operationIndex": 0,
            "valuePointer": "/",
            "requestedPath": ".agenta-imports/instructions.md",
            "relativePath": "instructions.md",
            "bytes": 24,
            "digest": "a" * 64,
            "executableBit": False,
        }
    ],
    "totalBytes": 24,
    "diffs": [
        {
            "operationIndex": 0,
            "targetField": "instructions",
            "baseRevisionId": "rev-1",
            "diff": "@@ -1,1 +1,1 @@\n-old\n+new",
            "addedLines": 1,
            "removedLines": 1,
        }
    ],
    "catalogGeneration": "gen-1",
    "contentDigest": "b" * 64,
}


async def _records(items: List[Dict[str, Any]]) -> AsyncIterator[Dict[str, Any]]:
    for item in items:
        yield item


def _gated_commit_run(payload: Dict[str, Any]) -> AgentStream:
    return AgentStream(
        _records(
            [
                {
                    "kind": "event",
                    "event": {
                        "type": "tool_call",
                        "id": "tool-1",
                        "name": "commit_revision",
                        "input": {"workflow_revision": {"base_revision_id": "rev-1"}},
                    },
                },
                {
                    "kind": "event",
                    "event": {
                        "type": "interaction_request",
                        "id": "perm-1",
                        "kind": "user_approval",
                        "payload": payload,
                    },
                },
                {"kind": "event", "event": {"type": "done", "stopReason": "paused"}},
                {
                    "kind": "result",
                    "result": {
                        "ok": True,
                        "output": "",
                        "stopReason": "paused",
                        "sessionId": "conv-1",
                    },
                },
            ]
        )
    )


@pytest.mark.asyncio
async def test_manifest_rides_its_own_data_part() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1", "manifest": MANIFEST})
        )
    ]

    manifest_parts = [p for p in parts if p.get("type") == "data-approval-manifest"]
    assert len(manifest_parts) == 1
    data = manifest_parts[0]["data"]
    assert data["toolCallId"] == "tool-1"
    assert data["approvalId"] == "perm-1"
    assert data["manifest"] == MANIFEST

    # It precedes the approval request, so the card has its content the moment it renders.
    types = [p.get("type") for p in parts]
    assert types.index("data-approval-manifest") < types.index("tool-approval-request")


@pytest.mark.asyncio
async def test_the_strict_approval_chunk_is_untouched() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1", "manifest": MANIFEST})
        )
    ]

    approval = next(p for p in parts if p["type"] == "tool-approval-request")
    assert set(approval.keys()) == {"type", "approvalId", "toolCallId"}


@pytest.mark.asyncio
async def test_the_manifest_never_pollutes_the_models_arguments() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1", "manifest": MANIFEST})
        )
    ]

    for part in parts:
        if part.get("type") == "tool-input-available":
            assert "manifest" not in (part.get("input") or {})


@pytest.mark.asyncio
async def test_no_manifest_part_when_the_gate_carries_none() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1"})
        )
    ]

    assert not [p for p in parts if p.get("type") == "data-approval-manifest"]
    assert any(p.get("type") == "tool-approval-request" for p in parts)


# The server preview of an agent write rides its own part, for the manifest's reasons.
PREVIEW: Dict[str, Any] = {
    "applies": True,
    "operations": [{"index": 0, "applies": True}],
    "changes": [
        {
            "path": ["parameters", "agent", "llm", "model"],
            "operations": [0],
            "change": "changed",
            "old": "claude-sonnet-5-5",
            "new": "claude-opus-5-5",
        }
    ],
}


@pytest.mark.asyncio
async def test_the_preview_rides_its_own_data_part_before_the_approval() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1", "preview": PREVIEW})
        )
    ]

    (preview_part,) = [p for p in parts if p.get("type") == "data-approval-preview"]
    assert preview_part["data"] == {
        "toolCallId": "tool-1",
        "approvalId": "perm-1",
        "preview": PREVIEW,
    }
    types = [p.get("type") for p in parts]
    assert types.index("data-approval-preview") < types.index("tool-approval-request")
    for part in parts:
        if part.get("type") == "tool-input-available":
            assert "preview" not in (part.get("input") or {})


@pytest.mark.asyncio
async def test_no_preview_part_when_the_gate_carries_none() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1"})
        )
    ]

    assert not [p for p in parts if p.get("type") == "data-approval-preview"]


# A gateway `run_tool` gate carries the configured tool key the runner resolved. It rides its own
# part, so the card saves an override under the key the SDK compiler reads.
@pytest.mark.asyncio
async def test_the_gateway_tool_key_rides_its_own_data_part() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run(
                {
                    "toolCallId": "tool-1",
                    "display": "github.GET_ISSUE",
                    "integration": "github",
                    "tool": "GET_ISSUE",
                    "readOnly": True,
                }
            )
        )
    ]

    (gateway_part,) = [
        p for p in parts if p.get("type") == "data-approval-gateway-tool"
    ]
    assert gateway_part["data"] == {
        "toolCallId": "tool-1",
        "approvalId": "perm-1",
        "gatewayTool": {"integration": "github", "toolKey": "GET_ISSUE"},
    }
    types = [p.get("type") for p in parts]
    assert types.index("data-approval-gateway-tool") < types.index(
        "tool-approval-request"
    )


@pytest.mark.asyncio
async def test_no_gateway_tool_part_for_other_gates() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run({"toolCallId": "tool-1"})
        )
    ]

    assert not [p for p in parts if p.get("type") == "data-approval-gateway-tool"]


@pytest.mark.asyncio
async def test_the_gateway_tool_part_names_the_account_when_the_gate_has_one() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run(
                {
                    "toolCallId": "tool-1",
                    "integration": "gmail",
                    "account": "work",
                    "tool": "SEND_EMAIL",
                }
            )
        )
    ]

    (gateway_part,) = [
        p for p in parts if p.get("type") == "data-approval-gateway-tool"
    ]
    assert gateway_part["data"]["gatewayTool"] == {
        "integration": "gmail",
        "toolKey": "SEND_EMAIL",
        "account": "work",
    }


# A user MCP tool's gate names the configured server and the tool name that server advertises.
# It rides its own part, so the card writes that server's per-tool policy under that name.
@pytest.mark.asyncio
async def test_the_mcp_tool_rides_its_own_data_part() -> None:
    parts = [
        part
        async for part in agent_run_to_vercel_parts(
            _gated_commit_run(
                {
                    "toolCallId": "tool-1",
                    "mcpServer": "acme__prod",
                    "mcpToolName": "delete",
                }
            )
        )
    ]

    (mcp_part,) = [p for p in parts if p.get("type") == "data-approval-mcp-tool"]
    assert mcp_part["data"] == {
        "toolCallId": "tool-1",
        "approvalId": "perm-1",
        "mcpTool": {"server": "acme__prod", "toolName": "delete"},
    }
    types = [p.get("type") for p in parts]
    assert types.index("data-approval-mcp-tool") < types.index("tool-approval-request")
    assert not [p for p in parts if p.get("type") == "data-approval-gateway-tool"]


@pytest.mark.asyncio
async def test_no_mcp_tool_part_without_both_names() -> None:
    for payload in (
        {"toolCallId": "tool-1"},
        {"toolCallId": "tool-1", "mcpServer": "acme"},
        {"toolCallId": "tool-1", "mcpToolName": "delete"},
    ):
        parts = [
            part async for part in agent_run_to_vercel_parts(_gated_commit_run(payload))
        ]
        assert not [p for p in parts if p.get("type") == "data-approval-mcp-tool"]
