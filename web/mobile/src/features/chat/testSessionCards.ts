import {createContext, useContext} from "react"

import type {BuilderTestSession} from "../builder-page/useBuilderTestSessions"

/**
 * The test session cards of a builder chat (design D8): the `start_session` calls matched to
 * their sessions, and what "View" does on this surface. Null outside a builder chat, where calls
 * and child updates render as before.
 */
export interface TestSessionCards {
    byCallId: ReadonlyMap<string, BuilderTestSession>
    /** Shows the session: the pane on the builder page, the session page in the Builder panel. */
    onView: (test: BuilderTestSession) => void
}

export const TestSessionCardsContext = createContext<TestSessionCards | null>(null)

export const useTestSessionCards = (): TestSessionCards | null =>
    useContext(TestSessionCardsContext)

/** Whether a session has a card in this chat, so its child update row renders nothing. */
export const hasTestSessionCard = (cards: TestSessionCards | null, sessionId: string): boolean => {
    if (!cards) return false
    for (const test of cards.byCallId.values())
        if (test.session.session_id === sessionId) return true
    return false
}
