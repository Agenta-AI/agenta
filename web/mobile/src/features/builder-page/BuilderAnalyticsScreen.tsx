import {useMemo} from "react"

import {
    builderAgentRevisionIdQueryAtom,
    builderAgentWorkflowIdAtom,
    workflowMolecule,
} from "@agenta/entities/workflow"
import {useT} from "@agenta/i18n"
import agentPagesPageCatalog from "@agenta/i18n/catalogs/agentPages.page"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import {useAtomValue} from "jotai"

import {AnalyticsBodySkeleton} from "../agent-pages/states/AnalyticsBodySkeleton"
import {openMainSidebar, useSelectedSidebar} from "../agent-sidebar/selectedSidebar"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {PageLayout} from "../page-layout/PageLayout"
import {AnalyticsTab} from "../settings/AnalyticsTab"

import {createBuilderSidebarScope} from "./builderSidebarScope"
import {BuilderAnalyticsLoadError} from "./states/BuilderAnalyticsLoadError"

/** The Builder's Analytics page: the agent Analytics page, locked to the Builder. */
export const BuilderAnalyticsScreen = ({
    workspaceId,
    projectId,
}: {
    workspaceId: string
    projectId: string
}) => {
    const t = useT(agentSidebarCatalog, agentPagesPageCatalog)
    useBindProjectContext(projectId)
    const builder = useAtomValue(builderAgentRevisionIdQueryAtom)
    const builderRevisionId = builder.data ?? ""
    // The raw query, not the selector: Retry refetches it too.
    const revision = useAtomValue(workflowMolecule.atoms.query(builderRevisionId))
    const builderWorkflowId = useAtomValue(builderAgentWorkflowIdAtom)

    const selectedSidebar = useSelectedSidebar()
    const scope = useMemo(
        () => createBuilderSidebarScope(workspaceId, projectId, openMainSidebar),
        [projectId, workspaceId],
    )

    // The page locks its Agent filter once, when it mounts: it mounts only with the Builder's id.
    const loading =
        !builderWorkflowId &&
        (builder.isPending || (Boolean(builderRevisionId) && revision.isPending))
    let body
    if (builderWorkflowId)
        body = (
            <AnalyticsTab
                key={builderWorkflowId}
                workspaceId={workspaceId}
                projectId={projectId}
                lockedAgentId={builderWorkflowId}
            />
        )
    else if (loading) body = <AnalyticsBodySkeleton />
    else
        body = (
            <BuilderAnalyticsLoadError
                onRetry={() => {
                    // Either read may have failed: the Builder's revision id, or that revision.
                    void builder.refetch()
                    if (builderRevisionId) void revision.refetch()
                }}
            />
        )

    return (
        <PageLayout
            workspaceId={workspaceId}
            projectId={projectId}
            title={t("agentSidebar.analytics")}
            description={t("agentPages.page.analyticsDescription")}
            scope={selectedSidebar.kind === "builder" ? scope : undefined}
        >
            {body}
        </PageLayout>
    )
}
