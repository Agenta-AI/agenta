import {useCallback, useEffect, useMemo, useRef, useState} from "react"

import {livenessRefetchInterval, querySessionsFlatPage} from "@agenta/entities/session"
import {
    agentWorkflowsListQueryStateAtom,
    invalidateWorkflowsListCache,
} from "@agenta/entities/workflow"
import {keepPreviousData, useQuery} from "@tanstack/react-query"
import type {UIMessage} from "ai"
import {atom, useAtomValue, type ExtractAtomValue} from "jotai"

import {
    matchChildSessions,
    sameChildSessionFacts,
    childSessionFacts,
    type MatchedChildSession,
    type ChildSessionFacts,
} from "./childSessions"

/** A chat starts few sessions; this is far more than one chat holds. */
const CHILD_SESSIONS_LIMIT = 50

/** The read cadence while a child runs or a start call waits on it, so the card turns soon after it stops. */
export const CHILD_SESSION_POLL_MS = 2_000

type AgentList = Pick<
    ExtractAtomValue<typeof agentWorkflowsListQueryStateAtom>,
    "data" | "isPending" | "isFetching"
>
const agentsAtom = atom<AgentList>((get) => get(agentWorkflowsListQueryStateAtom))
const NO_AGENTS: AgentList = {data: [], isPending: false, isFetching: false}
const noAgentsAtom = atom<AgentList>(NO_AGENTS)

export type ChildSessionsLoadState = "loading" | "error" | "ready"

/** A matched child session with its agent, as the agent list names it. */
export interface StartedSession extends MatchedChildSession {
    /** Null when the agent list does not hold the agent the call names. */
    agent: {id: string; name: string} | null
    /** The loaded agent list does not hold its agent: the reader may not open it. */
    hidden: boolean
}

/** A chat's started sessions, matched to their calls; `claimNew` is true once per new call. */
export const useChildSessions = ({projectId, chatId}: {projectId: string; chatId: string}) => {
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
            if (!page) throw new Error("The child sessions did not load")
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

    // Only a chat that started a session reads the agent list.
    const agents = useAtomValue(callCount ? agentsAtom : noAgentsAtom)
    const sessions = query.data
    // Agents the list still does not hold after it was read again for them.
    const [lookedUp, setLookedUp] = useState<ReadonlySet<string>>(new Set())
    const byCallId = useMemo(() => {
        const matched = new Map<string, StartedSession>()
        // Without the agents a row has no name and cannot say who may open it: it stays a skeleton.
        if (!current || !sessions || agents.isPending) return matched
        for (const [callId, child] of matchChildSessions(current.facts, sessions)) {
            // The session's own agent once it ran a turn, else the agent the call names.
            const ran = child.session.references?.find((ref) => ref.key === "workflow")?.id
            const ref = ran ?? child.agentRef
            const row = ref
                ? agents.data.find((agent) => agent.id === ref || agent.slug === ref)
                : undefined
            const id = row?.id ?? ran
            const hidden = Boolean(ref && !row && !agents.isFetching && lookedUp.has(ref))
            matched.set(callId, {
                ...child,
                agent: id && !hidden ? {id, name: row?.name || row?.slug || ""} : null,
                hidden,
            })
        }
        return matched
    }, [agents, current, sessions, lookedUp])

    // A new agent is not in the agent list until it loads again: load it once
    // per agent it does not name, so the card shows the agent's name and can open it.
    const reloadedFor = useRef(new Set<string>())
    useEffect(() => {
        // A list on its way says nothing about who is missing.
        if (agents.isPending || agents.isFetching) return
        for (const child of byCallId.values()) {
            const ref = child.agent?.id ?? child.agentRef
            if (!ref || child.hidden || child.agent?.name || reloadedFor.current.has(ref)) continue
            reloadedFor.current.add(ref)
            void Promise.resolve(invalidateWorkflowsListCache()).then(() =>
                setLookedUp((seen) => new Set(seen).add(ref)),
            )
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
    const loadState: ChildSessionsLoadState =
        !callCount || (query.data && !agents.isPending)
            ? "ready"
            : query.isError
              ? "error"
              : "loading"
    // To the minute: the rows tell minutes, and a read every two seconds must not redraw them.
    const readAt = Math.floor(query.dataUpdatedAt / 60_000) * 60_000
    return {onMessagesChanged, byCallId, claimNew, loadState, readAt}
}
