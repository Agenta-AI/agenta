import {useT} from "@agenta/i18n"
import commonCatalog from "@agenta/i18n/catalogs/common"
import {FieldSkeleton, ListGroupSkeleton} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"
import {defineView} from "@agenta/ui/view-stack"

import type {McpEntryAddress} from "../mcpRail"

import {lazyView} from "./lazyView"

export type McpRepairViewParams = McpEntryAddress

const McpRepairSkeleton = () => {
    const t = useT(commonCatalog)
    return (
        <PaneBody>
            <div
                role="status"
                aria-busy
                aria-label={t("common.loading")}
                className="flex flex-col gap-4"
            >
                <FieldSkeleton />
                <ListGroupSkeleton rows={1} lines={2} />
                <FieldSkeleton />
            </div>
        </PaneBody>
    )
}

/** Which connection an agent's MCP server uses, for an entry whose own is gone or unusable. */
export const mcpRepairView = defineView<McpRepairViewParams>({
    id: "mcp.repair",
    apply: "on_save",
    section: "mcp",
    Component: lazyView(() => import("./McpRepairViewBody"), <McpRepairSkeleton />),
})
