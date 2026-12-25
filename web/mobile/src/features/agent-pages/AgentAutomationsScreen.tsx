import {useMemo, useRef, useState} from "react"

import {
    DEFAULT_AUTOMATION_LIST_VIEW,
    useAgentAutomations,
    type AutomationListPage,
    type AutomationListView,
    type RunNowMode,
} from "@agenta/automation-ui"
import {useT} from "@agenta/i18n"
import agentPagesPageCatalog from "@agenta/i18n/catalogs/agentPages.page"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import automationsPanelCatalog from "@agenta/i18n/catalogs/automations.panel"
import automationsScreensCatalog from "@agenta/i18n/catalogs/automations.screens"
import uiControlsCatalog from "@agenta/i18n/catalogs/ui.controls"
import {ErrorBlock, SimpleTooltip} from "@agenta/ui/composed"
import {useFilterMenuView} from "@agenta/ui/filter-menu"
import {ListTableViewToggle} from "@agenta/ui/list-table"
import {PaneBody, PanePage, PaneRoot, PaneToastProvider} from "@agenta/ui/pane"
import {useIsPhone} from "@agenta/ui/phone"
import {Button} from "@agenta/ui/ui"
import {Plus} from "@phosphor-icons/react"

import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import {AutomationsTab} from "../agent-layout/AutomationsTab"
import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {AutomationFilterMenu} from "../automations/AutomationFilterMenu"
import {automationNewView} from "../automations/automationView"
import {useStartAutomationRun} from "../automations/useAutomationRunNow"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {useProjectPermissionState} from "../context/useProjectPermission"
import {HowThisWorksButton} from "../education/HowThisWorksButton"
import {PAGE_GUTTERS_BLEED} from "../page-layout/pageFrame"
import {PageLayout} from "../page-layout/PageLayout"

import {AgentBuilderButton} from "./AgentBuilderButton"
import type {PageViewStackGuardApi} from "./PageViewStackGuard"
import {ReportViewsOpen} from "./ReportViewsOpen"
import {useConfigurationRevision} from "./useConfigurationRevision"

interface AgentAutomationsScreenProps {
    workspaceId: string
    projectId: string
    agentId: string
}

/** The agent's Automations page: the pane's list with a search and filters; items open as views. */
export const AgentAutomationsScreen = (props: AgentAutomationsScreenProps) => (
    <PaneToastProvider>
        <AutomationsPage {...props} />
    </PaneToastProvider>
)

// Under the provider: its hooks show toasts too.
const AutomationsPage = ({workspaceId, projectId, agentId}: AgentAutomationsScreenProps) => {
    useBindProjectContext(projectId)
    const t = useT(
        agentSidebarCatalog,
        agentPagesPageCatalog,
        automationsEditorCatalog,
        automationsPanelCatalog,
        automationsScreensCatalog,
        uiControlsCatalog,
    )
    const phone = useIsPhone()
    const {revisionId, pin, failed, retry, retrying} = useConfigurationRevision(agentId)
    const {load, references} = useAgentAutomations(revisionId)
    const editAccess = useProjectPermissionState(projectId, "edit_workflows")
    const [viewsOpen, setViewsOpen] = useState(false)
    const guard = useRef<PageViewStackGuardApi | null>(null)
    const title = t("agentSidebar.automations")

    const [search, setSearch] = useState("")
    // How a person reads the list stays; what they looked for does not.
    const [view, setView] = useFilterMenuView<AutomationListView>({
        key: "agenta:agent-automations:view",
        fallback: DEFAULT_AUTOMATION_LIST_VIEW,
        persist: ["group", "mode"],
    })
    const page: AutomationListPage = {
        search,
        onSearchChange: setSearch,
        view,
        onResetFilters: () => setView({...DEFAULT_AUTOMATION_LIST_VIEW, mode: view.mode}),
    }
    const {start} = useStartAutomationRun(`/w/${workspaceId}/p/${projectId}`)
    const runNow = useMemo<RunNowMode>(
        () => ({kind: "session", run: (automation) => void start(automation)}),
        [start],
    )

    const empty = [load.schedules, load.events].every(
        (each) => each.kind === "ready" && each.value.length === 0,
    )
    const add = () => {
        if (!revisionId) return
        void guard.current?.stack.open(
            automationNewView,
            {kind: "schedule", agent: {kind: "bound", revisionId, references}},
            {kind: "project"},
        )
    }
    // On a phone an open view covers the page as its own screen.
    const screen = phone && viewsOpen ? {header: null} : undefined

    return (
        <PageLayout
            workspaceId={workspaceId}
            projectId={projectId}
            width="md"
            title={title}
            description={t("agentPages.page.automationsDescription")}
            actions={
                <>
                    {empty ? null : (
                        <>
                            <SimpleTooltip title={t("ui.controls.filter")}>
                                <span className="inline-flex">
                                    <AutomationFilterMenu view={view} onChange={setView} iconOnly />
                                </span>
                            </SimpleTooltip>
                            <ListTableViewToggle
                                value={view.mode}
                                onChange={(mode) => setView({...view, mode})}
                            />
                            {/* Hidden on a phone, where the title needs the width. */}
                            <HowThisWorksButton
                                guide="automations"
                                iconOnly
                                className="max-lg:hidden"
                            />
                        </>
                    )}
                    <AgentBuilderButton />
                    {/* The empty state has its own button; a phone has one at the bottom. */}
                    {empty || phone || !(editAccess.pending || editAccess.allowed) ? null : (
                        <SimpleTooltip
                            title={revisionId ? undefined : t("automations.editor.loadingAgent")}
                        >
                            <Button
                                variant="ghost"
                                aria-disabled={!revisionId || undefined}
                                className={revisionId ? undefined : "opacity-50"}
                                onClick={add}
                            >
                                <Plus aria-hidden />
                                {t("automations.panel.new")}
                            </Button>
                        </SimpleTooltip>
                    )}
                </>
            }
            holdsPane
            screen={screen}
            // A phone pins the add button under the list.
            fillBody={viewsOpen || phone}
            headClassName={viewsOpen ? "hidden" : undefined}
        >
            {/* The pane's 12px inset sits on the page column's line; phone rows run edge to edge. */}
            <div
                className={
                    screen
                        ? "flex min-h-0 flex-1 flex-col"
                        : phone
                          ? `${PAGE_GUTTERS_BLEED} flex min-h-0 flex-1 flex-col`
                          : "-mx-3 flex min-h-0 flex-1 flex-col"
                }
            >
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
                                {failed ? (
                                    <PaneBody>
                                        <ErrorBlock
                                            title={t("automations.screens.loadFailed")}
                                            onRetry={retry}
                                            retrying={retrying}
                                        />
                                    </PaneBody>
                                ) : (
                                    // It holds the place of the add button at a phone's foot.
                                    <PaneRoot>
                                        <AutomationsTab
                                            revisionId={revisionId}
                                            workspaceId={workspaceId}
                                            projectId={projectId}
                                            runNow={runNow}
                                            page={page}
                                        />
                                    </PaneRoot>
                                )}
                            </>
                        )}
                    </AgentConfigHost>
                </PanePage>
            </div>
        </PageLayout>
    )
}
