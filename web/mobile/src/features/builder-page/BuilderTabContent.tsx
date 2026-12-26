import type {MutableRefObject} from "react"

import type {MarkableSectionKey} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {EmptyBlock} from "@agenta/ui/composed"
import {PaneBody} from "@agenta/ui/pane"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"

import {AgentTabContent} from "./AgentTabContent"
import {AutomationTabContent} from "./AutomationTabContent"
import type {AutomationTabState} from "./AutomationTabRoot"
import {BuilderConfigurationTabContent} from "./BuilderConfigurationTabContent"
import type {BuilderTab} from "./builderTabs"
import {FilesTabContent} from "./FilesTabContent"
import type {PaneTabRequest} from "./nextSteps"
import type {PaneViewRequest} from "./PaneRequestedView"
import type {PaneSessionRequest} from "./paneSessionRequest"
import {SettingsTabContent} from "./SettingsTabContent"
import type {BuilderSettingsSection} from "./SettingsTabRoot"
import {TAB_KIND_ICONS} from "./tabKindIcons"

/**
 * The view of the active builder tab. An agent tab shows the agent's pane tabs, an automation tab
 * the automation view, the Files tab the files of this chat, the Settings tab the builder settings,
 * the Configuration tab the builder's own configuration. A tool tab and an app tab show a line until their views exist
 * (OPEN-QUESTIONS 3.24). `guardRef` holds the open views of the tab, so the page can ask before
 * it changes the tab.
 */
export const BuilderTabContent = ({
    tab,
    builderSaveToolCallId,
    builderSaveRevisionId,
    onSectionOpened,
    guardRef,
    builderSessionId,
    workspaceId,
    projectId,
    settingsRequest,
    onSettingsRequestDone,
    viewRequest,
    onViewRequestTaken,
    following,
    sessionRequest,
    onSessionRequestDone,
    tabRequest,
    onTabRequestDone,
    onAutomationState,
}: {
    tab: BuilderTab
    /** The builders latest save of this tabs agent in this visit (the pane follows it). */
    builderSaveToolCallId: string | null
    builderSaveRevisionId: string | null
    /** The person opened or used a section of this agent tab marked "Changed by the builder". */
    onSectionOpened: (section: MarkableSectionKey) => void
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    builderSessionId: string
    workspaceId: string
    projectId: string
    /** A section the Settings tab opens on. */
    settingsRequest: BuilderSettingsSection | null
    onSettingsRequestDone: () => void
    /** A view the chat asks for, over the Settings or the Configuration tab. */
    viewRequest: PaneViewRequest | null
    onViewRequestTaken: () => void
    /** "Following the builder" is on. */
    following: boolean
    /** A session the agent tab shows in its Sessions tab. */
    sessionRequest: PaneSessionRequest | null
    onSessionRequestDone: () => void
    /** A pane tab the agent tab shows (a next steps row). */
    tabRequest: PaneTabRequest | null
    onTabRequestDone: () => void
    /** The automation tab knows its name, or still loads it. */
    onAutomationState: (state: AutomationTabState) => void
}) => {
    const t = useT(builderPageCatalog)
    if (tab.kind === "agent")
        return (
            <AgentTabContent
                agentId={tab.id}
                builderSaveToolCallId={builderSaveToolCallId}
                builderSaveRevisionId={builderSaveRevisionId}
                changedSections={tab.changedSections}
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
    if (tab.kind === "automation")
        return (
            <AutomationTabContent
                automationId={tab.id}
                guardRef={guardRef}
                workspaceId={workspaceId}
                projectId={projectId}
                onState={onAutomationState}
            />
        )
    if (tab.kind === "files") return <FilesTabContent builderSessionId={builderSessionId} />
    if (tab.kind === "settings")
        return (
            <SettingsTabContent
                guardRef={guardRef}
                projectId={projectId}
                request={settingsRequest}
                onRequestDone={onSettingsRequestDone}
                viewRequest={viewRequest}
                onViewRequestTaken={onViewRequestTaken}
            />
        )
    if (tab.kind === "configuration")
        return (
            <BuilderConfigurationTabContent
                guardRef={guardRef}
                projectId={projectId}
                viewRequest={viewRequest}
                onViewRequestTaken={onViewRequestTaken}
            />
        )
    return (
        <PaneBody>
            <EmptyBlock
                icon={TAB_KIND_ICONS[tab.kind]}
                title={t("builder.page.itemNotShown")}
                description={t("builder.page.itemNotShownLine")}
            />
        </PaneBody>
    )
}
