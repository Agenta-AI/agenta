import {useT} from "@agenta/i18n"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"

import type {PaneSessionPick} from "./PaneSessions"

/** "New session" on the open session's path bar: a blank session of this agent, in place. */
export const PaneNewSessionButton = ({pick}: {pick: PaneSessionPick}) => {
    const t = useT(agentSidebarCatalog)
    return (
        <SimpleTooltip title={t("agentSidebar.newSession")}>
            <Button
                variant="ghost"
                size="icon-compact"
                data-testid="pane-new-session"
                aria-label={t("agentSidebar.newSession")}
                onClick={pick.startNew}
            >
                <Plus aria-hidden />
            </Button>
        </SimpleTooltip>
    )
}
