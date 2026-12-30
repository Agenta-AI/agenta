import {ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import {lazyView} from "./lazyView"

/** A server that did not join a run, as the run's notice names it. */
export interface McpServerToFix {
    name: string
    slug: string | null
    needsAuthorization: boolean
    /** The missing sign-in is the viewer's own, not the project's. */
    needsOwnSignIn: boolean
}

export interface McpFixViewParams {
    servers: readonly McpServerToFix[]
}

/** The servers that did not join a run: each with its reason and the one thing that fixes it. */
export const mcpFixView = defineView<McpFixViewParams>({
    id: "mcp.fix",
    apply: "immediate",
    section: "mcp",
    Component: lazyView(
        () => import("./McpFixViewBody"),
        <PaneBody>
            <ListGroupSkeleton rows={3} mark end />
        </PaneBody>,
    ),
})
