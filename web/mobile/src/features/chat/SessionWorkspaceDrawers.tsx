import {toolCatalogDrawerOpenAtom} from "@agenta/entities/gatewayTool"
import {useHasOpened} from "@agenta/ui/hooks"
import {useAtomValue} from "jotai"
import dynamic from "next/dynamic"

const CatalogDrawer = dynamic(
    () => import("@agenta/entity-ui/gatewayTool").then((m) => m.CatalogDrawer),
    {ssr: false},
)

/** What opens the integration catalog when an atom asks; its code loads on the first open. */
export const SessionWorkspaceDrawers = () => {
    const opened = useHasOpened(useAtomValue(toolCatalogDrawerOpenAtom))
    return opened ? <CatalogDrawer /> : null
}
