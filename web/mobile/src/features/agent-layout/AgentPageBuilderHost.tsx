import {createContext, useCallback, useContext, useMemo, useState, type ReactNode} from "react"

import {userAtom} from "@agenta/shared/state"
import {COMPACT_WINDOW_QUERY, useWindowMatch} from "@agenta/ui/hooks"
import {useSystemBack} from "@agenta/ui/view-stack"
import {useAtom, useAtomValue} from "jotai"

import {PageAskContext} from "../builder/pageAsk"

import {AgentPanelContext, type AgentPanelApi} from "./agentPanelContext"
import {agentPanelStateAtomFamily, panelStateKey, type PanelContent} from "./agentPanelState"

/** Builder only: an agent page has no Files and no Configuration panel. */
const AVAILABLE: Record<PanelContent, boolean> = {
    files: false,
    configuration: false,
    builder: true,
}

export interface AgentPageBuilder {
    agentId: string
    workspaceId: string
    projectId: string
    open: boolean
    setOpen: (open: boolean) => void
    /** The press of an Ask button. */
    toggle: () => void
    /** A press opened it: the composer takes the focus. A stored open pane leaves it (FORM-03). */
    pressed: boolean
}

/** The Builder of the agent page around it; null outside one. */
const AgentPageBuilderContext = createContext<AgentPageBuilder | null>(null)

/** The agent page's Builder state, for its Ask Builder button and pane. Null outside the host. */
export const useAgentPageBuilder = () => useContext(AgentPageBuilderContext)

/**
 * The Builder state of the agent pages (Configuration, Sessions, Channels, Analytics). The Builder
 * itself shows in the layout's right pane (`AgentBuilderButton`). It reads and writes the same
 * stored panel state as the session screen, so a builder opened in a session is open here, and
 * the other way round.
 */
export const AgentPageBuilderHost = ({
    agentId,
    workspaceId,
    projectId,
    children,
}: {
    agentId: string
    workspaceId: string
    projectId: string
    /** The page, with its own `AppShell`. */
    children: ReactNode
}) => {
    const user = useAtomValue(userAtom)
    const [state, setState] = useAtom(
        agentPanelStateAtomFamily(panelStateKey(user?.id ?? "anonymous", projectId)),
    )
    const phone = useWindowMatch(COMPACT_WINDOW_QUERY)
    // On a phone the pane covers the page: only a Builder opened here shows, not the stored one.
    const [openedHere, setOpenedHere] = useState(false)
    const open = state.content === "builder" && (!phone || openedHere)

    const setOpen = useCallback(
        (next: boolean) => {
            setOpenedHere(next)
            setState({content: next ? "builder" : null})
        },
        [setState],
    )
    const [pressed, setPressed] = useState(false)
    const toggle = useCallback(() => {
        setPressed(true)
        setOpen(!open)
    }, [open, setOpen])
    const close = useCallback(async () => {
        setOpen(false)
        return true
    }, [setOpen])
    // On a phone the pane covers the page: the browser back closes it, as its back arrow does.
    useSystemBack(phone && open ? 1 : 0, "panel", close)

    const api = useMemo<AgentPanelApi>(
        () => ({
            content: open ? "builder" : null,
            toggle: async (content) => {
                if (content !== "builder") return false
                setOpen(!open)
                return true
            },
            close,
            configTab: state.configTab,
            setConfigTab: (configTab) => setState({configTab}),
            phone,
            available: AVAILABLE,
        }),
        [open, setOpen, close, state.configTab, setState, phone],
    )
    const builder = useMemo<AgentPageBuilder>(
        () => ({agentId, workspaceId, projectId, open, setOpen, toggle, pressed}),
        [agentId, workspaceId, projectId, open, setOpen, toggle, pressed],
    )

    return (
        <AgentPageBuilderContext.Provider value={builder}>
            <PageAskContext.Provider value={builder}>
                <AgentPanelContext.Provider value={api}>{children}</AgentPanelContext.Provider>
            </PageAskContext.Provider>
        </AgentPageBuilderContext.Provider>
    )
}
