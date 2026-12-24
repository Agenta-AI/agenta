import type {McpToolRef} from "@agenta/entity-ui/tool-permission"
import type {ToolUIPart, UIMessage} from "ai"

import {isToolPart, partToolName} from "./parts"

/** Approval history survives after the tool settles or its gate is hidden. */
export const toolHadApproval = (part: ToolUIPart): boolean =>
    part.state === "approval-requested" ||
    part.state === "approval-responded" ||
    part.state === "output-denied" ||
    part.approval !== undefined

export interface PendingApproval {
    approvalId: string
    toolName: string
    input: unknown
    /** Workspace content the runner resolved and froze for this gate, when the call imports any. */
    manifest?: unknown
    /** The server's dry run of an agent change (`data-approval-preview`), when the gate has one. */
    changePreview?: unknown
    /**
     * A gateway `run_tool` gate's integration, configured tool key and account, as the runner
     * resolved them (`data-approval-gateway-tool`). The "Always auto-approve" grant writes that
     * entry's policy under `toolKey`; the model's own `input.tool` may name the
     * integration-prefixed action id instead.
     */
    gatewayTool?: GatewayToolRef
    /**
     * A user MCP tool's configured server and the tool name that server advertises, as the runner
     * resolved them (`data-approval-mcp-tool`). The "Always auto-approve" grant writes that
     * server's `policy.tool_permissions` under `toolName`; the rendered name cannot be split.
     */
    mcpTool?: McpToolRef
}

const asMcpToolRef = (value: unknown): McpToolRef | undefined => {
    const ref = value as Partial<McpToolRef> | null | undefined
    if (typeof ref?.server !== "string" || typeof ref?.toolName !== "string") return undefined
    return {server: ref.server, toolName: ref.toolName}
}

/** The integration tool a gateway `run_tool` gate runs, as the runner resolved it. */
export interface GatewayToolRef {
    integration: string
    /** The configured tool key, as the policy keys it. */
    toolKey: string
    /** The entry's account, for an integration with several. */
    account?: string
}

const asGatewayToolRef = (value: unknown): GatewayToolRef | undefined => {
    const ref = value as Partial<GatewayToolRef> | null | undefined
    if (typeof ref?.integration !== "string" || typeof ref?.toolKey !== "string") return undefined
    return {
        integration: ref.integration,
        toolKey: ref.toolKey,
        ...(typeof ref.account === "string" ? {account: ref.account} : {}),
    }
}

interface ApprovalRef {
    id: string
}

/** The `data` field of each `type` sibling part, keyed by its `toolCallId`. */
const dataPartsByToolCallId = (
    parts: UIMessage["parts"] = [],
    type: string,
    field: "manifest" | "preview" | "gatewayTool" | "mcpTool",
): Map<string, unknown> => {
    const found = new Map<string, unknown>()
    for (const part of parts) {
        if ((part as {type?: string}).type !== type) continue
        const data = (part as {data?: Record<string, unknown>}).data
        const toolCallId = data?.toolCallId
        if (typeof toolCallId === "string" && data?.[field] !== undefined) {
            found.set(toolCallId, data[field])
        }
    }
    return found
}

/**
 * Pending approval gates across assistant messages, in transcript order.
 *
 * #5919 widened this from "the LAST assistant turn" to the whole transcript: a card parked several
 * turns up still holds the gate. The manifest and preview lookups are per-message — the
 * `data-approval-manifest` and `data-approval-preview` parts are siblings of the tool call they
 * describe, so they must be read from the same message.
 */
export const getPendingApprovals = (messages: UIMessage[]): PendingApproval[] => {
    const out: PendingApproval[] = []
    for (const message of messages) {
        if (message.role !== "assistant") continue
        const continuation = (
            message.metadata as
                | {
                      approvalContinuation?: {
                          state?: string
                          approvalIds?: unknown
                      }
                  }
                | undefined
        )?.approvalContinuation
        const terminalApprovalIds =
            (continuation?.state === "done" || continuation?.state === "error") &&
            Array.isArray(continuation.approvalIds)
                ? new Set(
                      continuation.approvalIds.filter(
                          (id): id is string => typeof id === "string" && id.length > 0,
                      ),
                  )
                : null
        const manifests = dataPartsByToolCallId(message.parts, "data-approval-manifest", "manifest")
        // The server preview rides the live stream only: after a reload the gate has none, and
        // the card shows the proposed values.
        const previews = dataPartsByToolCallId(message.parts, "data-approval-preview", "preview")
        const gatewayTools = dataPartsByToolCallId(
            message.parts,
            "data-approval-gateway-tool",
            "gatewayTool",
        )
        const mcpTools = dataPartsByToolCallId(message.parts, "data-approval-mcp-tool", "mcpTool")
        for (const part of message.parts ?? []) {
            const p = part as ToolUIPart
            const approval = (p as {approval?: ApprovalRef}).approval
            if (
                isToolPart(p.type as string) &&
                p.state === "approval-requested" &&
                approval?.id &&
                !terminalApprovalIds?.has(approval.id)
            ) {
                out.push({
                    approvalId: approval.id,
                    toolName: partToolName(p),
                    input: p.input,
                    manifest: manifests.get(p.toolCallId),
                    changePreview: previews.get(p.toolCallId),
                    gatewayTool: asGatewayToolRef(gatewayTools.get(p.toolCallId)),
                    mcpTool: asMcpToolRef(mcpTools.get(p.toolCallId)),
                })
            }
        }
    }
    return out
}

/** Stopped turns expose no actionable approval gates. */
export const getLivePendingApprovals = (
    messages: UIMessage[],
    options?: {stopped?: boolean},
): PendingApproval[] => (options?.stopped ? [] : getPendingApprovals(messages))

/** The last answer holds a tool that is approved, or answered in an unknown way, and has not run. */
export const hasApprovedUnrunTool = (messages: UIMessage[]): boolean => {
    const last = messages[messages.length - 1]
    if (last?.role !== "assistant") return false
    return last.parts.some((part) => {
        const tool = part as {state?: string; approval?: {approved?: boolean}}
        return tool.state === "approval-responded" && tool.approval?.approved !== false
    })
}
