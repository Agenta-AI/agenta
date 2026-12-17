import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react"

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
import {userAtom} from "@agenta/shared/state"
import {composerPrefillRequestAtom} from "@agenta/shared/state"
import {useMediaQuery} from "@agenta/ui/hooks"
import {PhoneScreenHeader, useIsPhone} from "@agenta/ui/phone"
import {cn} from "@agenta/ui/styles"
import {restartSystemBack, useSystemBack} from "@agenta/ui/view-stack"
import {useAtom, useAtomValue, useStore, type ExtractAtomValue} from "jotai"
import dynamic from "next/dynamic"
import {useRouter} from "next/router"

import type {BuilderSubject} from "../builder/pageContext"
import {ChatLoading} from "../chat/states/ChatStates"
import {ConfigPaneLoading} from "../chat/states/ConfigPaneLoading"
import {useDriveUrlSync} from "../chat/useDriveUrlSync"

import {AgentPanelContext, type AgentPanelApi} from "./agentPanelContext"
import {AgentPanelFrame} from "./AgentPanelFrame"
import {
    agentPanelStateAtomFamily,
    nextPanelContent,
    PANEL_MIN,
    panelStateKey,
    PHONE_BELOW,
    type PanelContent,
} from "./agentPanelState"
import {useConfirmLeave} from "./LeaveGuardProvider"
import {usePanelSize} from "./usePanelSize"

// Each content loads on first use, so the session page does not carry it.
const ConfigurationContent = dynamic(
    () => import("./ConfigurationContent").then((m) => m.ConfigurationContent),
    {ssr: false, loading: ConfigPaneLoading},
)
const BuilderPanel = dynamic(() => import("../builder/BuilderPanel").then((m) => m.BuilderPanel), {
    ssr: false,
    loading: ChatLoading,
})

/** How long the pane takes to slide out: the theme's duration-base. */
const PANEL_EXIT_MS = 200

/** The session column a pushed panel leaves at least (the header's name, session and icons). */
const SESSION_COLUMN_MIN = 480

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

export const AgentLayoutBody = ({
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
    const tPhone = useT(agentLayoutPhoneCatalog, agentLayoutHeaderCatalog)
    const confirmLeave = useConfirmLeave()
    const user = useAtomValue(userAtom)
    const panelKey = panelStateKey(user?.id ?? "anonymous", projectId)
    const [state, setState] = useAtom(agentPanelStateAtomFamily(panelKey))
    const phone = !useMediaQuery(`(min-width: ${PHONE_BELOW}px)`)
    // Files, Configuration and Builder share this one width, drag and full page.
    const {pushWidth, mode, width, resize, full, setFull} = usePanelSize({
        phone,
        storedWidth: state.width,
        storeWidth: (next) => setState({width: next}),
    })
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
        const onPhone = !window.matchMedia(`(min-width: ${PHONE_BELOW}px)`).matches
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

    // The panel takes the focus when it opens, so Escape reaches it.
    const panelRef = useRef<HTMLDivElement>(null)
    // A view that opened with the panel keeps the focus it took.
    const focusPanel = useCallback(() => {
        const panel = panelRef.current
        if (panel && !panel.contains(document.activeElement)) panel.focus({preventScroll: true})
    }, [])
    // A resize that lays the panel over the conversation hands the panel the focus it would strand.
    const conversationRef = useRef<HTMLDivElement>(null)
    const conversationInert = mode === "overlay" && content !== null
    useLayoutEffect(() => {
        if (!conversationInert) return
        if (conversationRef.current?.contains(document.activeElement)) focusPanel()
    }, [conversationInert, focusPanel])
    // What opened the panel from inside the conversation, such as a file card.
    const openerRef = useRef<HTMLElement | null>(null)
    const panelOpen = content !== null
    useLayoutEffect(() => {
        if (!panelOpen) return
        const focused = document.activeElement
        openerRef.current =
            focused instanceof HTMLElement && conversationRef.current?.contains(focused)
                ? focused
                : null
        // On a phone the panel covers the conversation, so the focus goes with it.
        if (phone && openerRef.current) requestAnimationFrame(focusPanel)
    }, [panelOpen, phone, focusPanel])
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
        const was = content
        setContent(null)
        // Escape or Close at the root: focus goes back to the file card or header icon that opened it.
        // After the commit: on a phone the header is inert until the panel closes.
        if (was)
            requestAnimationFrame(() => {
                const opener = openerRef.current?.isConnected ? openerRef.current : null
                // A phone's header has one menu for every panel.
                const back =
                    opener ??
                    document.getElementById(`agent-panel-icon-${was}`) ??
                    document.getElementById("agent-panel-more")
                back?.focus({preventScroll: true})
            })
        return true
    }, [confirmLeave, content, setContent])

    // On a phone the open panel covers the session: the browser back closes it, as its back arrow
    // does. useIsPhone, not `phone`: it stays false while hydrating, so a desktop never pushes.
    useSystemBack(useIsPhone() && content ? 1 : 0, "panel", close)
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

    // "Create with AI" fills the composer. On a phone the panel covers it, so hand the screen back.
    const prefillRequest = useAtomValue(composerPrefillRequestAtom)
    const lastPrefill = useRef(prefillRequest)
    useEffect(() => {
        if (prefillRequest === lastPrefill.current) return
        lastPrefill.current = prefillRequest
        if (prefillRequest && phone && content) void close()
    }, [prefillRequest, phone, content, close])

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
            full,
            setFull,
            phone,
            available,
        }),
        [content, toggle, close, state.configTab, setState, full, setFull, phone, available],
    )
    const closeBuilder = useCallback(() => void close(), [close])
    const toggleFull = useCallback(() => setFull((was) => !was), [setFull])

    // Contents stay mounted after first use (hidden), so a swap keeps their state and an upload
    // in Files is never aborted.
    const [mounted, setMounted] = useState<Set<PanelContent>>(new Set())
    useEffect(() => {
        if (content && !mounted.has(content)) setMounted(new Set(mounted).add(content))
    }, [content, mounted])

    // The last content stays drawn while the pane slides out, so it leaves with its content. Set
    // during render: an effect would leave one frame with no pane, and the close would jump.
    const [leaving, setLeaving] = useState<PanelContent | null>(null)
    const [prevContent, setPrevContent] = useState(content)
    if (content !== prevContent) {
        setPrevContent(content)
        const reduced =
            typeof window !== "undefined" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches
        setLeaving(content === null && !reduced ? prevContent : null)
    }
    useEffect(() => {
        if (!leaving) return undefined
        const timer = window.setTimeout(() => setLeaving(null), PANEL_EXIT_MS)
        return () => window.clearTimeout(timer)
    }, [leaving])
    const shown = content ?? leaving

    const isFiles = shown === "files"

    const panelBody = (
        <>
            {mounted.has("files") || isFiles ? (
                <div className={isFiles ? "ag-view-enter flex h-full min-h-0 flex-col" : "hidden"}>
                    {/* On a phone Files covers the session: the phone header returns to it. */}
                    {phone ? (
                        <PhoneScreenHeader
                            title={tPhone("agentLayout.header.files")}
                            backTitle={tPhone("agentLayout.phone.session")}
                            onBack={() => void close()}
                        />
                    ) : null}
                    <div className="min-h-0 flex-1">
                        <DriveLinkContext.Provider value={driveLink.links}>
                            <SessionFilesPane
                                scope={filesScope}
                                sessionId={sessionId}
                                onSelectionChange={driveLink.onSelectionChange}
                                // An X like the other pane contents on desktop; the phone
                                // header's back on a phone.
                                closeControl={phone ? "none" : "panel"}
                                // Expand fills the page, as Configuration and Builder do.
                                expanded={!phone && full}
                                // On a phone the panel already covers the page.
                                onToggleExpand={phone ? undefined : toggleFull}
                                readOnly={phone}
                                touch={phone}
                            />
                        </DriveLinkContext.Provider>
                    </div>
                </div>
            ) : null}
            {canConfigure && (mounted.has("configuration") || content === "configuration") ? (
                <div
                    className={
                        shown === "configuration" ? "ag-view-enter h-full min-h-0" : "hidden"
                    }
                >
                    <ConfigurationContent
                        key={agentId}
                        agentId={agentId!}
                        revisionId={revisionId!}
                        sessionId={sessionId}
                        filesScope={filesScope}
                        workspaceId={workspaceId}
                        projectId={projectId}
                    />
                </div>
            ) : null}
            {available.builder && (mounted.has("builder") || content === "builder") ? (
                <div className={shown === "builder" ? "ag-view-enter h-full min-h-0" : "hidden"}>
                    {/* No page session id goes into the builder: it runs its own chat. */}
                    <BuilderPanel
                        subject={builderSubject}
                        workspaceId={workspaceId}
                        projectId={projectId}
                        onClose={closeBuilder}
                        // The session header's Builder icon closes it, as Files and Configuration.
                        showClose={false}
                        phone={api.phone}
                        expand={api.phone ? undefined : {full, onToggle: toggleFull}}
                    />
                </div>
            ) : null}
        </>
    )

    // One tree at every width, so neither a resize nor a mode change remounts the conversation.
    const open = content !== null

    return (
        <AgentPanelContext.Provider value={api}>
            {/* The panel runs full height beside the session header (the header ends at the
                panel edge). Clipped, not scrollable: a row wider than a phone (a long header) must
                never let the browser scroll the layout sideways, which shifts a full screen panel
                off its left edge when focus moves into it. */}
            <div className="relative flex h-full min-h-0 overflow-x-clip">
                <div
                    className="ag-canvas flex h-full min-h-0 min-w-0 flex-1 flex-col"
                    // A pushed panel stops short of this column (a wide panel at 1100 px), so the
                    // session header keeps the agent name, the session and its icons. Never more
                    // than the room the panel's own minimum leaves, so nothing is clipped.
                    style={
                        mode === "push" && open
                            ? {
                                  minWidth: `min(${SESSION_COLUMN_MIN}px, calc(100% - ${PANEL_MIN}px))`,
                              }
                            : undefined
                    }
                    inert={mode === "full" && open}
                >
                    {header}
                    <div
                        className={cn(
                            "flex min-h-0 min-w-0 flex-1 flex-col",
                            mode === "full" && open && "hidden",
                        )}
                        ref={conversationRef}
                        // Under an overlay panel the conversation takes no focus or typing; the header stays live.
                        inert={conversationInert}
                    >
                        {conversation}
                    </div>
                </div>
                <AgentPanelFrame
                    open={open}
                    present={shown !== null}
                    mode={mode}
                    width={width}
                    resize={resize}
                    // Under 1100 px the panel lies over the conversation, below the session
                    // header: the header icons that swap the panel stay in reach.
                    overlayTop={pushWidth ? undefined : "top-12"}
                    panelRef={panelRef}
                    onClose={() => void close()}
                >
                    {panelBody}
                </AgentPanelFrame>
            </div>
        </AgentPanelContext.Provider>
    )
}
