import {useMemo, useRef} from "react"

import {isInteractionEndedOutput} from "@agenta/shared/clientTools"
import type {UIMessage} from "ai"

import {countUserMessages} from "../assets/pendingSendEchoes"
import type {ClientToolMeta} from "../skin"

const NONE: ClientToolMeta[] = []

/** How the transcript says a request ended: with an answer, without one, or null while it waits. */
export const requestEnd = (
    messages: readonly UIMessage[],
    toolCallId: string,
): "answered" | "ended" | null => {
    for (const message of messages) {
        for (const raw of message.parts) {
            const part = raw as {toolCallId?: string; state?: string; output?: unknown}
            if (part.toolCallId !== toolCallId || !part.state?.startsWith("output-")) continue
            return part.state === "output-available" && !isInteractionEndedOutput(part.output)
                ? "answered"
                : "ended"
        }
    }
    return null
}

const hasInput = ({state, input}: ClientToolMeta): boolean =>
    state === "input-available" &&
    (typeof input !== "object" || input === null || Object.keys(input).length > 0)

/**
 * The requests that wait on the user. A shown request stays until the transcript says that it
 * ended: the live and the saved copy of a turn swap in steps, so it can be missing for a moment.
 * It also leaves when a rewind removed its turn, or when a newer turn has a reply.
 */
export const useHeldRequests = (
    messages: UIMessage[],
    enabled: boolean,
    found: ClientToolMeta[],
): ClientToolMeta[] => {
    const held = useRef<{calls: ClientToolMeta[]; users: number}>({calls: NONE, users: 0})
    return useMemo(() => {
        if (!enabled) {
            held.current = {calls: NONE, users: 0}
            return NONE
        }
        const users = countUserMessages(messages)
        const replaced =
            users < held.current.users ||
            (users > held.current.users && messages[messages.length - 1]?.role === "assistant")
        const byId = new Map(found.map((meta) => [meta.toolCallId, meta]))
        const kept = held.current.calls.flatMap((meta) => {
            const now = byId.get(meta.toolCallId)
            if (now && hasInput(now)) return [now]
            const gone = !now && (replaced || requestEnd(messages, meta.toolCallId) !== null)
            return gone ? [] : [meta]
        })
        const ids = new Set(kept.map((meta) => meta.toolCallId))
        const calls = [...kept, ...found.filter((meta) => !ids.has(meta.toolCallId))]
        held.current = {
            calls,
            users: found.length > 0 || calls.length === 0 ? users : held.current.users,
        }
        return calls
    }, [messages, enabled, found])
}
