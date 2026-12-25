import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from "react"

import {CONFIG_REVEAL_TTL_MS, configPaneRevealRequestAtom} from "@agenta/chat/state"
import {
    driveQuickLookAtomFamily,
    DriveLinkContext,
    filesDrawerStagedAtomFamily,
    SessionFilesPane,
    useSessionFilesPane,
} from "@agenta/entity-ui/drive"
import {useT} from "@agenta/i18n"
import agentLayoutHeaderCatalog from "@agenta/i18n/catalogs/agentLayout.header"
import agentLayoutPhoneCatalog from "@agenta/i18n/catalogs/agentLayout.phone"
import builderPageCatalog from "@agenta/i18n/catalogs/builder.page"
import {userAtom} from "@agenta/shared/state"
import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {COMPACT_WINDOW_QUERY} from "@agenta/ui/hooks"
import {
    PaneBar,
    PaneFeaturesProvider,
    PaneFrame,
    PaneShell,
    paneTabId,
    PaneViewHeader,
    usePaneMode,
    type PaneTab,
} from "@agenta/ui/pane"
import {
    restartSystemBack,
    useSystemBack,
    ViewRequestContext,
    type ViewRequest,
} from "@agenta/ui/view-stack"
import {useAtom, useAtomValue, useStore, type ExtractAtomValue} from "jotai"
import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import type {BuilderSubject} from "../builder/pageContext"
import {useBuilderSplitMenu} from "../builder/useBuilderSplitMenu"
import {ChatLoading} from "../chat/states/ChatStates"
import {ConfigPaneLoading} from "../chat/states/ConfigPaneLoading"
import {useDriveUrlSync} from "../chat/useDriveUrlSync"
import {viewFormDirtyAtom} from "../chat/viewFormDirty"

import {AgentPanelContext, type AgentPanelApi, type PanelViewRequest} from "./agentPanelContext"
import {
    agentPanelStateAtomFamily,
    nextPanelContent,
    nextPanelTab,
    PANEL_CONTENTS,
    panelStateKey,
    type PanelContent,
} from "./agentPanelState"
import {useConfirmLeave} from "./LeaveGuardProvider"
import {PANE_FEATURES} from "./paneFeatures"
import {useConfigSaveStatus} from "./useConfigSaveStatus"

// Each content loads on first use, so the session page does not carry it.
const ConfigurationContent = dynamic(
    () => import("./ConfigurationContent").then((m) => m.ConfigurationContent),
    {ssr: false, loading: ConfigPaneLoading},
)
const BuilderPanel = dynamic(() => import("../builder/BuilderPanel").then((m) => m.BuilderPanel), {
    ssr: false,
    loading: ChatLoading,
})

/** The session column beside a docked panel: the agent's name, the session and the icons. */
const SESSION_COLUMN_MIN = 360

/** The id of the body that the panel's tabs control. */
const PANEL_BODY_ID = "agent-panel-body"

export interface AgentLayoutProps {
    agentId: string | null
    sessionId: string
    /** The revision the Configuration content edits. Null: no configuration (hidden agent, no agent). */
    revisionId: string | null
    /** A private agent the reader cannot see: no Configuration and no Builder. */
    agentHidden: boolean
    workspaceId: string
    projectId: string
    /** Mirror the Files selection in the URL; only where the URL names this session. */
    deepLinks: boolean
    /** The session header. It reads the panel through `useAgentPanel`. */
    header: ReactNode
    /** The conversation. It stays mounted exactly once at every width. */
    conversation: ReactNode
}

export const AgentLayoutBody = (props: AgentLayoutProps) => (
    <PaneFeaturesProvider features={PANE_FEATURES.playground}>
        <AgentLayout {...props} />
    </PaneFeaturesProvider>
)

const AgentLayout = ({
    agentId,
    sessionId,
    revisionId,
    agentHidden,
    workspaceId,
    projectId,
    deepLinks,
    header,
    conversation,
}: AgentLayoutProps) => {
    const t = useT(agentLayoutPhoneCatalog, agentLayoutHeaderCatalog, builderPageCatalog)
    const confirmLeave = useConfirmLeave()
    const user = useAtomValue(userAtom)
    const panelKey = panelStateKey(user?.id ?? "anonymous", projectId)
    const [state, setState] = useAtom(agentPanelStateAtomFamily(panelKey))
    // Files, Configuration and Builder share this one width and full page.
    const [full, setFull] = useState(false)
    const kind = usePaneMode({full})
    const phone = kind === "phone"
    // The full page belongs to one session: another session opens at the stored width.
    useEffect(() => setFull(false), [sessionId, setFull])

    // Files keeps its production open state and URL sync; the panel follows it.
    const filesScope = agentId ?? sessionId
    const files = useSessionFilesPane(filesScope, sessionId)
    const driveLink = useDriveUrlSync({sessionId, open: files.open, enabled: deepLinks})

    const canConfigure = Boolean(revisionId && agentId) && !agentHidden
    const available = useMemo<Record<PanelContent, boolean>>(
        () => ({
            files: true,
            configuration: canConfigure,
            builder: Boolean(agentId) && !agentHidden,
        }),
        [canConfigure, agentId, agentHidden],
    )
    // A content the screen cannot show (no configuration, no builder) stays closed.
    // Files keeps its production open state (deep links, a file card, a staged drop open it) and
    // its own close. The panel shows Files exactly while that state is open.
    // On a phone the panel covers the session: a reload opens the conversation, not the stored panel.
    const openedHere = useRef(false)
    const stored = phone && !openedHere.current ? null : state.content
    const content: PanelContent | null = files.open
        ? "files"
        : stored === "configuration" && canConfigure
          ? "configuration"
          : stored === "builder" && available.builder
            ? "builder"
            : null

    // A swap away from Files closes it, which clears what it was holding (files staged by a drop,
    // the file in quick look). They are put aside here and given back when Files opens again.
    const store = useStore()
    // Kept per session: the page stays mounted across sessions of one agent, and one session's
    // staged files must never land in another's.
    const setAside = useRef(
        new Map<
            string,
            {
                staged: ExtractAtomValue<ReturnType<typeof filesDrawerStagedAtomFamily>>
                quickLook: ExtractAtomValue<ReturnType<typeof driveQuickLookAtomFamily>>
            }
        >(),
    )
    const putAside = useCallback(() => {
        const staged = store.get(filesDrawerStagedAtomFamily(sessionId))
        const quickLook = store.get(driveQuickLookAtomFamily(sessionId))
        if (staged.length || quickLook) setAside.current.set(sessionId, {staged, quickLook})
        else setAside.current.delete(sessionId)
    }, [store, sessionId])
    const giveBack = useCallback(() => {
        const kept = setAside.current.get(sessionId)
        setAside.current.delete(sessionId)
        if (!kept) return
        // A new request that opened Files wins over what was put aside.
        if (store.get(filesDrawerStagedAtomFamily(sessionId)).length === 0)
            store.set(filesDrawerStagedAtomFamily(sessionId), kept.staged)
        if (!store.get(driveQuickLookAtomFamily(sessionId)) && kept.quickLook)
            store.set(driveQuickLookAtomFamily(sessionId), kept.quickLook)
    }, [store, sessionId])

    // These two effects run in this order (restore, then follow): the restore resets
    // `filesWasOpen`, so the follow never reads a scope change as an opening or a close.
    const filesWasOpen = useRef(files.open)
    // Files is scoped by agent, and the scope changes once the agent resolves: each new scope
    // restores again. A stored Files content opens Files after a reload.
    const restoredScope = useRef<string | null>(null)
    useEffect(() => {
        // Keyed by the stored preference too: the user can resolve after the first render.
        const restoreKey = `${panelKey}|${filesScope}`
        if (restoredScope.current === restoreKey) return
        restoredScope.current = restoreKey
        filesWasOpen.current = files.open
        const onPhone = window.matchMedia(COMPACT_WINDOW_QUERY).matches
        if (stored === "files" && !files.open && !onPhone) files.openPane()
    }, [panelKey, filesScope, stored, files])

    // Files opened or closed from anywhere moves the panel with it, at the stored width.
    useEffect(() => {
        if (files.open && !filesWasOpen.current) {
            setState({content: "files"})
            setFull(false)
            giveBack()
        }
        if (!files.open && filesWasOpen.current && stored === "files") {
            setState({content: null})
            setFull(false)
        }
        filesWasOpen.current = files.open
    }, [files.open, stored, setState, setFull, giveBack])

    const setContent = useCallback(
        (next: PanelContent | null) => {
            openedHere.current = true
            if (next === "files") {
                if (!files.open) files.openPane()
            } else if (files.open) {
                // A swap keeps what Files held; closing the panel from Files drops it, as the
                // pane's own close does.
                if (next) putAside()
                else setAside.current.delete(sessionId)
                files.close()
            }
            setState({content: next})
            setFull(false)
        },
        [files, setState, setFull, putAside, sessionId],
    )

    // A header icon that swaps the content hands the panel the focus, so Escape reaches it.
    const panelRef = useRef<HTMLElement>(null)
    const focusPanel = useCallback(() => {
        const panel = panelRef.current
        if (panel && !panel.contains(document.activeElement)) panel.focus({preventScroll: true})
    }, [])
    const toggle = useCallback(
        async (clicked: PanelContent) => {
            // A content this screen cannot show (a hidden agent, no builder yet) is not offered.
            if (!available[clicked]) return false
            const next = nextPanelContent(content, clicked)
            if (!(await confirmLeave(next ? "swap" : "close"))) return false
            setContent(next)
            if (next) requestAnimationFrame(focusPanel)
            return true
        },
        [confirmLeave, content, setContent, available, focusPanel],
    )
    const close = useCallback(async () => {
        if (!(await confirmLeave("close"))) return false
        setContent(null)
        return true
    }, [confirmLeave, setContent])

    const tabs = PANEL_CONTENTS.filter(
        (tab) => available[tab] && (tab === content || !state.closedTabs.includes(tab)),
    )
    const closeTab = async (closed: PanelContent) => {
        if (closed === content) {
            const next = nextPanelTab(tabs, closed)
            if (!(await confirmLeave(next ? "swap" : "close"))) return
            setContent(next)
        }
        setState({closedTabs: [...state.closedTabs.filter((tab) => tab !== closed), closed]})
    }
    const openTab = async (next: PanelContent) => {
        if (next === content || !(await confirmLeave("swap"))) return
        setContent(next)
    }

    // On a phone the open panel covers the session: the browser back closes it, as its back arrow
    // does.
    useSystemBack(phone && content ? 1 : 0, "panel", close)
    // The panel stays open across a move to another session: its entry moves to the new page. A
    // move the leave guard stopped (the person kept editing) gets its entry back the same way.
    const router = useRouter()
    useEffect(() => {
        const onComplete = (_url: string, options?: {shallow?: boolean}) => {
            if (!options?.shallow) restartSystemBack()
        }
        const onError = (_error: unknown, _url: string, options?: {shallow?: boolean}) => {
            if (!options?.shallow) restartSystemBack()
        }
        router.events.on("routeChangeComplete", onComplete)
        router.events.on("routeChangeError", onError)
        return () => {
            router.events.off("routeChangeComplete", onComplete)
            router.events.off("routeChangeError", onError)
        }
    }, [router.events])

    // "Show me the configuration" from elsewhere (model setup, the agent overview, a new agent).
    const [revealRequest, setRevealRequest] = useAtom(configPaneRevealRequestAtom)
    useEffect(() => {
        if (revealRequest === null) return
        if (Date.now() - revealRequest > CONFIG_REVEAL_TTL_MS) {
            setRevealRequest(null)
            return
        }
        if (!canConfigure) return
        setRevealRequest(null)
        // Configuration already open on another tab: only the tab changes, nothing is left.
        if (content === "configuration") {
            setState({configTab: "agent"})
            return
        }
        void confirmLeave("swap").then((ok) => {
            if (!ok) return
            setContent("configuration")
            setState({configTab: "agent"})
            requestAnimationFrame(focusPanel)
        })
    }, [
        revealRequest,
        canConfigure,
        content,
        confirmLeave,
        setContent,
        setState,
        setRevealRequest,
        focusPanel,
    ])

    // A chat card opens its view in the Configuration content.
    const [viewRequest, setViewRequest] = useState<PanelViewRequest | null>(null)
    const takeViewRequest = useCallback(() => setViewRequest(null), [])
    const requestView = useCallback(
        async (request: ViewRequest) => {
            if (content !== "configuration") {
                if (!(await confirmLeave("swap"))) return false
                setContent("configuration")
            }
            return new Promise<boolean>((resolve) =>
                setViewRequest((waiting) => {
                    // The newer request wins; the one before it did not open.
                    waiting?.resolve(false)
                    return {request, resolve}
                }),
            )
        },
        [content, confirmLeave, setContent],
    )

    // "Create with AI" writes its prompt in the Builder chat.
    const prefillRequest = useAtomValue(composerPrefillRequestAtom)
    const lastPrefill = useRef(prefillRequest)
    useEffect(() => {
        if (prefillRequest === lastPrefill.current) return
        lastPrefill.current = prefillRequest
        if (!prefillRequest || content === "builder") return
        void confirmLeave("swap").then((ok) => ok && setContent("builder"))
    }, [prefillRequest, content, confirmLeave, setContent])

    const builderSubject = useMemo<BuilderSubject>(
        () => ({kind: "agent", id: agentId ?? "", name: ""}),
        [agentId],
    )
    const api = useMemo<AgentPanelApi>(
        () => ({
            content,
            toggle,
            close,
            configTab: state.configTab,
            setConfigTab: (configTab) => setState({configTab}),
            phone,
            viewRequest,
            takeViewRequest,
            available,
        }),
        [
            content,
            toggle,
            close,
            state.configTab,
            setState,
            phone,
            viewRequest,
            takeViewRequest,
            available,
        ],
    )
    const closeBuilder = useCallback(() => void close(), [close])
    const [builderHref, setBuilderHref] = useState<string | null>(null)
    const builderSplitMenu = useBuilderSplitMenu(builderHref)

    // Contents stay mounted after first use (hidden), so a swap keeps their state and an upload
    // in Files is never aborted.
    const [mounted, setMounted] = useState<Set<PanelContent>>(new Set())
    useEffect(() => {
        if (content && !mounted.has(content)) setMounted(new Set(mounted).add(content))
    }, [content, mounted])

    // The last content stays drawn while the panel closes.
    const [lastContent, setLastContent] = useState(content)
    if (content && content !== lastContent) setLastContent(content)
    const shown = content ?? lastContent

    const formDirty = useAtomValue(viewFormDirtyAtom)
    const saveStatus = useConfigSaveStatus(canConfigure ? revisionId : null)
    const label = (tab: PanelContent) => t(`agentLayout.header.${tab}`)
    const closedTabs = PANEL_CONTENTS.filter((tab) => available[tab] && !tabs.includes(tab))
    const bar = (
        <PaneBar
            tabs={tabs.map(
                (tab): PaneTab<PanelContent> => ({
                    id: tab,
                    label: label(tab),
                    status: tab === "configuration" && formDirty ? "dirty" : "idle",
                    closable: true,
                }),
            )}
            active={shown}
            panelId={PANEL_BODY_ID}
            onActivate={(tab) => void openTab(tab)}
            onCloseTab={closeTab}
            add={
                closedTabs.length > 0
                    ? {
                          kind: "items",
                          label: t("builder.page.openItem"),
                          items: closedTabs.map((tab) => ({
                              key: tab,
                              label: label(tab),
                              onSelect: () => void openTab(tab),
                          })),
                      }
                    : undefined
            }
            saveStatus={saveStatus}
            fullScreen={{
                on: full,
                onToggle: () => setFull(!full),
                menu: shown === "builder" ? builderSplitMenu : undefined,
            }}
            close={{onClose: () => void close()}}
        />
    )

    const isFiles = shown === "files"

    const panelBody = (
        <>
            {mounted.has("files") || isFiles ? (
                <div className={isFiles ? "ag-pane-swap flex h-full min-h-0 flex-col" : "hidden"}>
                    {/* On a phone Files covers the session: the phone header returns to it. */}
                    {phone ? (
                        <PaneViewHeader
                            crumbs={[
                                {
                                    key: "session",
                                    title: {kind: "text", text: t("agentLayout.phone.session")},
                                    onSelect: () => void close(),
                                },
                                {key: "files", title: {kind: "text", text: label("files")}},
                            ]}
                            onBack={() => void close()}
                        />
                    ) : null}
                    <div className="min-h-0 flex-1">
                        <DriveLinkContext.Provider value={driveLink.links}>
                            <SessionFilesPane
                                scope={filesScope}
                                sessionId={sessionId}
                                onSelectionChange={driveLink.onSelectionChange}
                                readOnly={phone}
                                touch={phone}
                            />
                        </DriveLinkContext.Provider>
                    </div>
                </div>
            ) : null}
            {canConfigure && (mounted.has("configuration") || content === "configuration") ? (
                <div
                    className={shown === "configuration" ? "ag-pane-swap h-full min-h-0" : "hidden"}
                >
                    <ConfigurationContent
                        key={agentId}
                        agentId={agentId!}
                        revisionId={revisionId!}
                        sessionId={sessionId}
                        workspaceId={workspaceId}
                        projectId={projectId}
                    />
                </div>
            ) : null}
            {available.builder && (mounted.has("builder") || content === "builder") ? (
                <div className={shown === "builder" ? "ag-pane-swap h-full min-h-0" : "hidden"}>
                    {/* No page session id goes into the builder: it runs its own chat. */}
                    <BuilderPanel
                        subject={builderSubject}
                        workspaceId={workspaceId}
                        projectId={projectId}
                        onClose={closeBuilder}
                        phone={phone}
                        onPageHref={setBuilderHref}
                    />
                </div>
            ) : null}
        </>
    )

    return (
        <AgentPanelContext.Provider value={api}>
            <ViewRequestContext.Provider value={canConfigure ? requestView : null}>
                <PaneFrame
                    open={content !== null}
                    kind={kind}
                    width={state.width}
                    onWidthCommit={(width) => setState({width})}
                    pageMinWidth={SESSION_COLUMN_MIN}
                    pageHeader={header}
                    // Under the session header, whose icons swap the content.
                    floatTopClass="top-12"
                    label={shown ? label(shown) : ""}
                    onClose={() => void close()}
                    paneRef={panelRef}
                    // A phone's header has one menu for every content.
                    returnFocusIds={[`agent-panel-icon-${shown}`, "agent-panel-more"]}
                    // The stored open state can arrive late, with the person in the composer.
                    focusOnOpen={false}
                    // `ag-canvas`: where the composer takes dropped files.
                    page={
                        <div className="ag-canvas flex h-full min-h-0 min-w-0 flex-1 flex-col">
                            {conversation}
                        </div>
                    }
                >
                    <PaneShell bar={phone ? null : bar}>
                        <div
                            id={PANEL_BODY_ID}
                            role={phone ? undefined : "tabpanel"}
                            aria-labelledby={
                                phone || !shown ? undefined : paneTabId(PANEL_BODY_ID, shown)
                            }
                            className="min-h-0 flex-1"
                        >
                            {panelBody}
                        </div>
                    </PaneShell>
                </PaneFrame>
            </ViewRequestContext.Provider>
        </AgentPanelContext.Provider>
    )
}
