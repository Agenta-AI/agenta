import {useCallback, useRef, useState} from "react"

import {usePhoneSectionScreen} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import agentPagesPageCatalog from "@agenta/i18n/catalogs/agentPages.page"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {agentNameAtomFamily} from "@agenta/navigation/sidebar"
import {useAgentVersionFollow} from "@agenta/playground-ui/agent-version-history"
import {ErrorBlock, PageToolbar, Segmented} from "@agenta/ui/composed"
import {PanePage, PaneRoot, PaneSaveToast, PaneToastProvider} from "@agenta/ui/pane"
import {PhoneScreenHeader, useIsPhone} from "@agenta/ui/phone"
import {
    ReportOpenViewItemContext,
    ViewRequestContext,
    type OpenViewItem,
    type ViewRequest,
} from "@agenta/ui/view-stack"
import {useAtomValue} from "jotai"
import {useRouter} from "next/router"

import {AccessTab} from "../agent-layout/AccessTab"
import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import {AgentMenu} from "../agent-layout/AgentMenu"
import {useAgentPageBuilder} from "../agent-layout/AgentPageBuilderHost"
import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {useConfigSaveStatus} from "../agent-layout/useConfigSaveStatus"
import {agentPageHref} from "../agent-sidebar/agentPages"
import {usePublishPageContext} from "../builder/pageContext"
import {ConfigPane} from "../chat/ConfigPane"
import {SessionWorkspaceDrawers} from "../chat/SessionWorkspaceDrawers"
import {usePrefillInNewSession} from "../chat/usePrefillInNewSession"
import {useTriggerTestRun} from "../chat/useTriggerTestRun"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {PANE_INSET_BLEED} from "../page-layout/pageFrame"
import {PageLayout} from "../page-layout/PageLayout"

import {AgentBuilderButton} from "./AgentBuilderButton"
import {CONFIGURATION_TABS, isConfigurationTab, type ConfigurationTab} from "./configurationTabs"
import type {PageViewStackGuardApi} from "./PageViewStackGuard"
import {ReportViewsOpen} from "./ReportViewsOpen"
import {AgentConfigSectionsSkeleton} from "./states/AgentConfigSectionsSkeleton"
import {useConfigurationRevision} from "./useConfigurationRevision"

/** The agent's Configuration page: the session pane's sections and views, in the page layout. */
export const AgentConfigurationScreen = ({
    workspaceId,
    projectId,
    agentId,
    tab,
}: {
    workspaceId: string
    projectId: string
    agentId: string
    tab: ConfigurationTab
}) => {
    const t = useT(agentSidebarCatalog, agentLayoutPanelCatalog, agentPagesPageCatalog)
    const tControls = useT(schemaControlsCatalog)
    useBindProjectContext(projectId)
    const router = useRouter()
    const phone = useIsPhone()
    const {revisionId, pin, failed, retry, retrying} = useConfigurationRevision(agentId)
    const base = `/w/${workspaceId}/p/${projectId}`
    const builder = useAgentPageBuilder()
    // "Create with AI" writes to this agent, in a new session.
    usePrefillInNewSession({agentId, base})
    const agentName = useAtomValue(agentNameAtomFamily(agentId))
    const saveStatus = useConfigSaveStatus([revisionId])
    // An automation's "Test run" starts a new session of this agent, as from the panel.
    useTriggerTestRun({entityId: revisionId, agentId, base})
    // The builder reads the open tab and the item an open view shows.
    const [item, setItem] = useState<OpenViewItem | null>(null)
    usePublishPageContext({kind: "configuration", tab, ...(item ? {item} : {})})
    // The open views: a form with edits asks before a navigation.
    const guard = useRef<PageViewStackGuardApi | null>(null)
    // On a phone a section row opens the section as its own page.
    const sectionScreen = usePhoneSectionScreen(phone)
    const shownSection = sectionScreen.shown

    // The switch shows only with no view open, so a tab switch drops no form.
    const openTab = (next: ConfigurationTab) => {
        sectionScreen.close()
        void router.replace({query: {...router.query, tab: next}}, undefined, {shallow: true})
    }

    const body =
        tab === "access" ? (
            <AccessTab
                agentId={agentId}
                workspaceId={workspaceId}
                projectId={projectId}
                onOpenChannels={() => void router.push(agentPageHref(base, agentId, "channels"))}
            />
        ) : failed ? (
            <ErrorBlock
                title={tControls("entityUi.schemaControls.configCouldNotLoad")}
                onRetry={retry}
                retrying={retrying}
            />
        ) : !revisionId ? (
            <AgentConfigSectionsSkeleton />
        ) : (
            <ConfigPane entityId={revisionId} page />
        )

    const configuration = t("agentSidebar.configuration")
    // An open view hides the page head; on a phone it covers the page as its own screen.
    const [viewsOpen, setViewsOpen] = useState(false)
    // An open view edits the held version: no update, manual or automatic, under it.
    const {update} = useAgentVersionFollow({
        revisionId,
        workflowId: agentId,
        onUpdate: viewsOpen ? undefined : pin,
        autoUpdate: true,
    })
    // The agent menu is in the page head, outside the stack its views open in.
    const requestView = useCallback(
        ({view, params, target}: ViewRequest) =>
            guard.current?.stack.open(view, params, target) ?? Promise.resolve(false),
        [],
    )
    const phoneSection = phone && shownSection && revisionId ? shownSection : null
    const screen =
        phone && (viewsOpen || phoneSection)
            ? {
                  header: viewsOpen ? null : (
                      <PhoneScreenHeader
                          title={phoneSection?.title ?? configuration}
                          backTitle={configuration}
                          onBack={sectionScreen.close}
                      />
                  ),
              }
            : undefined
    const fill = !screen && viewsOpen
    // One tree on every width, so a resize or a section keeps the open views and their edits.
    return (
        <PaneToastProvider>
            <ViewRequestContext.Provider value={requestView}>
                <PaneSaveToast status={saveStatus} />
                <PageLayout
                    holdsPane
                    workspaceId={workspaceId}
                    projectId={projectId}
                    width="md"
                    title={configuration}
                    description={t("agentPages.page.configurationDescription")}
                    actions={
                        <>
                            <AgentBuilderButton />
                            <AgentMenu
                                trigger="more"
                                agentId={agentId}
                                name={agentName ?? ""}
                                projectId={projectId}
                                base={base}
                                phone={phone}
                                update={update}
                            />
                        </>
                    }
                    screen={screen}
                    // An open view or the Automations list fills the page and scrolls inside it.
                    fillBody={fill}
                    // Inside an item its own crumb and footer are the header (no page head over it).
                    headClassName={viewsOpen ? "hidden" : undefined}
                    toolbar={
                        viewsOpen ? undefined : (
                            <PageToolbar
                                actions={
                                    // The size of the pane's own tabs.
                                    <div
                                        className="flex"
                                        data-lift=""
                                        data-part-size={phone ? "phone" : undefined}
                                    >
                                        <Segmented
                                            aria-label={configuration}
                                            value={tab}
                                            onChange={(next) => {
                                                if (isConfigurationTab(next)) openTab(next)
                                            }}
                                            options={CONFIGURATION_TABS.map((key) => ({
                                                value: key,
                                                label: t(`agentLayout.panel.${key}`),
                                            }))}
                                        />
                                    </div>
                                }
                            />
                        )
                    }
                >
                    <div
                        className={
                            screen
                                ? "flex min-h-0 flex-1 flex-col"
                                : `${PANE_INSET_BLEED} flex min-h-0 flex-1 flex-col`
                        }
                        aria-busy={tab !== "access" && !revisionId && !failed}
                    >
                        <ReportOpenViewItemContext.Provider value={setItem}>
                            <PanePage phone={phone} features={PANE_FEATURES.agentPage}>
                                <AgentConfigHost
                                    agentId={agentId}
                                    revisionId={revisionId}
                                    projectId={projectId}
                                    readChannels={tab === "agent"}
                                    rootTitle={configuration}
                                    sectionScreen={sectionScreen}
                                    onWorkflowRevisionCommitted={pin}
                                    guardRef={guard}
                                >
                                    {() => (
                                        <>
                                            <ReportViewsOpen onChange={setViewsOpen} />
                                            {phoneSection && revisionId ? (
                                                <PaneRoot>
                                                    <ConfigPane entityId={revisionId} />
                                                </PaneRoot>
                                            ) : (
                                                body
                                            )}
                                        </>
                                    )}
                                </AgentConfigHost>
                            </PanePage>
                        </ReportOpenViewItemContext.Provider>
                    </div>
                </PageLayout>
                {/* An open Builder pane has its own. */}
                {builder?.open ? null : <SessionWorkspaceDrawers />}
            </ViewRequestContext.Provider>
        </PaneToastProvider>
    )
}
