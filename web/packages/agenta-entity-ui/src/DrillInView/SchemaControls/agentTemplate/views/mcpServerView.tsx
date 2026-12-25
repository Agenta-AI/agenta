import {personalAccountsAccessAtom} from "@agenta/entities/secret"
import {defineView, type ConfigItemRef} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"

import {lazyView} from "./lazyView"
import {ToolPermissionsViewSkeleton} from "./ToolPermissionsViewSkeleton"

/**
 * In an agent: the server by its key in the agent's `mcps`. In a project: its connection by slug,
 * read only, because a permission belongs to an agent.
 */
export type McpServerViewParams = {item: ConfigItemRef} | {connectionSlug: string}

const McpServerViewSkeleton = () => (
    <ToolPermissionsViewSkeleton
        meta
        account={useAtomValue(personalAccountsAccessAtom) === "on" ? "switch" : "none"}
    />
)

/** One MCP server: whose sign-in it uses and what the agent may do with it. */
export const mcpServerView = defineView<McpServerViewParams>({
    id: "mcp.server",
    apply: "immediate",
    section: "mcp",
    Component: lazyView(() => import("./McpServerViewBody"), <McpServerViewSkeleton />),
})
