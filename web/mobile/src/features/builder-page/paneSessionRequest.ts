import type {SessionStream} from "@agenta/entities/session"

/**
 * A request to show a session of an agent in the pane's Sessions tab: "View" on a test session
 * card, the pane following a new test session, and "Test it". The page passes it to the agent's
 * pane like the Settings tab's section request.
 */
export interface PaneSessionRequest {
    agentId: string
    /** The session row to open; null opens a new session. */
    session: SessionStream | null
    /** Focus the composer once the session shows. */
    focus: boolean
    /**
     * The pane follows the builder: the rule of `followAction` decides between showing the
     * session and a dot on Sessions. Otherwise the person asked, and the session shows.
     */
    follow: boolean
}
