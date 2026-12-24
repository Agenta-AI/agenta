import {useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import {PanePage} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"

import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {AutomationListScreen, type AgentAutomationsPage} from "../automations/AutomationListScreen"
import {SessionWorkspaceDrawers} from "../chat/SessionWorkspaceDrawers"
import {useTriggerTestRun} from "../chat/useTriggerTestRun"

import {AutomationViewOpener, type AutomationOpener} from "./AutomationViewOpener"
import type {PageViewStackGuardApi} from "./PageViewStackGuard"
import {ReportViewsOpen} from "./ReportViewsOpen"
import {useConfigurationRevision} from "./useConfigurationRevision"

/** The agent's Automations page: the project list for this agent; a row and New open as views. */
export const AgentAutomationsScreen = ({
    workspaceId,
    projectId,
    agentId,
}: {
    workspaceId: string
    projectId: string
    agentId: string
}) => {
    const t = useT(agentSidebarCatalog)
    const phone = useIsPhone()
    const {revisionId, pin} = useConfigurationRevision(agentId)
    // An automation's "Test run" starts a new session of this agent.
    useTriggerTestRun({entityId: revisionId, agentId, base: `/w/${workspaceId}/p/${projectId}`})
    const [viewsOpen, setViewsOpen] = useState(false)
    const [opener, setOpener] = useState<AutomationOpener | null>(null)
    const guard = useRef<PageViewStackGuardApi | null>(null)
    const title = t("agentSidebar.automations")

    const agentPage = useMemo<AgentAutomationsPage>(
        () => ({
            viewsOpen,
            // On a phone an open view covers the page as its own screen.
            screen: phone && viewsOpen ? {header: null} : undefined,
            openAutomation: (automation, openRuns) => opener?.open(automation, openRuns),
            newAutomation: revisionId ? opener?.add : undefined,
            wrapBody: (body) => (
                // The view's 16 px inset sits on the page column's line.
                <div className={viewsOpen ? "-mx-4 flex min-h-0 flex-1 flex-col" : "contents"}>
                    <PanePage phone={phone} features={PANE_FEATURES.agentPage}>
                        <AgentConfigHost
                            agentId={agentId}
                            revisionId={revisionId}
                            projectId={projectId}
                            readChannels={false}
                            rootTitle={title}
                            onWorkflowRevisionCommitted={pin}
                            guardRef={guard}
                        >
                            {() => (
                                <>
                                    <ReportViewsOpen onChange={setViewsOpen} />
                                    <AutomationViewOpener
                                        workspaceId={workspaceId}
                                        projectId={projectId}
                                        revisionId={revisionId}
                                        onChange={setOpener}
                                    />
                                    {body}
                                </>
                            )}
                        </AgentConfigHost>
                    </PanePage>
                </div>
            ),
        }),
        [agentId, opener, phone, pin, projectId, revisionId, title, viewsOpen, workspaceId],
    )

    return (
        <>
            <AutomationListScreen
                workspaceId={workspaceId}
                projectId={projectId}
                agentId={agentId}
                agentPage={agentPage}
            />
            {/* The automation and catalog drawers the views open. */}
            <SessionWorkspaceDrawers />
        </>
    )
}
