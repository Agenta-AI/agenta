import {useEffect, useMemo, useRef, useState, type MutableRefObject} from "react"

import {
    AgentConfigSkeleton,
    SectionMarksContext,
    type MarkableSectionKey,
    type SectionMarks,
} from "@agenta/entity-ui/drill-in"
import {useT} from "@agenta/i18n"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import agentSidebarCatalog from "@agenta/i18n/catalogs/agentSidebar"
import automationsEditorCatalog from "@agenta/i18n/catalogs/automations.editor"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {sessionRowVm} from "@agenta/sessions/row"
import {PaneBody, PaneInnerView, PaneRoot, PaneSegments, paneTabId} from "@agenta/ui/pane"
import {Plus} from "@phosphor-icons/react"

import {AccessTab} from "../agent-layout/AccessTab"
import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import {AutomationsTab} from "../agent-layout/AutomationsTab"
import {ChannelsTab} from "../agent-layout/ChannelsTab"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {useConfigurationRevision} from "../agent-pages/useConfigurationRevision"
import {ConfigPane} from "../chat/ConfigPane"
import {useTriggerTestRun} from "../chat/useTriggerTestRun"

import {useBuilderPane} from "./builderPaneContext"
import {ConfigSectionScreen} from "./ConfigSectionScreen"
import {followAction} from "./followBuilder"
import type {PaneTabRequest} from "./nextSteps"
import {PaneDrives} from "./PaneDrives"
import {PaneLoadFailed} from "./PaneLoadFailed"
import {PaneSessionList} from "./PaneSessionList"
import {PaneSessionMenuRows} from "./PaneSessionMenuRows"
import type {PaneSessionRequest} from "./paneSessionRequest"
import {PaneSessions, usePaneSessionPick} from "./PaneSessions"
import {ReportPaneView} from "./ReportPaneView"

/** The pane tabs of an agent tab (B03): the Configuration tabs, then Drives and Sessions. */
const PANE_TABS = ["agent", "automations", "channels", "access", "drives", "sessions"] as const
type PaneTab = (typeof PANE_TABS)[number]

/** The id of the body that the segments control. */
const AGENT_PANE_BODY_ID = "builder-agent-body"

/**
 * One agent tab of the builder page's pane: a row of pane tabs over the same views as the right
 * panel and the agent pages, with the same data. It opens on Agent. Only the open pane tab is
 * mounted.
 */
export const AgentPane = ({
    agentId,
    agentName = "",
    builderSaveToolCallId = null,
    builderSaveRevisionId = null,
    changedSections,
    onSectionOpened,
    guardRef,
    workspaceId,
    projectId,
    following = true,
    sessionRequest = null,
    onSessionRequestDone,
    tabRequest = null,
    onTabRequestDone,
}: {
    agentId: string
    /** Names the first crumb of the session list. */
    agentName?: string
    /** The tool call of the builder's latest save of this agent in this visit; the pane follows it. */
    builderSaveToolCallId?: string | null
    /** The revision that save made; the pane shows it unless a form still edits the held one. */
    builderSaveRevisionId?: string | null
    /** Agent panel sections the builder changed ("Changed by the builder"). */
    changedSections?: MarkableSectionKey[]
    /** The person opened or used a section marked as changed. */
    onSectionOpened?: (section: MarkableSectionKey) => void
    /** The open pane tab's views, shared with the page so it can ask before a builder tab change. */
    guardRef: MutableRefObject<PageViewStackGuardApi | null>
    workspaceId: string
    projectId: string
    /** "Following the builder": off, a save or a test session only gives its pane tab a dot. */
    following?: boolean
    /** A session of this agent to show in the Sessions tab. */
    sessionRequest?: PaneSessionRequest | null
    /** The request was handled (shown, or marked with a dot). */
    onSessionRequestDone?: () => void
    /** A pane tab of this agent to show, and a view over it. */
    tabRequest?: PaneTabRequest | null
    onTabRequestDone?: () => void
}) => {
    const t = useT(
        builderPageCatalog,
        agentLayoutPanelCatalog,
        agentSidebarCatalog,
        schemaControlsCatalog,
        automationsEditorCatalog,
    )
    const [tab, setTab] = useState<PaneTab>("agent")
    const {revisionId, pin, failed, retry, retrying} = useConfigurationRevision(agentId)
    const reportRevision = useBuilderPane()?.onRevisionHeld
    useEffect(() => {
        if (revisionId) reportRevision?.(revisionId)
    }, [reportRevision, revisionId])
    const sessionPick = usePaneSessionPick(projectId, agentId)
    // An automation's "Run now" starts a new session of this agent, as from the panel.
    useTriggerTestRun({entityId: revisionId, agentId, base: `/w/${workspaceId}/p/${projectId}`})
    // The Agent pane tab's dot: the builder saved a change the pane did not move to show.
    const [agentDot, setAgentDot] = useState(false)
    // The Sessions pane tab's dot: the builder started a test session the pane did not show.
    const [sessionsDot, setSessionsDot] = useState(false)
    // Each request with focus bumps it, so the session's composer takes the focus.
    const [focusKey, setFocusKey] = useState<number | null>(null)
    // The Sessions tab opens on its latest session; its back link shows the whole list.
    const [sessionsList, setSessionsList] = useState(false)
    // The open pane tab's views: an open form with edits asks before a switch.
    /** Resolves false when the person keeps the form on screen. */
    const openTab = async (next: PaneTab) => {
        if (next === tab) return true
        if (guardRef.current && !(await guardRef.current.stack.closeAll())) return false
        setTab(next)
        if (next === "agent") setAgentDot(false)
        if (next === "sessions") {
            setSessionsList(false)
            setSessionsDot(false)
        }
        return true
    }

    // Follow the builder (the 10 second rule): a save of this agent shows the Agent pane tab,
    // unless the person clicked in the pane in the last 10 seconds or a form has edits; then the
    // Agent pane tab gets a dot.
    const lastPointerDown = useRef<number | null>(null)
    // Null at mount: a pane that mounts after the save (the save opened its tab, or the tab
    // opened while the builder saved) still shows it. The page only passes a save of this agent.
    const followed = useRef<string | null>(null)
    useEffect(() => {
        if (!builderSaveToolCallId || builderSaveToolCallId === followed.current) return
        followed.current = builderSaveToolCallId
        const dirty = guardRef.current?.stack.dirty ?? false
        // The pane shows the version the builder saved, unless a form still edits the held one.
        if (!dirty && builderSaveRevisionId) pin(builderSaveRevisionId)
        const action = followAction<PaneTab>({
            paneTab: tab,
            target: "agent",
            now: Date.now(),
            lastPointerDown: lastPointerDown.current,
            dirty,
            following,
        })
        if (action === "show") {
            // The tab's open (clean) views close first, as on a tab switch, so Agent shows.
            void (async () => {
                if (guardRef.current && !(await guardRef.current.stack.closeAll())) return
                setTab("agent")
                setAgentDot(false)
            })()
        } else if (action === "dot") setAgentDot(true)
        // Only a new save is followed; the pane tab on screen is read at that moment.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [builderSaveToolCallId])

    // A session to show: "View" and "Test it" show it; a new test session follows the rule above
    // (target Sessions), else Sessions gets a dot.
    useEffect(() => {
        // The page passes only a request of this agent.
        if (!sessionRequest) return
        onSessionRequestDone?.()
        const {session, focus, follow} = sessionRequest
        const showing =
            tab === "sessions" &&
            !sessionsList &&
            Boolean(session) &&
            sessionPick.session?.session_id === session?.session_id
        const action = follow
            ? followAction({
                  paneTab: showing ? "session" : "other",
                  target: "session",
                  now: Date.now(),
                  lastPointerDown: lastPointerDown.current,
                  dirty: guardRef.current?.stack.dirty ?? false,
                  following,
              })
            : "show"
        if (action === "dot") return setSessionsDot(true)
        if (action === "none") return
        void (async () => {
            if (guardRef.current && !(await guardRef.current.stack.closeAll())) return
            if (session) sessionPick.show(session)
            else sessionPick.startNew()
            setTab("sessions")
            setSessionsList(false)
            setSessionsDot(false)
            if (focus) setFocusKey(Date.now())
        })()
        // Only a new request is handled; the pane on screen is read at that moment.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sessionRequest])

    useEffect(() => {
        if (!tabRequest || tabRequest.agentId !== agentId) return
        onTabRequestDone?.()
        const {tab: wanted, view} = tabRequest
        void openTab(wanted).then((shown) => {
            if (shown && view)
                void guardRef.current?.stack.open(view.view, view.params, view.target)
        })
        // Only a new request is handled.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tabRequest])

    const markLabel = t("builder.page.changedByBuilder")
    const sectionMarks = useMemo<SectionMarks | null>(
        () =>
            changedSections?.length && onSectionOpened
                ? {keys: new Set(changedSections), label: markLabel, onOpened: onSectionOpened}
                : null,
        [changedSections, markLabel, onSectionOpened],
    )

    let body
    if ((tab === "agent" || tab === "automations") && failed)
        body = (
            <PaneLoadFailed
                text={
                    tab === "automations"
                        ? t("automations.editor.errAgentLoadFailed")
                        : t("entityUi.schemaControls.configCouldNotLoad")
                }
                onRetry={retry}
                retrying={retrying}
            />
        )
    else if (tab === "agent")
        body = revisionId ? (
            <SectionMarksContext.Provider value={sectionMarks}>
                <ConfigPane entityId={revisionId} />
            </SectionMarksContext.Provider>
        ) : (
            <PaneBody>
                <AgentConfigSkeleton />
            </PaneBody>
        )
    else if (tab === "automations")
        body = (
            <AutomationsTab
                revisionId={revisionId}
                workspaceId={workspaceId}
                projectId={projectId}
            />
        )
    else if (tab === "channels")
        body = <ChannelsTab agentId={agentId} workspaceId={workspaceId} projectId={projectId} />
    else if (tab === "access")
        body = (
            <AccessTab
                agentId={agentId}
                workspaceId={workspaceId}
                projectId={projectId}
                onOpenChannels={() =>
                    void openTab("channels").then(() =>
                        // The button that asked for it is gone.
                        document.getElementById(paneTabId(AGENT_PANE_BODY_ID, "channels"))?.focus(),
                    )
                }
            />
        )
    else if (tab === "drives") body = <PaneDrives agentId={agentId} revisionId={revisionId} />
    else if (sessionsList || !sessionPick.session)
        body = (
            <PaneSessionList
                pick={sessionPick}
                agentName={agentName || t("builder.page.kindAgent")}
                onBack={() => void openTab("agent")}
                onOpen={(sessionId) => {
                    sessionPick.pick(sessionId)
                    setSessionsList(false)
                }}
                onNew={() => {
                    sessionPick.startNew()
                    setSessionsList(false)
                }}
            />
        )
    // With no session to open, the tab shows the list (with "New session").
    else {
        const showList = () => setSessionsList(true)
        const name = sessionRowVm(sessionPick.session, {pinned: false, pending: undefined}).title
        body = (
            <PaneInnerView
                crumbs={[
                    {
                        key: "sessions",
                        title: {kind: "text", text: t("builder.page.sessions")},
                        onSelect: showList,
                    },
                    {
                        key: "session",
                        title: {
                            kind: "menu",
                            text: name,
                            label: `${name}: ${t("builder.page.switchSession")}`,
                            children: <PaneSessionMenuRows pick={sessionPick} />,
                        },
                    },
                ]}
                onBack={showList}
                actions={[
                    {
                        key: "new",
                        label: t("agentSidebar.newSession"),
                        icon: <Plus aria-hidden />,
                        display: "button",
                        onSelect: sessionPick.startNew,
                    },
                ]}
            >
                <PaneSessions
                    pick={sessionPick}
                    agentId={agentId}
                    projectId={projectId}
                    workspaceId={workspaceId}
                    focusKey={focusKey}
                />
            </PaneInnerView>
        )
    }

    const label = (key: PaneTab) =>
        key === "drives"
            ? t("builder.page.drives")
            : key === "sessions"
              ? t("builder.page.sessions")
              : t(`agentLayout.panel.${key}`)

    return (
        <div
            className="h-full min-h-0"
            data-testid="builder-agent-pane"
            onPointerDownCapture={() => {
                lastPointerDown.current = Date.now()
            }}
        >
            <AgentConfigHost
                agentId={agentId}
                revisionId={revisionId}
                projectId={projectId}
                readChannels={tab === "agent"}
                rootTitle={label(tab)}
                onWorkflowRevisionCommitted={pin}
                guardRef={guardRef}
            >
                {(section) => (
                    <PaneRoot
                        segments={
                            <PaneSegments
                                label={t("builder.page.kindAgent")}
                                panelId={AGENT_PANE_BODY_ID}
                                segments={PANE_TABS.map((id) => ({
                                    id,
                                    label: label(id),
                                    badge:
                                        (id === "agent" && agentDot) ||
                                        (id === "sessions" && sessionsDot)
                                            ? markLabel
                                            : undefined,
                                }))}
                                value={tab}
                                onChange={(id) => void openTab(id)}
                            />
                        }
                    >
                        <div
                            key={tab}
                            id={AGENT_PANE_BODY_ID}
                            role="tabpanel"
                            aria-labelledby={paneTabId(AGENT_PANE_BODY_ID, tab)}
                            className="ag-pane-swap flex min-h-0 flex-1 flex-col"
                        >
                            <ReportPaneView section={tab === "agent" && section.shown !== null} />
                            <ConfigSectionScreen
                                section={tab === "agent" ? section.shown : null}
                                rootTitle={label("agent")}
                                onBack={section.close}
                            >
                                {body}
                            </ConfigSectionScreen>
                        </div>
                    </PaneRoot>
                )}
            </AgentConfigHost>
        </div>
    )
}
