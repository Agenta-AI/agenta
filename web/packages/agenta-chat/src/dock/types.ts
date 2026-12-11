import type {ReactNode} from "react"

/**
 * The kinds of dock, in the order the stack shows them (Spec, Behavior · Order): approvals of this
 * chat, approvals of the sessions it started, secrets, questions, connections.
 */
export const DOCK_ORDER = ["approval", "session-approval", "secret", "question", "connection"] as const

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
    /** The dock itself: a renderer that draws a `DockShell`. */
    render: () => ReactNode
}
