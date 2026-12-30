import type {MutableRefObject} from "react"

import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {PaneRequestedView, type PaneViewRequest} from "./PaneRequestedView"
import {PaneViewStack} from "./PaneViewStack"
import {SettingsTabRoot, type BuilderSettingsSection} from "./SettingsTabRoot"

/** The Settings tab: the builder settings list in the pane's view stack. */
export const SettingsTabContent = ({
    guardRef,
    projectId,
    request,
    onRequestDone,
    viewRequest,
    onViewRequestTaken,
}: {
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    projectId: string
    request: BuilderSettingsSection | null
    onRequestDone: () => void
    viewRequest: PaneViewRequest | null
    onViewRequestTaken: () => void
}) => {
    const t = useT(builderPageCatalog)
    return (
        <PaneViewStack
            rootTitle={t("builder.page.kindSettings")}
            projectId={projectId}
            guardRef={guardRef}
        >
            <PaneRequestedView asked={viewRequest} onTaken={onViewRequestTaken} />
            <SettingsTabRoot request={request} onRequestDone={onRequestDone} />
        </PaneViewStack>
    )
}
