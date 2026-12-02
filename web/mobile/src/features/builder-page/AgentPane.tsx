import {useEffect, useMemo, useRef, useState, type MutableRefObject} from "react"

import {
    AgentConfigSkeleton,
    SectionMarksContext,
    type MarkableSectionKey,
    type SectionMarks,
} from "@agenta/entity-ui/drill-in"
import {
    DriveSessionProvider,
    SessionFilesPane,
    sessionFilesPaneOpenAtomFamily,
} from "@agenta/entity-ui/drive"
import {formatNumber, useT} from "@agenta/i18n"
import agentLayoutPanelCatalog from "@agenta/i18n/catalogs/agentLayout.panel"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import schemaControlsCatalog from "@agenta/i18n/catalogs/entityUi.schemaControls"
import {LoadError} from "@agenta/ui/components/presentational"
import {PANE_FOOTER_CLASS, PaneFooterSlotContext} from "@agenta/ui/view-stack"
import {useSetAtom} from "jotai"

import {AccessTab} from "../agent-layout/AccessTab"
import {AgentConfigHost} from "../agent-layout/AgentConfigHost"
import {
    AGENT_CONFIG_TABPANEL_ID,
    AgentConfigTabs,
    agentConfigTabId,
} from "../agent-layout/AgentConfigTabs"
import {AutomationsTab} from "../agent-layout/AutomationsTab"
import {ChannelsTab} from "../agent-layout/ChannelsTab"
import {PaneBackContext, type PaneBack} from "../agent-layout/paneBack"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {useConfigurationRevision} from "../agent-pages/useConfigurationRevision"
import {ConfigPane} from "../chat/ConfigPane"
import {useTriggerTestRun} from "../chat/useTriggerTestRun"

import {followAction} from "./followBuilder"
import type {PaneTabRequest} from "./nextSteps"
import {PaneNewSessionButton} from "./PaneNewSessionButton"
import {PaneSessionList} from "./PaneSessionList"
import type {PaneSessionRequest} from "./paneSessionRequest"
import {PaneSessions, usePaneSessionPick} from "./PaneSessions"
import {PaneSessionSwitcher} from "./PaneSessionSwitcher"

/** The pane tabs of an agent tab (B03): the Configuration tabs, then Drives and Sessions. */
const PANE_TABS = ["agent", "automations", "channels", "access", "drives", "sessions"] as const
type PaneTab = (typeof PANE_TABS)[number]

/**
 * One agent tab of the builder page's pane: a row of pane tabs over the same views as the right
 * panel and the agent pages, with the same data. It opens on Agent. Only the open pane tab is
 * mounted.
 */
export const AgentPane = ({
    agentId,
    builderSaveToolCallId = null,
    builderSaveRevisionId = null,
    changedSections,
    onSectionOpened,
    guardRef,
    builderSessionId,
    workspaceId,
    projectId,
    following = true,
    sessionRequest = null,
    onSessionRequestDone,
    tabRequest = null,
    onTabRequestDone,
}: {
    agentId: string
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
    /** The builder chat: the session the Drives pane reads its session files from. */
    builderSessionId: string
    workspaceId: string
    projectId: string
    /** "Following the builder": off, a save or a test session only gives its pane tab a dot. */
    following?: boolean
    /** A session of this agent to show in the Sessions tab. */
    sessionRequest?: PaneSessionRequest | null
    /** The request was handled (shown, or marked with a dot). */
    onSessionRequestDone?: () => void
    /** A pane tab of this agent to show (a next steps row). */
    tabRequest?: PaneTabRequest | null
    onTabRequestDone?: () => void
}) => {
    const t = useT(builderPageCatalog, agentLayoutPanelCatalog)
    const tControls = useT(schemaControlsCatalog)
    const [tab, setTab] = useState<PaneTab>("agent")
    const {revisionId, pin, failed, retry} = useConfigurationRevision(agentId)
    const sessionPick = usePaneSessionPick(projectId, agentId)
    const sessions = sessionPick.query
    const sessionCount = sessions.data?.total ?? sessions.data?.sessions?.length ?? 0
    // An automation's "Run now" starts a new session of this agent, as from the panel.
    useTriggerTestRun({entityId: revisionId, agentId, base: `/w/${workspaceId}/p/${projectId}`})
    // The Agent pane tab's dot: the builder saved a change the pane did not move to show.
    const [agentDot, setAgentDot] = useState(false)
    // The Sessions pane tab's dot: the builder started a test session the pane did not show.
    const [sessionsDot, setSessionsDot] = useState(false)
    // Each request with focus bumps it, so the session's composer takes the focus.
    const [focusKey, setFocusKey] = useState<number | null>(null)
    // A view open inside a tab (a channel's manage view) puts its back link in the header.
    const [paneBack, setPaneBack] = useState<PaneBack | null>(null)
    // The Sessions tab opens on its latest session; its back link shows the whole list.
    const [sessionsList, setSessionsList] = useState(false)
    const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null)
    // The open pane tab's views: an open form with edits asks before a switch.
    const openTab = async (next: PaneTab) => {
        if (next === tab) return
        if (guardRef.current && !(await guardRef.current.stack.closeAll())) return
        setTab(next)
        if (next === "agent") setAgentDot(false)
        if (next === "sessions") {
            setSessionsList(false)
            setSessionsDot(false)
        }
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
        void openTab(tabRequest.tab)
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

    const needsRevision = tab === "agent" || tab === "automations"
    // With no session to open, the tab shows the list (with "New session").
    const showSessionList = sessionsList || !sessionPick.session
    const sessionsBack: PaneBack | null =
        tab === "sessions" && !showSessionList
            ? {
                  title: t("builder.page.sessions"),
                  onBack: () => setSessionsList(true),
                  currentNode: <PaneSessionSwitcher pick={sessionPick} />,
                  actions: <PaneNewSessionButton pick={sessionPick} />,
              }
            : null
    let body
    if (needsRevision && failed)
        body = (
            <div className="p-4">
                <LoadError
                    framed
                    title={tControls("entityUi.schemaControls.configCouldNotLoad")}
                    onRetry={retry}
                />
            </div>
        )
    else if (needsRevision && !revisionId)
        body = (
            // The loaded tab's 16 px line; the cards hang 10 px out of it, as loaded.
            <div className="h-full px-4">
                <AgentConfigSkeleton />
            </div>
        )
    else if (tab === "agent" && revisionId)
        body = (
            <SectionMarksContext.Provider value={sectionMarks}>
                <ConfigPane entityId={revisionId} column />
            </SectionMarksContext.Provider>
        )
    else if (tab === "automations" && revisionId)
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
        body = <AccessTab agentId={agentId} workspaceId={workspaceId} projectId={projectId} />
    else if (tab === "drives")
        body = (
            <PaneDrives
                agentId={agentId}
                revisionId={revisionId}
                builderSessionId={builderSessionId}
            />
        )
    else if (showSessionList)
        body = (
            <PaneSessionList
                pick={sessionPick}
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
    else
        body = (
            <PaneSessions
                pick={sessionPick}
                agentId={agentId}
                projectId={projectId}
                workspaceId={workspaceId}
                focusKey={focusKey}
            />
        )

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
                {() => (
                    <div data-pane="" className="ag-panel-raised flex h-full min-h-0 flex-col">
                        <AgentConfigTabs
                            tabs={PANE_TABS.map((key) => ({
                                key,
                                label: label(key),
                                adornment:
                                    key === "agent" && agentDot ? (
                                        <span
                                            data-testid="pane-tab-dot"
                                            role="img"
                                            aria-label={t("builder.page.changedByBuilder")}
                                            className="size-1.5 shrink-0 rounded-round bg-info"
                                        />
                                    ) : key === "sessions" && (sessionCount > 0 || sessionsDot) ? (
                                        <span className="flex items-center gap-1">
                                            {sessionCount > 0 ? (
                                                <span className="text-meta tabular-nums text-muted-foreground">
                                                    {formatNumber(sessionCount)}
                                                </span>
                                            ) : null}
                                            {sessionsDot ? (
                                                <span
                                                    data-testid="pane-tab-sessions-dot"
                                                    role="img"
                                                    aria-label={t("builder.page.changedByBuilder")}
                                                    className="size-1.5 shrink-0 rounded-round bg-info"
                                                />
                                            ) : null}
                                        </span>
                                    ) : null,
                            }))}
                            value={tab}
                            onSelect={(key) => void openTab(key)}
                            back={sessionsBack ?? paneBack}
                        />
                        <PaneBackContext.Provider value={setPaneBack}>
                            <PaneFooterSlotContext.Provider value={footerSlot}>
                                <div
                                    id={AGENT_CONFIG_TABPANEL_ID}
                                    role="tabpanel"
                                    // The session header replaces the tab row, so the panel takes its name.
                                    aria-labelledby={
                                        sessionsBack ? undefined : agentConfigTabId(tab)
                                    }
                                    aria-label={sessionsBack?.title}
                                    className="min-h-0 flex-1"
                                >
                                    {body}
                                </div>
                            </PaneFooterSlotContext.Provider>
                        </PaneBackContext.Provider>
                        <div ref={setFooterSlot} className={PANE_FOOTER_CLASS} />
                    </div>
                )}
            </AgentConfigHost>
        </div>
    )
}

/**
 * The Drives pane tab: the agent's drives in the Files pane. Its open state is the page's own
 * (`builder-page:<agent>`), so opening it here does not open the Files pane on the agent's pages.
 */
const PaneDrives = ({
    agentId,
    revisionId,
    builderSessionId,
}: {
    agentId: string
    revisionId: string | null
    builderSessionId: string
}) => {
    const scope = `builder-page:${agentId}`
    const setOpen = useSetAtom(sessionFilesPaneOpenAtomFamily(scope))
    useEffect(() => setOpen(true), [setOpen])
    return (
        <DriveSessionProvider
            sessionId={builderSessionId}
            artifactId={agentId}
            revisionId={revisionId}
        >
            <SessionFilesPane scope={scope} sessionId={builderSessionId} closeControl="none" />
        </DriveSessionProvider>
    )
}
