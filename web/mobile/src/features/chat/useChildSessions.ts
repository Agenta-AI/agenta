import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {livenessRefetchInterval, querySessionsFlatPage} from "@agenta/entities/session"
import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import {keepPreviousData, useQuery} from "@tanstack/react-query"
import type {UIMessage} from "ai"
import {useAtomValue} from "jotai"

import {
    matchChildSessions,
    sameChildSessionFacts,
    childSessionFacts,
    type MatchedChildSession,
    type ChildSessionFacts,
} from "./childSessions"

/** A chat starts few test sessions; this is far more than one chat holds. */
const CHILD_SESSIONS_LIMIT = 50

/**
 * The read cadence while a test session runs, or a `start_session` call waits for its result (up
 * to a minute): its session row exists from the start, so the card and the pane show it while
 * the builder waits, and the card turns to its end state soon after the session stops, also when
 * no chat event follows (a start that ended with the child still running).
 */
export const CHILD_SESSION_POLL_MS = 2_000

export type ChildSessionsLoadState = "loading" | "error" | "ready"

/** A matched test session with its agent, as the agent list names it. */
export interface ChildSession extends MatchedChildSession {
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
export const useChildSessions = ({
    projectId,
    chatId,
}: {
    projectId: string
    chatId: string
}) => {
    const [held, setHeld] = useState<{
        chatId: string
        facts: ChildSessionFacts
        history: Set<string>
    } | null>(null)
    const onMessagesChanged = useCallback(
        (messages: UIMessage[]) => {
            // No message yet (a new chat, or history still loading): nothing to read.
            if (!messages.length) return
            const facts = childSessionFacts(messages)
            setHeld((current) => {
                if (current?.chatId !== chatId)
                    return {
                        chatId,
                        facts,
                        history: new Set(facts.calls.map((call) => call.toolCallId)),
                    }
                return sameChildSessionFacts(current.facts, facts) ? current : {...current, facts}
            })
        },
        [chatId],
    )
    const current = held?.chatId === chatId ? held : null
    const callCount = current?.facts.calls.length ?? 0
    const updates = JSON.stringify(current?.facts.updates ?? {})
    const pendingCount = current?.facts.calls.filter((call) => call.pending).length ?? 0
    const waiting = pendingCount > 0

    const query = useQuery({
        // A new call or a new child update reads the list again at once, so the card never
        // shows an ended session as running from an older read.
        // A waiting call that settles reads the list again too: its session may have come
        // after the last read, and the poll stops once no call waits.
        queryKey: ["child-sessions", projectId, chatId, callCount, pendingCount, updates],
        queryFn: async ({signal}) => {
            const page = await querySessionsFlatPage({
                projectId,
                callingSessionIds: [chatId],
                limit: CHILD_SESSIONS_LIMIT,
                abortSignal: signal,
            })
            if (!page) throw new Error("The test sessions did not load")
            return page.sessions
        },
        enabled: callCount > 0,
        placeholderData: keepPreviousData,
        // A failed read keeps polling, so the cards come back when the server does.
        refetchInterval: (query) =>
            waiting || query.state.data?.some((session) => session.flags?.is_running)
                ? CHILD_SESSION_POLL_MS
                : livenessRefetchInterval(query),
    })

    const agents = useAtomValue(agentWorkflowsListQueryStateAtom).data
    const sessions = query.data
    const byCallId = useMemo(() => {
        const matched = new Map<string, ChildSession>()
        if (!current || !sessions) return matched
        for (const [callId, test] of matchChildSessions(current.facts, sessions)) {
            // The session's own agent once it ran a turn, else the agent the call names.
            const ran = test.session.references?.find((ref) => ref.key === "workflow")?.id
            const ref = ran ?? test.agentRef
            const row = ref
                ? agents?.find((agent) => agent.id === ref || agent.slug === ref)
                : undefined
            const id = row?.id ?? ran
            matched.set(callId, {
                ...test,
                agent: id ? {id, name: row?.name || row?.slug || ""} : null,
            })
        }
        return matched
    }, [agents, current, sessions])

    // The builder's new agent is not in the agent list until it loads again: load it once
    // per agent it does not name, so the card shows the agent's name and can open it.
    const reloadedFor = useRef(new Set<string>())
    useEffect(() => {
        if (!agents) return
        for (const test of byCallId.values()) {
            const ref = test.agent?.id ?? test.agentRef
            if (!ref || reloadedFor.current.has(ref) || test.agent?.name) continue
            reloadedFor.current.add(ref)
            void invalidateWorkflowsListCache()
            return
        }
    }, [agents, byCallId])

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
    // The first read is what the cards wait on; a later failed read keeps the last sessions.
    const loadState: ChildSessionsLoadState = !callCount
        ? "ready"
        : query.data
          ? "ready"
          : query.isError
            ? "error"
            : "loading"
    return {onMessagesChanged, byCallId, claimNew, loadState}
}
export type ChildSessionsState = ReturnType<typeof useChildSessions>
