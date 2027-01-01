import {clampPaneWidth, PANE_DEFAULT_WIDTH} from "@agenta/ui/pane"
import type {ViewRequest} from "@agenta/ui/view-stack"
import {atom} from "jotai"
import {atomFamily, atomWithStorage} from "jotai/utils"

export type PanelContent = "files" | "configuration" | "builder"
export type ConfigTab = "agent" | "automations" | "channels" | "access"

/** The Configuration tab a view belongs to: its path starts there, and Back shows it. */
export const viewTab = ({view}: ViewRequest): Extract<ConfigTab, "agent" | "automations"> =>
    view.tab === "automations" ? "automations" : "agent"

/** Stored per user and project. Open views and the full page are never stored. */
interface AgentPanelState {
    /** null = closed */
    content: PanelContent | null
    /** Width of the panel, the same for Files, Configuration and Builder. */
    width: number
    configTab: ConfigTab
    /** The contents that have a tab. The others are in "+" until the person opens them. */
    openTabs: PanelContent[]
}

export const DEFAULT_PANEL_STATE: AgentPanelState = {
    content: null,
    width: PANE_DEFAULT_WIDTH,
    configTab: "agent",
    openTabs: ["configuration"],
}

/** In the order of their tabs. */
export const PANEL_CONTENTS: readonly PanelContent[] = ["configuration", "files", "builder"]
const TABS: readonly ConfigTab[] = ["agent", "automations", "channels", "access"]

export const panelStateKey = (userId: string, projectId: string) =>
    `agenta:agent-panel:${userId}:${projectId}`

/** Reads a stored value; anything malformed falls back field by field. */
export const parsePanelState = (raw: string | null): AgentPanelState => {
    if (!raw) return DEFAULT_PANEL_STATE
    try {
        const value = JSON.parse(raw) as Partial<AgentPanelState>
        return {
            content: PANEL_CONTENTS.includes(value.content as PanelContent)
                ? (value.content as PanelContent)
                : null,
            width:
                typeof value.width === "number" && Number.isFinite(value.width)
                    ? clampPaneWidth(value.width)
                    : PANE_DEFAULT_WIDTH,
            configTab: TABS.includes(value.configTab as ConfigTab)
                ? (value.configTab as ConfigTab)
                : "agent",
            openTabs: Array.isArray(value.openTabs)
                ? PANEL_CONTENTS.filter((content) => value.openTabs?.includes(content))
                : DEFAULT_PANEL_STATE.openTabs,
        }
    } catch {
        return DEFAULT_PANEL_STATE
    }
}

/**
 * Browser storage can be missing or refuse reads and writes (private mode, quota): the panel then
 * opens closed and still works. A stored value is validated field by field. Another browser tab's
 * choice is not followed live: it would swap or close this panel past the leave guard.
 */
const panelStorage = {
    getItem: (key: string): AgentPanelState => {
        try {
            return parsePanelState(window.localStorage.getItem(key))
        } catch {
            return DEFAULT_PANEL_STATE
        }
    },
    setItem: (key: string, value: AgentPanelState) => {
        try {
            window.localStorage.setItem(key, JSON.stringify(value))
        } catch {
            // Not stored; the state still holds for this page.
        }
    },
    removeItem: (key: string) => {
        try {
            window.localStorage.removeItem(key)
        } catch {
            // Nothing to remove.
        }
    },
}

/** The panel state of one user in one project. Keyed by the storage key, so users never share it. */
export const agentPanelStateAtomFamily = atomFamily((key: string) => {
    const stored = atomWithStorage<AgentPanelState>(key, DEFAULT_PANEL_STATE, panelStorage, {
        getOnInit: true,
    })
    return atom(
        (get) => get(stored),
        (get, set, update: Partial<AgentPanelState>) => {
            const next = {...get(stored), ...update}
            set(stored, {
                ...next,
                width: clampPaneWidth(next.width),
                // The content on screen always has its tab.
                openTabs: PANEL_CONTENTS.filter(
                    (content) => content === next.content || next.openTabs.includes(content),
                ),
            })
        },
    )
})

/**
 * The next content after a header icon click: the icon of the open content closes the panel,
 * another icon swaps the content and keeps the panel open.
 */
export const nextPanelContent = (
    open: PanelContent | null,
    clicked: PanelContent,
): PanelContent | null => (open === clicked ? null : clicked)

/** The tab that shows once `closed` leaves the strip: the next one, else the one before. */
export const nextPanelTab = (
    tabs: readonly PanelContent[],
    closed: PanelContent,
): PanelContent | null => {
    const index = tabs.indexOf(closed)
    return tabs[index + 1] ?? tabs[index - 1] ?? null
}
