import {ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

export type McpAddViewParams = Record<string, never>

/**
 * "Add MCP server": a click adds one of the project's servers to the agent and opens its view in
 * place; Connect opens the connect step.
 */
export const mcpAddView = defineView<McpAddViewParams>({
    id: "agent.mcp.add",
    apply: "immediate",
    section: "mcp",
    Component: lazyView(
        () => import("./McpAddViewBody"),
        <PaneBody>
            <ListGroupSkeleton rows={3} label />
        </PaneBody>,
    ),
})
