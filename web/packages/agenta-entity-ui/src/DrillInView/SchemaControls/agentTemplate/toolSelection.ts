import {integrationRowIndices, isHarnessBuiltinTool, type IntegrationRow} from "../toolUtils"

import {isReferenceTool} from "./itemDescriptors"

/**
 * The places in `tools` of the function and built-in tools: what no integration row, subagent or
 * Agenta tools entry shows. Legacy harness built-ins do nothing, so they show nowhere.
 */
export const selectPlainTools = (
    tools: readonly unknown[],
    integrationRows: readonly IntegrationRow[],
): number[] => {
    const claimed = new Set(integrationRows.flatMap(integrationRowIndices))
    return tools.flatMap((tool, index) => {
        if (!tool || typeof tool !== "object" || claimed.has(index)) return []
        if (isReferenceTool(tool) || isHarnessBuiltinTool(tool)) return []
        return "type" in tool && tool.type === "agenta_tools" ? [] : [index]
    })
}

/** The saved subagents (`{type: "reference"}`), each with its place in `tools`. */
export const selectSubagentTools = (
    tools: readonly unknown[],
    integrationRows: readonly IntegrationRow[],
): {item: unknown; index: number}[] => {
    const claimed = new Set(integrationRows.flatMap(integrationRowIndices))
    return tools.flatMap((item, index) =>
        !isHarnessBuiltinTool(item) && !claimed.has(index) && isReferenceTool(item)
            ? [{item, index}]
            : [],
    )
}
