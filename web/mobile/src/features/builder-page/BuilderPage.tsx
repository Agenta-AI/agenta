import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {useDriveDirtyGuard} from "@agenta/entities/drive"
import {
    agentWorkflowsListQueryStateAtom,
    builderAgentRevisionIdQueryAtom,
} from "@agenta/entities/workflow"
import type {MarkableSectionKey} from "@agenta/entity-ui/drill-in"
import {driveQuickLookAtomFamily} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {userAtom} from "@agenta/shared/state"
import {SimpleTooltip, SplitPane, usePaneSlide} from "@agenta/ui/composed"
import {COMPACT_WINDOW_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import {Button} from "@agenta/ui/ui"
import {ArrowsInSimple, ArrowsOutSimple, Eye, EyeSlash, SidebarSimple} from "@phosphor-icons/react"
import type {UIMessage} from "ai"
import {useAtomValue, useStore} from "jotai"

import {PageTitle} from "@/components/PageTitle"
import {cn} from "@/lib/utils"

import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {openMainSidebar, useSelectedSidebar} from "../agent-sidebar/selectedSidebar"
import {linkedAgentIdOf} from "../builder/builderChatLink"
import {newBuilderSessionId} from "../builder/newBuilderSession"
import {openAgentInNewTab, swapToAgent} from "../builder/swapToAgent"
import {SessionWorkspaceDrawers} from "../chat/SessionWorkspaceDrawers"
import {ChatLoading} from "../chat/states/ChatStates"
import {ChatUnreachable} from "../chat/states/ChatUnreachable"
import {ChildSessionCardsContext, type ChildSessionCards} from "../chat/childSessionCards"
import {useSessionHeader} from "../chat/useSessionHeader"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {AppShell} from "../nav/AppShell"
import {NavDrawer} from "../nav/NavDrawer"

import {agentIdOfLink} from "./agentLink"
import {BuilderChatTitle} from "./BuilderChatTitle"
import {
    PANE_MAX_WIDTH,
    PANE_MIN_WIDTH,
    readBuilderPaneLayout,
    writeBuilderPaneLayout,
    type BuilderPaneLayout,
} from "./builderLayout"
import {BuilderPageChat} from "./BuilderPageChat"
import {BuilderPaneContext, type BuilderPaneApi} from "./builderPaneContext"
import {BuilderPaneHome} from "./BuilderPaneHome"
import {BuilderSaveFailed} from "./BuilderSaveFailed"
import {createBuilderSidebarScope} from "./builderSidebarScope"
import {BUILDER_TAB_ID, BUILDER_TAB_PANEL_ID} from "./BuilderTabButton"
import {BuilderTabContent} from "./BuilderTabContent"
import {
    builderTabKey,
    CONFIGURATION_TAB,
    FILES_TAB,
    SETTINGS_TAB,
    type BuilderTab,
} from "./builderTabs"
import {BuilderTabStrip} from "./BuilderTabStrip"
import {
    NEXT_STEP_PANE_TABS,
    NextStepsContext,
    type NextStepsActions,
    type PaneTabRequest,
} from "./nextSteps"
import {PaneAddMenu} from "./PaneAddMenu"
import type {AgentRef} from "./paneAgent"
import type {PaneSessionRequest} from "./paneSessionRequest"
import {PaneSplitMenu, showsPaneSplitMenu} from "./PaneSplitMenu"
import type {BuilderSettingsSection} from "./SettingsTabRoot"
import {useBuilderTabs} from "./useBuilderTabs"
import {useChildSessions} from "../chat/useChildSessions"

/** The chat keeps at least this width beside the pane, in px. */
const CHAT_MIN_WIDTH = 320

/**
 * The builder page: the builder sidebar, the chat, and the pane with the builder tabs of the
 * chat (the agents its builder results saved, the items the person opened, the tab a link
 * names). `/builder` is a new chat; its first message moves the address to `/builder/{chatId}`
 * with a replace, on the same page file, so nothing remounts.
 */
export const BuilderPage = ({
    workspaceId,
    projectId,
    routeChatId,
    tab,
    newAgent = false,
}: {
    workspaceId: string
    projectId: string
    routeChatId: string | null
    /** `?tab=<kind>:<id>` as the address holds it. */
    tab: string | undefined
    /** `?new=agent`: a new chat for a new agent, which shows ideas for one. */
    newAgent?: boolean
}) => {
    const t = useT(builderPageCatalog, agentLayoutHeaderCatalog)
    useBindProjectContext(projectId)
    // An unsaved file edit in the Drives pane tab warns before a tab close, as on the session page.
    useDriveDirtyGuard()
    const userId = useAtomValue(userAtom)?.id ?? null
    const builder = useAtomValue(builderAgentRevisionIdQueryAtom)
    const builderRevisionId = builder.data ?? null

    // The chat on screen. A route change to another chat shows it; "New chat" (no id in the
    // address after a chat had one) starts a new one.
    const [sessionId, setSessionId] = useState(() => routeChatId ?? newBuilderSessionId())
    const routed = useRef(Boolean(routeChatId))
    useEffect(() => {
        if (routeChatId) {
            routed.current = true
            setSessionId(routeChatId)
        } else if (routed.current) {
            routed.current = false
            setSessionId(newBuilderSessionId())
        }
    }, [routeChatId])

    const linkedAgentId = useMemo(
        () => (userId ? linkedAgentIdOf(userId, projectId, sessionId) : null),
        [projectId, sessionId, userId],
    )
    const tabs = useBuilderTabs({
        sessionId,
        routeChatId,
        tab,
        linkedAgentId,
        workspaceId,
        projectId,
    })
    const activeTab =
        tabs.state.tabs.find((held) => builderTabKey(held) === tabs.state.active) ?? null
    // The sessions this chat's builder started, matched to its `start_session` calls (design D8).
    const testSessions = useChildSessions({projectId, chatId: sessionId})
    const {onMessagesChanged: onTabMessages} = tabs
    const {onMessagesChanged: onTestMessages} = testSessions
    const onMessagesChanged = useCallback(
        (messages: UIMessage[]) => {
            onTabMessages(messages)
            onTestMessages(messages)
        },
        [onTabMessages, onTestMessages],
    )
    const {clearChangedSection} = tabs
    const activeKey = tabs.state.active
    const onSectionOpened = useCallback(
        (section: MarkableSectionKey) => {
            if (activeKey) clearChangedSection(activeKey, section)
        },
        [activeKey, clearChangedSection],
    )
    // The active tab's open views: a form with edits asks before the tab changes or closes.
    const paneGuard = useRef<PageViewStackGuardApi | null>(null)
    const leaveActiveTab = async () => {
        const guard = paneGuard.current
        if (!guard) return true
        if (!(await guard.stack.closeAll())) return false
        // The address change of the tab switch goes through: the person already answered.
        guard.allowNext()
        return true
    }
    const onFirstSend = useCallback(
        (agent: AgentRef | null) => {
            if (routeChatId === sessionId) return
            routed.current = true
            tabs.onFirstSend(agent)
        },
        [routeChatId, sessionId, tabs],
    )

    // A tab shows its own name, else the agent list's name, else its kind.
    const agents = useAtomValue(agentWorkflowsListQueryStateAtom)
    const agentNames = useMemo(
        () =>
            new Map((agents.data ?? []).map((agent) => [agent.id, agent.name || agent.slug || ""])),
        [agents.data],
    )
    const kindLabels: Record<BuilderTab["kind"], string> = {
        agent: t("builder.page.kindAgent"),
        automation: t("builder.page.kindAutomation"),
        tool: t("builder.page.kindTool"),
        app: t("builder.page.kindApp"),
        files: t("builder.page.kindFiles"),
        settings: t("builder.page.kindSettings"),
        // The label every agent's config pane uses.
        configuration: t("agentLayout.header.configuration"),
    }
    const label = (held: BuilderTab) =>
        (held.kind === "agent" ? agentNames.get(held.id) : "") || held.name || kindLabels[held.kind]
    // The chip of the next message: the agent of the active tab (design D13, builder page).
    const activeAgentName = activeTab?.kind === "agent" ? label(activeTab) : ""
    const paneAgent = useMemo(
        () => (activeTab?.kind === "agent" ? {id: activeTab.id, name: activeAgentName} : null),
        [activeTab?.kind, activeTab?.id, activeAgentName],
    )

    const [layout, setLayoutState] = useState<BuilderPaneLayout>(readBuilderPaneLayout)
    const setLayout = (next: Partial<BuilderPaneLayout>) =>
        setLayoutState((held) => {
            const value = {...held, ...next}
            writeBuilderPaneLayout(value)
            return value
        })

    const selectedSidebar = useSelectedSidebar()
    const scope = useMemo(
        () => createBuilderSidebarScope(workspaceId, projectId, openMainSidebar),
        [projectId, workspaceId],
    )
    const sidebarScope = selectedSidebar.kind === "builder" ? scope : undefined

    // Dialog layer over the page, not the sidebar (B02); `contained` mode is non-modal and blurs.
    const [dialogHost, setDialogHost] = useState<HTMLDivElement | null>(null)

    const header = useSessionHeader(projectId, routeChatId ?? "")
    const title = (routeChatId && header.data?.name?.trim()) || t("builder.page.newChat")

    let chat
    if (builder.isPending || !userId) chat = <ChatLoading />
    else if (!builderRevisionId)
        chat = (
            <ChatUnreachable onRetry={() => void builder.refetch()} retrying={builder.isFetching} />
        )
    else
        chat = (
            <BuilderPageChat
                key={sessionId}
                builderRevisionId={builderRevisionId}
                sessionId={sessionId}
                isNew={routeChatId !== sessionId}
                userId={userId}
                workspaceId={workspaceId}
                projectId={projectId}
                paneAgent={paneAgent}
                activeTabKey={tabs.state.active}
                onFirstSend={onFirstSend}
                onMessagesChanged={onMessagesChanged}
                dialogContainer={dialogHost}
                chatName={title}
                // A project with no agents has no agent for the quick actions to work on.
                newAgent={newAgent || agents.data?.length === 0}
            />
        )

    // On a compact window the pane and the chat do not fit side by side: the pane shows full screen
    // when the person opens it, and this choice is not stored (a wider window keeps its layout).
    const phone = useWindowMatch(COMPACT_WINDOW_QUERY)
    const [phonePane, setPhonePane] = useState(false)
    // The pane shows its home list instead of a tab; a new chat starts with the pane closed.
    const [paneHome, setPaneHome] = useState(false)
    // Another chat, or a tab that opens (also one the builder opens), leaves the home list.
    const [homeFor, setHomeFor] = useState({sessionId, active: tabs.state.active})
    if (homeFor.sessionId !== sessionId || homeFor.active !== tabs.state.active) {
        setHomeFor({sessionId, active: tabs.state.active})
        if (homeFor.sessionId !== sessionId || tabs.state.active) setPaneHome(false)
    }
    const showHome = paneHome || !activeTab
    const paneOpen = (Boolean(activeTab) || paneHome) && (phone ? phonePane : !layout.hidden)
    const paneFull = paneOpen && (phone || (layout.fullScreen && !showHome))
    const openPane = () => {
        if (!activeTab) setPaneHome(true)
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
    }
    const hidePane = () => {
        setPaneHome(false)
        if (phone) setPhonePane(false)
        else setLayout({hidden: true, fullScreen: false})
    }
    // The section the Settings tab opens on, set by Manage model providers or the model banner's Set up.
    const [settingsRequest, setSettingsRequest] = useState<BuilderSettingsSection | null>(null)
    // A session the agent tab shows in its Sessions tab ("View", following, "Test it").
    const [sessionRequest, setSessionRequest] = useState<PaneSessionRequest | null>(null)
    // A request belongs to its agent's tab: another active tab drops it, so it never shows late.
    if (sessionRequest && (activeTab?.kind !== "agent" || activeTab.id !== sessionRequest.agentId))
        setSessionRequest(null)
    /** Resolves false when the person keeps the shown tab. */
    const openTab = async (next: BuilderTab) => {
        // Only a real change of the shown tab asks and passes the next navigation.
        const leaves = !showHome && builderTabKey(next) !== tabs.state.active
        if (leaves && !(await leaveActiveTab())) return false
        setPaneHome(false)
        tabs.open(next)
        return true
    }
    const openModelProviders = async (section: BuilderSettingsSection = "modelProviders") => {
        if (!(await openTab(SETTINGS_TAB))) return
        setSettingsRequest(section)
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
    }
    // One stable value, so the composer does not render again with each page render.
    const openModelProvidersRef = useRef(openModelProviders)
    openModelProvidersRef.current = openModelProviders
    // A file card or file link in the chat asks to open a file: the Files tab shows it.
    const openFiles = async () => {
        if (!(await openTab(FILES_TAB))) return
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
    }
    const openFilesRef = useRef(openFiles)
    openFilesRef.current = openFiles
    /** Opens the agent's tab and shows the session there, with the pane open. */
    const showSession = async (agent: AgentRef, request: Omit<PaneSessionRequest, "agentId">) => {
        if (!(await openTab({kind: "agent", id: agent.id, name: agent.name}))) return
        setSessionRequest({agentId: agent.id, ...request})
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
    }
    const showSessionRef = useRef(showSession)
    showSessionRef.current = showSession
    // A pane tab of an agent ("Connect a channel", "Share access", "Connect an app").
    const [tabRequest, setTabRequest] = useState<PaneTabRequest | null>(null)
    const showPaneTab = async (agent: AgentRef, paneTab: PaneTabRequest["tab"]) => {
        if (!(await openTab({kind: "agent", id: agent.id, name: agent.name}))) return
        setTabRequest({agentId: agent.id, tab: paneTab})
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
    }
    /** Opens the agent's tab in the pane on the right, with the pane open. */
    const showAgent = async (agent: AgentRef) => {
        if (!(await openTab({kind: "agent", id: agent.id, name: agent.name}))) return false
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
        return true
    }
    const showAgentRef = useRef(showAgent)
    showAgentRef.current = showAgent
    // "Swap with the chat": the agent's new session in this tab, the Builder panel on this chat.
    const store = useStore()
    const swapTo = (agentId: string) => {
        if (!userId) return
        void swapToAgent({
            store,
            userId,
            workspaceId,
            projectId,
            agentId,
            chatId: sessionId,
            confirm: leaveActiveTab,
        })
    }
    const openAgentTab = (agentId: string) => {
        if (!userId) return
        openAgentInNewTab({store, userId, workspaceId, projectId, agentId, chatId: sessionId})
    }
    const fullScreenButton = (
        <SimpleTooltip title={t("builder.page.fullScreen")}>
            <Button
                variant="ghost"
                size="icon-compact"
                aria-label={t("builder.page.fullScreen")}
                aria-pressed={layout.fullScreen}
                onClick={() => setLayout({fullScreen: !layout.fullScreen})}
            >
                {layout.fullScreen ? <ArrowsInSimple /> : <ArrowsOutSimple />}
            </Button>
        </SimpleTooltip>
    )
    // The rows of a next steps block (design D7), one stable value for the chat.
    const nextSteps: NextStepsActions = {
        testIt: (agent) => void showSession(agent, {session: null, focus: true, follow: false}),
        // Next to the chat, in the pane: the chat stays where it is.
        openAgent: (agent) => showAgent(agent),
        openStep: (agent, kind) => void showPaneTab(agent, NEXT_STEP_PANE_TABS[kind]),
    }
    const nextStepsRef = useRef(nextSteps)
    nextStepsRef.current = nextSteps
    const nextStepsActions = useMemo<NextStepsActions>(
        () => ({
            testIt: (agent) => nextStepsRef.current.testIt(agent),
            openAgent: (agent) => nextStepsRef.current.openAgent(agent),
            openStep: (agent, kind) => nextStepsRef.current.openStep(agent, kind),
        }),
        [],
    )
    const childSessionCards = useMemo<ChildSessionCards>(
        () => ({
            byCallId: testSessions.byCallId,
            loadState: testSessions.loadState,
            onView: (test) => {
                if (!test.agent) return
                void showSessionRef.current(test.agent, {
                    session: test.session,
                    focus: false,
                    follow: false,
                })
            },
        }),
        [testSessions.byCallId, testSessions.loadState],
    )
    // A new test session of the active tab's agent: the pane follows it (design D9). The calls in
    // the chat's first messages are history; each call is followed once.
    const followTarget = useRef({agentId: null as string | null, shown: false})
    followTarget.current = {
        agentId: activeTab?.kind === "agent" ? activeTab.id : null,
        shown: !showHome,
    }
    const {byCallId, claimNew} = testSessions
    useEffect(() => {
        for (const [callId, test] of byCallId) {
            // A session whose agent the list does not name yet waits for the list.
            if (!test.agent || !claimNew(callId)) continue
            const {agentId, shown} = followTarget.current
            if (!shown || test.agent.id !== agentId) continue
            setSessionRequest({agentId, session: test.session, focus: false, follow: true})
        }
    }, [byCallId, claimNew])
    const fileRequest = useAtomValue(driveQuickLookAtomFamily(sessionId))
    useEffect(() => {
        if (fileRequest) void openFilesRef.current()
    }, [fileRequest])
    const paneApi = useMemo<BuilderPaneApi>(
        () => ({
            openModelProviders: (section?: BuilderSettingsSection) =>
                void openModelProvidersRef.current(section),
            // A link to an agent of this project opens beside the chat, not in a new browser tab.
            openLink: (href) => {
                if (typeof window === "undefined") return null
                const agentId = agentIdOfLink(href, projectId, window.location.origin)
                return agentId ? () => void showAgentRef.current({id: agentId, name: ""}) : null
            },
        }),
        [projectId],
    )
    // Live width while the divider moves; stored when the drag ends.
    const [dragWidth, setDragWidth] = useState<number | null>(null)
    // MOTION: the pane slides open and closed like the session playground's panel.
    const paneSlide = usePaneSlide(paneOpen && !paneFull, dragWidth !== null)
    const chatColumn = (
        <section aria-label={title} className="flex h-full min-h-0 min-w-0 flex-col bg-background">
            {/* The same bottom border as the agent playground's header and the pane's tab row. */}
            <header className="box-border flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-border-muted px-3 md:pl-4">
                <NavDrawer workspaceId={workspaceId} projectId={projectId} scope={sidebarScope} />
                {routeChatId && routeChatId === sessionId ? (
                    <BuilderChatTitle
                        title={title}
                        session={header.data}
                        sessionId={sessionId}
                        workspaceId={workspaceId}
                        projectId={projectId}
                        userId={userId}
                    />
                ) : (
                    <span className="min-w-0 flex-1 truncate text-label text-foreground">
                        {title}
                    </span>
                )}
                {builderRevisionId && !paneFull ? (
                    <BuilderSaveFailed revisionId={builderRevisionId} />
                ) : null}
                {paneOpen ? null : (
                    <SimpleTooltip title={t("builder.page.openItems")}>
                        <Button
                            variant="ghost"
                            size="icon-compact"
                            aria-label={t("builder.page.openItems")}
                            onClick={openPane}
                        >
                            <SidebarSimple aria-hidden className="-scale-x-100" />
                        </Button>
                    </SimpleTooltip>
                )}
            </header>
            <div className="min-h-0 flex-1">
                <ChildSessionCardsContext.Provider value={childSessionCards}>
                    <NextStepsContext.Provider value={nextStepsActions}>
                        {chat}
                    </NextStepsContext.Provider>
                </ChildSessionCardsContext.Provider>
            </div>
        </section>
    )

    // The pane stays mounted while it is hidden or the chat is full screen, so neither an open
    // form in the pane nor a running answer in the chat is lost by a layout change.
    const pane = (
        <section
            aria-label={t("builder.page.openItems")}
            className="flex h-full min-h-0 min-w-0 flex-col bg-background"
        >
            <div className="flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-border-muted px-3">
                <BuilderTabStrip
                    tabs={tabs.state.tabs}
                    active={showHome ? null : tabs.state.active}
                    label={label}
                    onActivate={async (key) => {
                        if (!showHome && key === tabs.state.active) return
                        if (!showHome && !(await leaveActiveTab())) return
                        setPaneHome(false)
                        tabs.activate(key)
                    }}
                    onClose={async (key) => {
                        const shown = !showHome && key === tabs.state.active
                        if (shown && !(await leaveActiveTab())) return
                        // The last tab closed: the pane stays open on its home list.
                        if (tabs.state.tabs.length === 1) setPaneHome(true)
                        tabs.close(key)
                    }}
                    add={
                        showHome ? undefined : (
                            <PaneAddMenu
                                onOpenAgent={(agent) =>
                                    void openTab({kind: "agent", id: agent.id, name: agent.name})
                                }
                                onOpenFiles={() => void openTab(FILES_TAB)}
                                onOpenSettings={() => void openTab(SETTINGS_TAB)}
                                onOpenConfiguration={() => void openTab(CONFIGURATION_TAB)}
                            />
                        )
                    }
                />
                {/* The chat column, which holds this notice, is hidden while the pane is full. */}
                {builderRevisionId && paneFull ? (
                    <BuilderSaveFailed revisionId={builderRevisionId} />
                ) : null}
                {phone || showHome ? null : (
                    <>
                        {/* Only when the tabs overflow: it keeps the scrolled tabs off the buttons. */}
                        <span
                            aria-hidden
                            className="hidden h-4 w-px shrink-0 bg-border-muted [[data-tab-strip]:has([data-fade-left=true],[data-fade-right=true])+&]:block"
                        />
                        {activeTab?.kind === "agent" ? (
                            <SimpleTooltip
                                title={
                                    layout.following
                                        ? t("builder.page.followingBuilderTooltip")
                                        : t("builder.page.followBuilderTooltip")
                                }
                            >
                                <Button
                                    variant="ghost"
                                    size="compact"
                                    data-testid="builder-follow-switch"
                                    aria-pressed={layout.following}
                                    className={cn(
                                        "shrink-0",
                                        layout.following && "bg-selected text-foreground",
                                    )}
                                    onClick={(event) => {
                                        setLayout({following: !layout.following})
                                        // A pointer click lets go of focus, so the next key press
                                        // does not draw the keyboard ring on it; Enter or Space
                                        // (detail 0) keeps focus for keyboard use.
                                        if (event.detail > 0) event.currentTarget.blur()
                                    }}
                                >
                                    {layout.following ? (
                                        <Eye aria-hidden />
                                    ) : (
                                        <EyeSlash aria-hidden />
                                    )}
                                    {t("builder.page.followBuilder")}
                                </Button>
                            </SimpleTooltip>
                        ) : null}
                        {showsPaneSplitMenu(activeTab) ? (
                            <PaneSplitMenu
                                agentName={activeAgentName || t("builder.page.kindAgent")}
                                onSwap={() => swapTo(activeTab.id)}
                                onOpenInNewTab={() => openAgentTab(activeTab.id)}
                            >
                                {fullScreenButton}
                            </PaneSplitMenu>
                        ) : (
                            fullScreenButton
                        )}
                    </>
                )}
                <SimpleTooltip title={t("builder.page.hideOpenItems")}>
                    <Button
                        variant="ghost"
                        size="icon-compact"
                        aria-label={t("builder.page.hideOpenItems")}
                        onClick={hidePane}
                    >
                        <SidebarSimple aria-hidden weight="fill" className="-scale-x-100" />
                    </Button>
                </SimpleTooltip>
            </div>
            {/* MOTION-01: the kit's view-swap fade and slide when the pane shows another view. */}
            {showHome || !activeTab ? (
                <div className="ag-view-enter min-h-0 flex-1">
                    <BuilderPaneHome
                        tabs={tabs.state.tabs}
                        label={label}
                        onOpenTab={(held) => void openTab(held)}
                        onOpenAgent={(agent) =>
                            void openTab({kind: "agent", id: agent.id, name: agent.name})
                        }
                        onOpenFiles={() => void openTab(FILES_TAB)}
                        onOpenSettings={() => void openTab(SETTINGS_TAB)}
                        onOpenConfiguration={() => void openTab(CONFIGURATION_TAB)}
                    />
                </div>
            ) : (
                <div
                    key={builderTabKey(activeTab)}
                    role="tabpanel"
                    id={BUILDER_TAB_PANEL_ID}
                    aria-labelledby={BUILDER_TAB_ID}
                    className="ag-view-enter min-h-0 flex-1"
                >
                    {/* Only the active tab is mounted. */}
                    <BuilderTabContent
                        key={builderTabKey(activeTab)}
                        tab={activeTab}
                        builderSaveToolCallId={tabs.activeSaveToolCallId}
                        builderSaveRevisionId={tabs.activeSaveRevisionId}
                        onSectionOpened={onSectionOpened}
                        guardRef={paneGuard}
                        builderSessionId={sessionId}
                        workspaceId={workspaceId}
                        projectId={projectId}
                        settingsRequest={settingsRequest}
                        onSettingsRequestDone={() => setSettingsRequest(null)}
                        following={layout.following}
                        sessionRequest={sessionRequest}
                        onSessionRequestDone={() => setSessionRequest(null)}
                        tabRequest={tabRequest}
                        onTabRequestDone={() => setTabRequest(null)}
                    />
                </div>
            )}
        </section>
    )

    return (
        <BuilderPaneContext.Provider value={paneApi}>
            <PageTitle title={title} />
            <AppShell workspaceId={workspaceId} projectId={projectId} scope={sidebarScope}>
                <div className="relative h-full min-h-0" data-testid="builder-page">
                    {/* One tree for every layout: a change of layout never remounts the chat. */}
                    <SplitPane
                        className="h-full"
                        animate={paneSlide.animate}
                        paneSide="end"
                        paneSize={paneOpen && !paneFull ? (dragWidth ?? layout.width) : 0}
                        paneMin={paneOpen && !paneFull ? PANE_MIN_WIDTH : 0}
                        paneMax={PANE_MAX_WIDTH}
                        fillMin={paneOpen && !paneFull ? CHAT_MIN_WIDTH : 0}
                        resizable={paneOpen && !paneFull}
                        // B03: no grip on the line at rest.
                        gripOnHover
                        barHidden={!paneOpen || paneFull}
                        paneGrow={paneFull}
                        onResize={(size) => setDragWidth(size)}
                        onResizeEnd={(size) => {
                            setDragWidth(null)
                            setLayout({width: size})
                        }}
                        pane={pane}
                        // Invisible, not display:none, so the next open can slide from 0.
                        paneClassName={paneOpen || paneSlide.keepMounted ? undefined : "invisible"}
                        fill={chatColumn}
                        fillClassName={paneFull ? "hidden" : undefined}
                    />
                    <div
                        ref={setDialogHost}
                        className="pointer-events-none absolute inset-0 z-modal [contain:layout]"
                    />
                </div>
            </AppShell>
            {/* The automation and catalog drawers the pane's views open. */}
            <SessionWorkspaceDrawers />
        </BuilderPaneContext.Provider>
    )
}
