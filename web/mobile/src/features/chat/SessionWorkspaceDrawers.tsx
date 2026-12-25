import {toolCatalogDrawerOpenAtom} from "@agenta/entities/gatewayTool"
import {useHasOpened} from "@agenta/ui/hooks"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"

const CatalogDrawer = dynamic(
    () => import("@agenta/entity-ui/gatewayTool").then((m) => m.CatalogDrawer),
    {ssr: false},
)

/**
 * The drawer an atom opens from anywhere in the workspace. It sits here, not in the config pane,
 * because the agent's connect widget opens it while that pane is collapsed or absent. A dynamic
 * component starts its download when it first renders, so it renders from its first open.
 */
export const SessionWorkspaceDrawers = () => {
    const opened = useHasOpened(useAtomValue(toolCatalogDrawerOpenAtom))
    return opened ? <CatalogDrawer /> : null
}
