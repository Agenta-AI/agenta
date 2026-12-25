import type {MutableRefObject} from "react"

import {
    builderAgentRevisionIdQueryAtom,
    builderAgentWorkflowIdAtom,
} from "@agenta/entities/workflow"
import {AgentConfigSkeleton, BUILDER_CONFIG_SCOPE} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {firstReadFailed} from "@agenta/shared/utils"
import {PaneBody, PaneRoot} from "@agenta/ui/pane"
import {useAtomValue} from "jotai"

import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {ConfigPane} from "../chat/ConfigPane"

import {ConfigSectionScreen} from "./ConfigSectionScreen"
import {PaneLoadFailed} from "./PaneLoadFailed"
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
}: {
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    projectId: string
}) => {
    const t = useT(agentLayoutHeaderCatalog)
    const tControls = useT(schemaControlsCatalog)
    const builder = useAtomValue(builderAgentRevisionIdQueryAtom)
    const agentId = useAtomValue(builderAgentWorkflowIdAtom)
    const revisionId = builder.data ?? null

    if (builderConfigLoadFailed(builder))
        return (
            <PaneLoadFailed
                text={tControls("entityUi.schemaControls.configCouldNotLoad")}
                onRetry={() => void builder.refetch()}
                retrying={builder.isFetching}
            />
        )
    return (
        <AgentConfigHost
            agentId={agentId ?? ""}
            revisionId={revisionId}
            projectId={projectId}
            readChannels={false}
            rootTitle={t("agentLayout.header.configuration")}
            // A save of the builder reads the builder again (its revision query is invalidated).
            onWorkflowRevisionCommitted={() => void builder.refetch()}
            guardRef={guardRef}
            scope={BUILDER_CONFIG_SCOPE}
        >
            {(section) =>
                revisionId ? (
                    <PaneRoot>
                        <ReportPaneView section={section.shown !== null} />
                        <ConfigSectionScreen
                            section={section.shown}
                            rootTitle={t("agentLayout.header.configuration")}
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
