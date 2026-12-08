import {createContext, useContext} from "react"

import type {ChildSession, ChildSessionsLoadState} from "./useChildSessions"

/**
 * The test session cards of a builder chat (design D8): the `start_session` calls matched to
 * their sessions, and what "View" does on this surface. Null outside a builder chat, where calls
 * and child updates render as before.
 */
export interface ChildSessionCards {
    byCallId: ReadonlyMap<string, ChildSession>
    /** Whether the sessions have been read: the cards show a skeleton, then a fallback on error. */
    loadState: ChildSessionsLoadState
    /** Shows the session: the pane on the builder page, the session page in the Builder panel. */
    onView: (test: ChildSession) => void
}

export const ChildSessionCardsContext = createContext<ChildSessionCards | null>(null)

export const useChildSessionCards = (): ChildSessionCards | null =>
    useContext(ChildSessionCardsContext)

/** Whether a session has a card in this chat, so its child update row renders nothing. */
export const hasChildSessionCard = (cards: ChildSessionCards | null, sessionId: string): boolean => {
    if (!cards) return false
    for (const test of cards.byCallId.values())
        if (test.session.session_id === sessionId) return true
    return false
}
