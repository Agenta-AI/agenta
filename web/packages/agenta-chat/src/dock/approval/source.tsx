import type {ReactNode} from "react"

import {IntegrationTile, useIntegrationIdentity} from "@agenta/entity-ui/clientTools"
import {useT} from "@agenta/i18n"
import approvalDockCatalog from "@agenta/i18n/catalogs/chat.approvalDock"
import {McpServerMark} from "@agenta/ui/agent-icon"

import {AgentMark} from "../../components/changeParts"
import {useChangeVersions} from "../../hooks/useChangeVersions"
import {describeApproval} from "../../model/approvalPreview"
import type {PendingApproval} from "../../model/approvals"
import {resolveToolDisplay} from "../../skin/registry"
import {useDockFeatures} from "../features"

/** Where a tool comes from: an app of the integration catalog, an MCP server, or the agent itself. */
export type ApprovalSource =
    | {kind: "app"; key: string}
    | {kind: "mcp"; server: string}
    | {kind: "agent"}

const MCP_SUFFIX = / · MCP$/

export const approvalSource = (approval: PendingApproval): ApprovalSource => {
    if (approval.mcpTool) return {kind: "mcp", server: approval.mcpTool.server}
    const display = resolveToolDisplay(approval.toolName, approval.input)
    // Our own wrapped tools parse as MCP names but carry no source: they are the agent's.
    if (display.kind === "mcp" && display.source) {
        return {kind: "mcp", server: display.source.replace(MCP_SUFFIX, "")}
    }
    const key =
        approval.gatewayTool?.integration ??
        describeApproval(approval).sourceKey ??
        display.sourceKey
    return key ? {kind: "app", key} : {kind: "agent"}
}

const sameSource = (a: ApprovalSource, b: ApprovalSource) =>
    a.kind === b.kind &&
    (a.kind !== "app" || a.key === (b as {key: string}).key) &&
    (a.kind !== "mcp" || a.server === (b as {server: string}).server)

/** The one source of several steps; steps from different places read as the agent's. */
export const sharedSource = (approvals: PendingApproval[]): ApprovalSource => {
    const sources = approvals.map(approvalSource)
    const first = sources[0]
    return first && sources.every((source) => sameSource(source, first)) ? first : {kind: "agent"}
}

export interface SourceIdentity {
    name: string
    mark: ReactNode
    meta?: string
}

/** The name and mark a source shows, at `size` (24 is mark-md: a header or a batch row). */
export const useSourceIdentity = (
    source: ApprovalSource,
    entityId: string | undefined,
    size: 16 | 24 = 24,
    plainAgent?: boolean,
): SourceIdentity => {
    const t = useT(approvalDockCatalog)
    const {agentIcon} = useDockFeatures()
    const plain = plainAgent ?? !agentIcon
    const app = useIntegrationIdentity(source.kind === "app" ? source.key : "")
    const agentRevision = source.kind === "agent" && entityId ? {revisionId: entityId} : undefined
    const {agentName, workflowId} = useChangeVersions(agentRevision)
    if (source.kind === "app") {
        return {
            name: app.label,
            mark: <IntegrationTile label={app.label} logo={app.logo} size={size} />,
        }
    }
    if (source.kind === "mcp") {
        return {
            name: source.server,
            mark: <McpServerMark size={size} />,
            meta: t("chat.approvalDock.externalServer"),
        }
    }
    return {
        name: agentName ?? t("chat.approvalDock.thisAgent"),
        mark: <AgentMark workflowId={plain ? undefined : workflowId} size={size} />,
        meta: t("chat.approvalDock.builtIn"),
    }
}
