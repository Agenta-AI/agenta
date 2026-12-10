import {createContext, useContext} from "react"

import type {ChildSession, ChildSessionsLoadState} from "./useChildSessions"

/** A chat's session cards: its `start_session` calls matched to their sessions. Null: no cards. */
export interface ChildSessionCards {
    byCallId: ReadonlyMap<string, ChildSession>
    /** Before the first read the cards show a skeleton; after a failed one, a quiet row. */
    loadState: ChildSessionsLoadState
    /** Shows the session: the builder page's pane, else the session's own page. */
    onView: (child: ChildSession) => void
}

export const ChildSessionCardsContext = createContext<ChildSessionCards | null>(null)

export const useChildSessionCards = (): ChildSessionCards | null =>
    useContext(ChildSessionCardsContext)

/** Whether a session has a card in this chat, so its child update row renders nothing. */
export const hasChildSessionCard = (
    cards: ChildSessionCards | null,
    sessionId: string,
): boolean => {
    if (!cards) return false
    for (const child of cards.byCallId.values())
        if (child.session.session_id === sessionId) return true
    return false
}
