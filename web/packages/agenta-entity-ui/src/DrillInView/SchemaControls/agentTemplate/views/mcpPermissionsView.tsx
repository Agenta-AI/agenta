import {defineView} from "@agenta/ui/view-stack"

import type {McpEntryAddress} from "../mcpRail"

import {lazyView} from "./lazyView"
import {ToolPermissionsViewSkeleton} from "./ToolPermissionsViewSkeleton"

export interface McpPermissionsViewParams {
    /** The agent's entry whose policy it writes. */
    entry: McpEntryAddress
    /** The connection whose tools it lists: the repair form can hold one that is not saved yet. */
    slug: string
    toolPrefix: string
}

/** What the agent may do with a server, over the repair form. */
export const mcpPermissionsView = defineView<McpPermissionsViewParams>({
    id: "mcp.permissions",
    apply: "immediate",
    section: "mcp",
    Component: lazyView(
        () => import("./McpPermissionsViewBody"),
        <ToolPermissionsViewSkeleton meta />,
    ),
})
