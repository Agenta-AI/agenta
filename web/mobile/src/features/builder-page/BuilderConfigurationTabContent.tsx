import type {MutableRefObject} from "react"

import {
    builderAgentRevisionIdQueryAtom,
    builderAgentWorkflowIdAtom,
} from "@agenta/entities/workflow"
import {AgentConfigSkeleton, BUILDER_CONFIG_SCOPE} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {firstReadFailed} from "@agenta/shared/utils"
import {ErrorBlock} from "@agenta/ui/composed"
import {PaneBody, PaneRoot} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"

import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {ConfigPane} from "../chat/ConfigPane"

import {ConfigSectionScreen} from "./ConfigSectionScreen"
import {PaneRequestedView, type PaneViewRequest} from "./PaneRequestedView"
import {ReportPaneView} from "./ReportPaneView"

/**
 * The load error shows only while no revision is loaded: a failed background refetch keeps the
 * host, and the edits open in it, on screen.
 */
export const builderConfigLoadFailed = (query: {
    data: string | null | undefined
    isPending: boolean
    errorUpdateCount: number
}): boolean => firstReadFailed(query) || (!query.data && !query.isPending)

/**
 * The Configuration tab: the builder's own configuration in the shared config pane. The builder's
 * code owns most of it, so the pane shows only what a project may change (`BUILDER_CONFIG_SCOPE`),
 * and a member without edit rights sees it read-only.
 */
export const BuilderConfigurationTabContent = ({
    guardRef,
    projectId,
    viewRequest,
    onViewRequestTaken,
}: {
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    projectId: string
    viewRequest: PaneViewRequest | null
    onViewRequestTaken: () => void
}) => {
    const t = useT(agentLayoutPanelCatalog)
    const tControls = useT(schemaControlsCatalog)
    const builder = useAtomValue(builderAgentRevisionIdQueryAtom)
    const agentId = useAtomValue(builderAgentWorkflowIdAtom)
    const revisionId = builder.data ?? null

    if (builderConfigLoadFailed(builder))
        return (
            <PaneBody>
                <ErrorBlock
                    title={tControls("entityUi.schemaControls.configCouldNotLoad")}
                    onRetry={() => void builder.refetch()}
                    retrying={builder.isFetching}
                />
            </PaneBody>
        )
    return (
        <AgentConfigHost
            agentId={agentId ?? ""}
            revisionId={revisionId}
            projectId={projectId}
            readChannels={false}
            rootTitle={t("agentLayout.panel.agent")}
            // A save of the builder reads the builder again (its revision query is invalidated).
            onWorkflowRevisionCommitted={() => void builder.refetch()}
            guardRef={guardRef}
            scope={BUILDER_CONFIG_SCOPE}
        >
            {(section) =>
                revisionId ? (
                    <PaneRoot>
                        <PaneRequestedView asked={viewRequest} onTaken={onViewRequestTaken} />
                        <ReportPaneView section={section.shown !== null} />
                        <ConfigSectionScreen
                            section={section.shown}
                            rootTitle={t("agentLayout.panel.agent")}
                            onBack={section.close}
                        >
                            <ConfigPane entityId={revisionId} />
                        </ConfigSectionScreen>
                    </PaneRoot>
                ) : (
                    <PaneBody>
                        <AgentConfigSkeleton />
                    </PaneBody>
                )
            }
        </AgentConfigHost>
    )
}
