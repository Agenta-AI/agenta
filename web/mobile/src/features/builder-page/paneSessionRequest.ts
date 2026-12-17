import type {SessionStream} from "@agenta/entities/session"

/** A request to show a session of an agent in the pane's Sessions tab. */
export interface PaneSessionRequest {
    agentId: string
    session: SessionStream
    /** The pane follows the builder by `followAction`; otherwise the person asked, and it shows. */
    follow: boolean
}
