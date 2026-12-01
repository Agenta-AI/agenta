import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import agentSectionsCatalog from "@agenta/i18n/catalogs/nav.agentSections"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {ArrowsOutLineVerticalIcon} from "@phosphor-icons/react"

import {useSelectedSidebar} from "../agent-sidebar/selectedSidebar"

import {showBuilderSidebar} from "./builderSidebarState"

export const BuilderSidebarExpand = () => {
    const t = useT(agentSectionsCatalog)
    const tBuilder = useT(builderPageCatalog)
    const selected = useSelectedSidebar()
    if (selected.kind !== "main") return null

    const label = t("nav.agentSections.openAgent", {agent: tBuilder("builder.page.builder")})
    return (
        <SimpleTooltip title={label}>
            <Button
                variant="ghost"
                size="icon-compact"
                // Below lg the sidebar lives in the closed drawer, so a tap here would show
                // nothing. There the drawer's Builder heading opens the Builder sidebar.
                className="max-lg:hidden"
                aria-label={label}
                onClick={showBuilderSidebar}
            >
                <ArrowsOutLineVerticalIcon size={16} />
            </Button>
        </SimpleTooltip>
    )
}
