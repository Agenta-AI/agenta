import {
    agentItemIdentity,
    gatewayConnectionItemKey,
    parseGatewayConnectionItemKey,
} from "@agenta/entities/workflow/commitDiff"
import type {ConfigItemRef} from "@agenta/ui/view-stack"

import {
    buildIntegrationRows,
    findIntegrationRow,
    removeIntegrationRow,
    type GatewayConnectionTarget,
} from "../toolUtils"

/** The address of a tool with no view of its own: its name, or its place in the list. */
export const toolItemRef = (tool: unknown, index: number): ConfigItemRef => ({
    list: "tools",
    key: agentItemIdentity("tool", tool, index),
})

/** Where the addressed tool is now; -1 once it is gone. */
export const toolItemIndex = (tools: readonly unknown[], ref: ConfigItemRef): number =>
    tools.findIndex((tool, index) => agentItemIdentity("tool", tool, index) === ref.key)

/**
 * The address of an integration in the agent's tools: the key the change-set engine gives it. It
 * names the entry, not a position, so it stays right when the list changes under an open view.
 */
export const integrationItemRef = (target: GatewayConnectionTarget): ConfigItemRef => ({
    list: "tools",
    key: gatewayConnectionItemKey(target),
})

/** The integration an item key names, or null when the key is not an integration's. */
export const integrationTargetOf = (ref: ConfigItemRef): GatewayConnectionTarget | null =>
    ref.list === "tools" ? parseGatewayConnectionItemKey(ref.key) : null

/** The tools without the integration `ref` names, found by key in the list as it is now. */
export const removeIntegrationByRef = (tools: unknown[], ref: ConfigItemRef): unknown[] => {
    const target = integrationTargetOf(ref)
    const row = target ? findIntegrationRow(buildIntegrationRows(tools), target) : undefined
    return row ? removeIntegrationRow(tools, row) : tools
}
