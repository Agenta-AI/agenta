import {useCallback, useMemo, useRef, useState} from "react"

import {livenessRefetchInterval, querySessionsFlatPage} from "@agenta/entities/session"
import {agentWorkflowsListQueryStateAtom} from "@agenta/entities/workflow"
import {keepPreviousData, useQuery} from "@tanstack/react-query"
import type {UIMessage} from "ai"
import {useAtomValue} from "jotai"

import {
    matchTestSessions,
    sameTestSessionFacts,
    testSessionFacts,
    type TestSession,
    type TestSessionFacts,
} from "./builderTestSessions"

/** A chat starts few test sessions; this is far more than one chat holds. */
const TEST_SESSIONS_LIMIT = 50

/** A matched test session with its agent, as the agent list names it. */
export interface BuilderTestSession extends TestSession {
    /** Null when the agent list does not hold the agent the call names. */
    agent: {id: string; name: string} | null
}

/**
 * The test sessions of one builder chat (design D8): the sessions the chat started, read with
 * `/sessions/query` and `calling_session.ids = [chatId]` and polled while one runs, each matched
 * to its `start_session` call by the call id. `onMessagesChanged` takes the chat's messages.
 * `claimNew` answers true once per call that was not in the chat's first messages (history, as
 * builder saves are), so the pane follows each new test session once.
 */
export const useBuilderTestSessions = ({
    projectId,
    chatId,
}: {
    projectId: string
    chatId: string
}) => {
    const [held, setHeld] = useState<{
        chatId: string
        facts: TestSessionFacts
        history: Set<string>
    } | null>(null)
    const onMessagesChanged = useCallback(
        (messages: UIMessage[]) => {
            // No message yet (a new chat, or history still loading): nothing to read.
            if (!messages.length) return
            const facts = testSessionFacts(messages)
            setHeld((current) => {
                if (current?.chatId !== chatId)
                    return {
                        chatId,
                        facts,
                        history: new Set(facts.calls.map((call) => call.toolCallId)),
                    }
                return sameTestSessionFacts(current.facts, facts) ? current : {...current, facts}
            })
        },
        [chatId],
    )
    const current = held?.chatId === chatId ? held : null
    const callCount = current?.facts.calls.length ?? 0
    const updates = JSON.stringify(current?.facts.updates ?? {})

    const query = useQuery({
        // A new call or a new child update reads the list again at once, so the card never
        // shows an ended session as running from an older read.
        queryKey: ["builder-test-sessions", projectId, chatId, callCount, updates],
        queryFn: async ({signal}) => {
            const page = await querySessionsFlatPage({
                projectId,
                callingSessionIds: [chatId],
                limit: TEST_SESSIONS_LIMIT,
                abortSignal: signal,
            })
            if (!page) throw new Error("The test sessions did not load")
            return page.sessions
        },
        enabled: callCount > 0,
        placeholderData: keepPreviousData,
        // A failed read keeps polling, so the cards come back when the server does.
        refetchInterval: livenessRefetchInterval,
    })

    const agents = useAtomValue(agentWorkflowsListQueryStateAtom).data
    const sessions = query.data
    const byCallId = useMemo(() => {
        const matched = new Map<string, BuilderTestSession>()
        if (!current || !sessions) return matched
        for (const [callId, test] of matchTestSessions(current.facts, sessions)) {
            const agent = test.agentRef
                ? agents?.find((row) => row.id === test.agentRef || row.slug === test.agentRef)
                : undefined
            matched.set(callId, {
                ...test,
                agent: agent ? {id: agent.id, name: agent.name || agent.slug || ""} : null,
            })
        }
        return matched
    }, [agents, current, sessions])

    // The calls already seen: the history, then each call `claimNew` answered.
    const seen = useRef<{history: Set<string>; claimed: Set<string>} | null>(null)
    const history = current?.history
    const claimNew = useCallback(
        (toolCallId: string) => {
            if (!history) return false
            if (seen.current?.history !== history) seen.current = {history, claimed: new Set()}
            const {claimed} = seen.current
            if (history.has(toolCallId) || claimed.has(toolCallId)) return false
            claimed.add(toolCallId)
            return true
        },
        [history],
    )
    return {onMessagesChanged, byCallId, claimNew}
}
export type BuilderTestSessions = ReturnType<typeof useBuilderTestSessions>
