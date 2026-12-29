import type {ReactNode} from "react"

/**
 * The kinds of dock, in the order the stack shows them (Spec, Behavior · Order): approvals of this
 * chat, approvals of the sessions it started, secrets, questions, connections. The queued messages
 * come last: they wait for the requests.
 */
export const DOCK_ORDER = [
    "approval",
    "session-approval",
    "secret",
    "question",
    "connection",
    "queue",
] as const

export type DockKind = (typeof DOCK_ORDER)[number]

/** One waiting request, as the host hands it to the stack. */
export interface DockEntry {
    /** Stable for the request's whole life (a tool call id, a session id). */
    key: string
    kind: DockKind
    /** What its edge shows when it rises: the same name and mark as the dock's own header. */
    name: string
    mark: ReactNode
    /** The waiting status, on the edge and in the region's label ("Needs approval"). */
    status: string
    /** The ids of the requests it asks for now. After an answer, new ones open the dock again. */
    asks?: readonly string[]
    /** The dock itself: a renderer that draws a `DockShell`. */
    render: () => ReactNode
}

/**
 * Whether the viewer can answer a dock. The host words the read-only line from the session's
 * sharing (owner left, no owner, private agent, viewer); while access loads the buttons are off.
 */
export type DockAccess =
    | {kind: "can-answer"}
    | {kind: "checking"}
    | {kind: "unknown"; retry: () => void}
    | {kind: "read-only"; line: string}
