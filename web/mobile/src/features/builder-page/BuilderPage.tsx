import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {ChildSessionsContext} from "@agenta/chat/transcript"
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
import builderPanelCatalog from "@agenta/i18n/catalogs/builder.panel"
import {userAtom} from "@agenta/shared/state"
import {firstReadFailed} from "@agenta/shared/utils"
import {
    PaneBar,
    PaneFeaturesProvider,
    PaneFrame,
    PaneIconButton,
    PaneLayoutProvider,
    PaneShell,
    PaneToastContext,
    PaneToaster,
    paneTabId,
    usePaneFeatures,
    usePaneMode,
    usePaneToastPlace,
    type PaneAction,
    type PaneLayout,
    type PaneTab,
} from "@agenta/ui/pane"
import {Spinner} from "@agenta/ui/ui"
import {ViewRequestContext, type ViewRequest} from "@agenta/ui/view-stack"
import {ArrowSquareOut, ArrowsLeftRight, Eye, EyeSlash, SidebarSimple} from "@phosphor-icons/react"
import type {UIMessage} from "ai"
import {useAtomValue, useStore} from "jotai"

import {PageTitle} from "@/components/PageTitle"

import {viewTab} from "../agent-layout/agentPanelState"
import {PANE_FEATURES} from "../agent-layout/paneFeatures"
import {useConfigSaveStatus} from "../agent-layout/useConfigSaveStatus"
import type {PageViewStackGuardApi} from "../agent-pages/PageViewStackGuard"
import {openMainSidebar, useSelectedSidebar} from "../agent-sidebar/selectedSidebar"
import {linkedAgentIdOf} from "../builder/builderChatLink"
import {newBuilderSessionId} from "../builder/newBuilderSession"
import {BuilderChatLoading} from "../builder/states/BuilderChatLoading"
import {BuilderComposerLoading} from "../builder/states/BuilderComposerLoading"
import {openAgentInNewTab, swapToAgent} from "../builder/swapToAgent"
import {SessionWorkspaceDrawers} from "../chat/SessionWorkspaceDrawers"
import {ChatLoading} from "../chat/states/ChatStates"
import {ChatUnreachable} from "../chat/states/ChatUnreachable"
import type {StartedSession} from "../chat/useChildSessions"
import {useChildSessionsView} from "../chat/useChildSessionsView"
import {useSessionHeader} from "../chat/useSessionHeader"
import {viewFormDirtyAtom} from "../chat/viewFormDirty"
import {useBindProjectContext} from "../context/useBindProjectContext"
import {AppShell} from "../nav/AppShell"
import {NavDrawer} from "../nav/NavDrawer"

import {BuilderChatTitle} from "./BuilderChatTitle"
import {
    readBuilderPaneLayout,
    writeBuilderPaneLayout,
    type BuilderPaneLayout,
} from "./builderLayout"
import {BuilderPageChat} from "./BuilderPageChat"
import {BuilderPaneContext, type BuilderPaneApi} from "./builderPaneContext"
import {BuilderPaneHome} from "./BuilderPaneHome"
import {createBuilderSidebarScope} from "./builderSidebarScope"
import {BuilderTabContent} from "./BuilderTabContent"
import {
    builderTabKey,
    CONFIGURATION_TAB,
    FILES_TAB,
    SETTINGS_TAB,
    type BuilderTab,
} from "./builderTabs"
import {
    NEXT_STEP_PANE_TABS,
    NextStepsContext,
    type NextStepsActions,
    type PaneTabRequest,
} from "./nextSteps"
import {OpenAgentContext, type OpenAgent} from "./openAgent"
import {PaneAddMenu} from "./PaneAddMenu"
import type {AgentRef} from "./paneAgent"
import type {PaneViewRequest} from "./PaneRequestedView"
import type {PaneSessionRequest} from "./paneSessionRequest"
import type {BuilderSettingsSection} from "./SettingsTabRoot"
import {TabMark} from "./tabKindIcons"
import {useBuilderTabs} from "./useBuilderTabs"
import {usePrivateAgents} from "./usePrivateAgents"

/** The chat keeps at least this width beside the pane, in px. */
const CHAT_MIN_WIDTH = 320

/** The id of the body that the pane's tabs control. */
const BUILDER_PANE_BODY_ID = "builder-pane-body"

const OPEN_PANE_ID = "builder-open-pane"

const PHONE_CHAT: PaneLayout = {kind: "phone"}
const PAGE_CHAT: PaneLayout = {kind: "page"}

interface BuilderPageProps {
    workspaceId: string
    projectId: string
    routeChatId: string | null
    /** `?tab=<kind>:<id>` as the address holds it. */
    tab: string | undefined
    /** `?new=agent`: a new chat for a new agent, which shows ideas for one. */
    newAgent?: boolean
}

/**
 * The builder page: the builder sidebar, the chat, and the pane with the builder tabs of the
 * chat (the agents its builder results saved, the items the person opened, the tab a link
 * names). `/builder` is a new chat; its first message moves the address to `/builder/{chatId}`
 * with a replace, on the same page file, so nothing remounts.
 */
export const BuilderPage = (props: BuilderPageProps) => (
    <PaneFeaturesProvider features={PANE_FEATURES.builderPage}>
        <BuilderPageBody {...props} />
    </PaneFeaturesProvider>
)

const BuilderPageBody = ({
    workspaceId,
    projectId,
    routeChatId,
    tab,
    newAgent = false,
}: BuilderPageProps) => {
    const t = useT(builderPageCatalog, builderPanelCatalog, agentLayoutHeaderCatalog)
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
    // The sessions this chat's builder started (design D8); "View" opens one in the pane.
    const onViewChild = useCallback((child: StartedSession) => {
        if (!child.agent) return
        void showSessionRef.current(child.agent, {
            session: child.session,
            focus: false,
            follow: false,
        })
    }, [])
    const childSessions = useChildSessionsView({
        projectId,
        workspaceId,
        chatId: sessionId,
        onView: onViewChild,
    })
    const {onMessagesChanged: onTabMessages} = tabs
    const {onMessagesChanged: onChildMessages} = childSessions
    const onMessagesChanged = useCallback(
        (messages: UIMessage[]) => {
            onTabMessages(messages)
            onChildMessages(messages)
        },
        [onTabMessages, onChildMessages],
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
    if (firstReadFailed(builder) || (!builder.isPending && !builderRevisionId))
        chat = (
            <ChatUnreachable
                title={t("builder.panel.unreachable")}
                onRetry={() => void builder.refetch()}
                retrying={builder.isFetching}
            />
        )
    else if (!builderRevisionId || !userId)
        chat = routeChatId ? (
            <ChatLoading />
        ) : (
            <BuilderChatLoading
                place="page"
                composer={
                    <BuilderComposerLoading
                        placeholder={t("builder.page.placeholderNew")}
                        sessionId={sessionId}
                    />
                }
            />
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
                // A project with no agents has no agent for the quick actions to work on.
                newAgent={newAgent || agents.data?.length === 0}
            />
        )

    // On a compact window the pane and the chat do not fit side by side: the pane shows full screen
    // when the person opens it, and this choice is not stored (a wider window keeps its layout).
    const features = usePaneFeatures()
    // The pane shows what the builder does, unless this host turned the feature off.
    const following = features.followBuilder && layout.following
    const kind = usePaneMode({full: false})
    const phone = kind === "phone"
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
    const home = useRef<HTMLDivElement>(null)
    const paneOpen = (Boolean(activeTab) || paneHome) && (phone ? phonePane : !layout.hidden)
    const paneKind = usePaneMode({full: paneOpen && !phone && layout.fullScreen})
    const paneFull = paneKind === "page"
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
    // A view that the chat opens (a provider's key, an integration, a secret), over its tab.
    const [viewRequest, setViewRequest] = useState<(PaneViewRequest & {tabKey: string}) | null>(
        null,
    )
    // Another tab before the view opened: it did not open.
    const viewLost =
        viewRequest !== null && (showHome || viewRequest.tabKey !== tabs.state.active)
            ? viewRequest
            : null
    useEffect(() => {
        if (!viewLost) return
        viewLost.resolve(false)
        setViewRequest((held) => (held === viewLost ? null : held))
    }, [viewLost])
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
    /** The Builder's own draft is on the Configuration tab; the project's things are in Settings. */
    const showView = async (request: ViewRequest) => {
        const tab = request.target.kind === "agent_draft" ? CONFIGURATION_TAB : SETTINGS_TAB
        if (!(await openTab(tab))) return false
        if (phone) setPhonePane(true)
        else setLayout({hidden: false})
        return new Promise<boolean>((resolve) =>
            setViewRequest((waiting) => {
                // The newer request wins; the one before it did not open.
                waiting?.resolve(false)
                return {request, resolve, tabKey: builderTabKey(tab)}
            }),
        )
    }
    const showViewRef = useRef(showView)
    showViewRef.current = showView
    const requestView = useCallback((request: ViewRequest) => showViewRef.current(request), [])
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
    // A pane tab of an agent ("Connect a channel"), or a view over it ("Review" on a saved change).
    const [tabRequest, setTabRequest] = useState<PaneTabRequest | null>(null)
    if (tabRequest && (activeTab?.kind !== "agent" || activeTab.id !== tabRequest.agentId))
        setTabRequest(null)
    /** Opens the agent's tab in the pane on the right, with the pane open. */
    const showAgent = async (agent: AgentRef, request?: Omit<PaneTabRequest, "agentId">) => {
        if (!(await openTab({kind: "agent", id: agent.id, name: agent.name}))) return false
        if (request) setTabRequest({agentId: agent.id, ...request})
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
    // One stable value for the chat.
    const openAgent = useCallback<OpenAgent>(
        (agent, view) => showAgentRef.current(agent, view ? {tab: viewTab(view), view} : undefined),
        [],
    )
    const nextSteps = useMemo<NextStepsActions>(
        () => ({
            testIt: (agent) =>
                void showSessionRef.current(agent, {session: null, focus: true, follow: false}),
            openStep: (agent, kind) =>
                void showAgentRef.current(agent, {tab: NEXT_STEP_PANE_TABS[kind]}),
        }),
        [],
    )
    // A new test session of the active tab's agent: the pane follows it (design D9). The calls in
    // the chat's first messages are history; each call is followed once.
    const followTarget = useRef({agentId: null as string | null, shown: false})
    followTarget.current = {
        agentId: activeTab?.kind === "agent" ? activeTab.id : null,
        shown: !showHome,
    }
    const {byCallId, claimNew} = childSessions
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
    // On a phone an open view is a screen of its own: its header is the only one.
    const [viewOpen, setViewOpen] = useState(false)
    // Each agent revision a tab held on this page. A closed or hidden tab can still hold an unsaved edit.
    const [heldRevisions, setHeldRevisions] = useState<readonly string[]>([])
    const paneApi = useMemo<BuilderPaneApi>(
        () => ({
            openModelProviders: (section?: BuilderSettingsSection) =>
                void openModelProvidersRef.current(section),
            openAgent,
            onViewOpen: setViewOpen,
            onRevisionHeld: (revisionId) =>
                setHeldRevisions((held) =>
                    held.includes(revisionId) ? held : [...held, revisionId],
                ),
        }),
        [openAgent],
    )
    // The automation tab whose content still loads.
    const [loadingTab, setLoadingTab] = useState<string | null>(null)
    const saveStatus = useConfigSaveStatus([builderRevisionId, ...heldRevisions])
    const formDirty = useAtomValue(viewFormDirtyAtom)
    const privateAgents = usePrivateAgents(
        tabs.state.tabs.filter((held) => held.kind === "agent").map((held) => held.id),
    )
    const shownKey = showHome ? null : tabs.state.active
    const paneTab = (held: BuilderTab): PaneTab => {
        const id = builderTabKey(held)
        const name = label(held)
        const named = Boolean(agentNames.get(held.id) || held.name)
        const automationLoading = id === shownKey && id === loadingTab
        return {
            id,
            label: name,
            mark: automationLoading ? (
                <Spinner role="presentation" size="small" />
            ) : (
                <TabMark tab={held} size={16} />
            ),
            status:
                id === shownKey && formDirty
                    ? "dirty"
                    : held.kind === "agent" && !named && agents.isPending
                      ? "loading"
                      : "idle",
            badge: held.dot ? t("builder.page.changedByBuilder") : undefined,
            closable: true,
            tooltip: privateAgents.has(held.id)
                ? {title: name, detail: t("builder.page.privateAgent")}
                : undefined,
        }
    }
    const paneActions: PaneAction[] =
        features.followBuilder && !phone && !showHome && activeTab?.kind === "agent"
            ? [
                  {
                      key: "follow",
                      label: following
                          ? t("builder.page.followingBuilderTooltip")
                          : t("builder.page.followBuilderTooltip"),
                      icon: following ? <Eye aria-hidden /> : <EyeSlash aria-hidden />,
                      display: "icon",
                      pressed: following,
                      onSelect: () => setLayout({following: !following}),
                  },
              ]
            : []
    const bar = (
        <PaneBar
            tabs={tabs.state.tabs.map(paneTab)}
            active={shownKey}
            panelId={BUILDER_PANE_BODY_ID}
            onActivate={async (key) => {
                if (key === shownKey) return
                if (!showHome && !(await leaveActiveTab())) return
                setPaneHome(false)
                tabs.activate(key)
            }}
            onCloseTab={async (key) => {
                if (key === shownKey && !(await leaveActiveTab())) return
                // The last tab closed: the pane stays open on its home list.
                const last = tabs.state.tabs.length === 1
                if (last) setPaneHome(true)
                tabs.close(key)
                if (last)
                    requestAnimationFrame(() => home.current?.querySelector("button")?.focus())
            }}
            add={{
                kind: "panel",
                label: t("builder.page.openItem"),
                children: (close) => (
                    <PaneAddMenu
                        close={close}
                        onOpenAgent={(agent) =>
                            void openTab({kind: "agent", id: agent.id, name: agent.name})
                        }
                        onOpenFiles={() => void openTab(FILES_TAB)}
                        onOpenSettings={() => void openTab(SETTINGS_TAB)}
                        onOpenConfiguration={() => void openTab(CONFIGURATION_TAB)}
                    />
                ),
            }}
            saveStatus={paneOpen ? saveStatus : undefined}
            actions={paneActions}
            fullScreen={{
                on: paneFull,
                onToggle: () => setLayout({fullScreen: !layout.fullScreen}),
                menu:
                    !showHome && activeTab?.kind === "agent"
                        ? [
                              {
                                  key: "swap",
                                  icon: <ArrowsLeftRight aria-hidden />,
                                  label: t("builder.page.swapWithChat"),
                                  onSelect: () => swapTo(activeTab.id),
                              },
                              {
                                  key: "new-tab",
                                  icon: <ArrowSquareOut aria-hidden />,
                                  label: t("builder.page.openAgentInNewTab", {
                                      agent: activeAgentName || t("builder.page.kindAgent"),
                                  }),
                                  onSelect: () => openAgentTab(activeTab.id),
                              },
                          ]
                        : undefined,
            }}
            close={{label: t("builder.page.hideOpenItems"), onClose: hidePane}}
        />
    )
    // The toasts of the chat and its header show at the foot of the chat, not over the pane; a
    // failed save too, while the pane is closed.
    const chatToasts = usePaneToastPlace()
    const chatHeader = (
        <PaneToastContext.Provider value={chatToasts}>
            <header className="box-border flex h-header shrink-0 md:h-12 items-center gap-2 border-0 border-b border-solid border-border-muted bg-background px-3 md:pl-4">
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
                {paneOpen ? null : (
                    <PaneIconButton
                        id={OPEN_PANE_ID}
                        label={t("builder.page.openItems")}
                        onClick={openPane}
                    >
                        <SidebarSimple aria-hidden className="-scale-x-100" />
                    </PaneIconButton>
                )}
            </header>
        </PaneToastContext.Provider>
    )
    const chatColumn = (
        // On a phone the chat is a screen of its own: its menus are sheets.
        <PaneLayoutProvider layout={phone ? PHONE_CHAT : PAGE_CHAT}>
            <section
                aria-label={title}
                className="relative flex h-full min-h-0 min-w-0 flex-col bg-background"
            >
                <div className="min-h-0 flex-1">
                    <ChildSessionsContext.Provider value={childSessions.view}>
                        <OpenAgentContext.Provider value={openAgent}>
                            <NextStepsContext.Provider value={nextSteps}>
                                <ViewRequestContext.Provider value={requestView}>
                                    {chat}
                                </ViewRequestContext.Provider>
                            </NextStepsContext.Provider>
                        </OpenAgentContext.Provider>
                    </ChildSessionsContext.Provider>
                </div>
                <PaneToaster />
            </section>
        </PaneLayoutProvider>
    )

    const pane = (
        <PaneShell bar={phone && viewOpen ? null : bar}>
            {showHome || !activeTab ? (
                <div ref={home} className="ag-pane-swap min-h-0 flex-1">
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
                    id={BUILDER_PANE_BODY_ID}
                    aria-labelledby={paneTabId(BUILDER_PANE_BODY_ID, builderTabKey(activeTab))}
                    className="ag-pane-swap min-h-0 flex-1"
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
                        viewRequest={viewRequest}
                        onViewRequestTaken={() => setViewRequest(null)}
                        following={following}
                        sessionRequest={sessionRequest}
                        onSessionRequestDone={() => setSessionRequest(null)}
                        tabRequest={tabRequest}
                        onTabRequestDone={() => setTabRequest(null)}
                        onAutomationState={({name, loading}) => {
                            const key = builderTabKey(activeTab)
                            setLoadingTab(loading ? key : null)
                            tabs.rename(key, name)
                        }}
                    />
                </div>
            )}
        </PaneShell>
    )

    return (
        <BuilderPaneContext.Provider value={paneApi}>
            <PageTitle title={title} />
            <AppShell workspaceId={workspaceId} projectId={projectId} scope={sidebarScope}>
                <div className="relative h-full min-h-0" data-testid="builder-page">
                    <PaneToastContext.Provider value={chatToasts}>
                        <PaneFrame
                            open={paneOpen}
                            kind={paneKind}
                            width={layout.width}
                            onWidthCommit={(width) => setLayout({width})}
                            pageMinWidth={CHAT_MIN_WIDTH}
                            pageHeader={chatHeader}
                            label={t("builder.page.openItems")}
                            onClose={hidePane}
                            // Its own button hides this pane; Escape does not.
                            escapeCloses={false}
                            returnFocusIds={[OPEN_PANE_ID]}
                            saveStatus={saveStatus}
                            page={chatColumn}
                        >
                            {pane}
                        </PaneFrame>
                    </PaneToastContext.Provider>
                    <div
                        ref={setDialogHost}
                        className="pointer-events-none absolute inset-0 z-modal [contain:layout]"
                    />
                </div>
            </AppShell>
            <ViewRequestContext.Provider value={requestView}>
                <SessionWorkspaceDrawers />
            </ViewRequestContext.Provider>
        </BuilderPaneContext.Provider>
    )
}
