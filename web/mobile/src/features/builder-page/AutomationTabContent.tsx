import type {MutableRefObject} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {AutomationTabRoot} from "./AutomationTabRoot"
import {PaneViewStack} from "./PaneViewStack"

export const AutomationTabContent = ({
    automationId,
    name,
    guardRef,
    workspaceId,
    projectId,
}: {
    automationId: string
    name: string
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    workspaceId: string
    projectId: string
}) => {
    const t = useT(builderPageCatalog)
    return (
        <PaneViewStack
            rootTitle={name || t("builder.page.kindAutomation")}
            projectId={projectId}
            guardRef={guardRef}
        >
            <AutomationTabRoot
                automationId={automationId}
                workspaceId={workspaceId}
                projectId={projectId}
            />
        </PaneViewStack>
    )
}
