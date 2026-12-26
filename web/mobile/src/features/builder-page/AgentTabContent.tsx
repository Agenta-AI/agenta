import {useState, type MutableRefObject, type ReactNode} from "react"

import {agentSharingQueryAtomFamily} from "@agenta/entities/sharing"
import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import type {MarkableSectionKey} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {errorStatus, firstReadFailed} from "@agenta/shared/utils"
import {useAtomValue} from "jotai"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {AgentPane} from "./AgentPane"
import {AgentPaneFrame, type PaneTab} from "./AgentPaneFrame"
import type {PaneTabRequest} from "./nextSteps"
import {PaneLoadFailed} from "./PaneLoadFailed"
import {PaneNoAccess} from "./PaneNoAccess"
import type {PaneSessionRequest} from "./paneSessionRequest"

/** An agent tab: its pane tabs, or why there are none (deleted, no access, not loaded). */
export const AgentTabContent = ({
    agentId,
    builderSaveToolCallId,
    builderSaveRevisionId,
    changedSections,
    onSectionOpened,
    guardRef,
    workspaceId,
    projectId,
    following,
    sessionRequest,
    onSessionRequestDone,
    tabRequest,
    onTabRequestDone,
}: {
    agentId: string
    builderSaveToolCallId: string | null
    builderSaveRevisionId: string | null
    changedSections?: MarkableSectionKey[]
    onSectionOpened: (section: MarkableSectionKey) => void
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    workspaceId: string
    projectId: string
    following: boolean
    sessionRequest: PaneSessionRequest | null
    onSessionRequestDone: () => void
    /** A pane tab the agent tab shows (a next steps row). */
    tabRequest: PaneTabRequest | null
    onTabRequestDone: () => void
}) => {
    const t = useT(automationsEditorCatalog, builderPageCatalog)
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom)
    const sharing = useAtomValue(agentSharingQueryAtomFamily(agentId))
    const listed = (agents.data ?? []).find((agent) => agent.id === agentId)
    // The tab picked over a block is the one the agent opens on once it loads.
    const [tab, setTab] = useState<PaneTab>("agent")
    const blocked = (block: ReactNode) => (
        <AgentPaneFrame tab={tab} onTab={setTab}>
            {block}
        </AgentPaneFrame>
    )
    if (agents.isError && !agents.data?.length)
        return (
            <PaneLoadFailed
                text={t("builder.page.agentsFailed")}
                onRetry={() => void invalidateWorkflowsListCache()}
                retrying={agents.isFetching}
            />
        )
    // The agent list does not hold it: its access read says why.
    if (!agents.isPending && !listed && (sharing.isError || firstReadFailed(sharing)))
        switch (errorStatus(sharing.error)) {
            case 404:
                return <PaneNoAccess reason="deleted" />
            case 403:
                return blocked(<PaneNoAccess reason="no-access" />)
            default:
                return blocked(
                    <PaneLoadFailed
                        text={t("automations.editor.errAgentLoadFailed")}
                        onRetry={() => void sharing.refetch()}
                        retrying={sharing.isFetching}
                    />,
                )
        }
    return (
        <AgentPane
            agentId={agentId}
            initialTab={tab}
            agentName={listed?.name || listed?.slug || ""}
            builderSaveToolCallId={builderSaveToolCallId}
            builderSaveRevisionId={builderSaveRevisionId}
            changedSections={changedSections}
            onSectionOpened={onSectionOpened}
            guardRef={guardRef}
            workspaceId={workspaceId}
            projectId={projectId}
            following={following}
            sessionRequest={sessionRequest}
            onSessionRequestDone={onSessionRequestDone}
            tabRequest={tabRequest}
            onTabRequestDone={onTabRequestDone}
        />
    )
}
