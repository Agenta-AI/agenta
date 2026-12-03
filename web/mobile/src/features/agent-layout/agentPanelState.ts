import {atom} from "jotai"
import {atomFamily, atomWithStorage} from "jotai/utils"

export type PanelContent = "files" | "configuration" | "builder"
export type ConfigTab = "agent" | "automations" | "channels" | "access"

/** Stored per user and project. Open views and the 760 px widen are never stored. */
interface AgentPanelState {
    /** null = closed */
    content: PanelContent | null
    /** Width of the panel, the same for Files, Configuration and Builder. */
    width: number
    configTab: ConfigTab
}

/** The right pane is the `panel-side` slot, 320 px; a drag may widen it. The real limit is the
 * room the page leaves (the session column keeps its minimum), so a large screen can use it. */
export const PANEL_MIN = 320
export const PANEL_MAX = 2400
const PANEL_DEFAULT = 320
export const PANEL_WIDE = 760
/** Below this window width the panel lies over the conversation instead of pushing it. */
export const OVERLAY_BELOW = 1100
/** Below this window width a panel content opens full screen (the phone path). */
export {PHONE_BELOW} from "@agenta/ui/phone"

export const DEFAULT_PANEL_STATE: AgentPanelState = {
    content: null,
    width: PANEL_DEFAULT,
    configTab: "agent",
}

const CONTENTS: readonly PanelContent[] = ["files", "configuration", "builder"]
const TABS: readonly ConfigTab[] = ["agent", "automations", "channels", "access"]

export const panelStateKey = (userId: string, projectId: string) =>
    `agenta:agent-panel:${userId}:${projectId}`

export const clampPanelWidth = (width: number) =>
    Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(width)))

/** Reads a stored value; anything malformed falls back field by field. */
export const parsePanelState = (raw: string | null): AgentPanelState => {
    if (!raw) return DEFAULT_PANEL_STATE
    try {
        const value = JSON.parse(raw) as Partial<AgentPanelState>
        return {
            content: CONTENTS.includes(value.content as PanelContent)
                ? (value.content as PanelContent)
                : null,
            width:
                typeof value.width === "number" && Number.isFinite(value.width)
                    ? clampPanelWidth(value.width)
                    : PANEL_DEFAULT,
            configTab: TABS.includes(value.configTab as ConfigTab)
                ? (value.configTab as ConfigTab)
                : "agent",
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
            set(stored, {...next, width: clampPanelWidth(next.width)})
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
