import {memo, useEffect, useMemo, useRef, type RefObject} from "react"

import {ChatFileCardsContext} from "@agenta/entity-ui/drive"

import {
    IDLE_RUN,
    isRunOpen,
    runIdFor,
    runStartedAtFor,
    type ConversationRun,
    type TurnViewModel,
} from "../model"

import {AgentTurn} from "./AgentTurn"
import {useTranscriptFeatures} from "./features"
import {TranscriptHostContext, type TranscriptHost} from "./host"
import {useTranscriptWindow} from "./scroll/useTranscriptWindow"
import {OutgoingTurn, UserTurn, type OutgoingMessage} from "./UserTurn"

// A new token makes a new last turn only: every finished turn keeps its props, so it stays still.
const MemoAgentTurn = memo(AgentTurn)
const MemoUserTurn = memo(UserTurn)

export interface TranscriptProps {
    turns: readonly TurnViewModel[]
    /** What the conversation's last run does. */
    run: ConversationRun
    host: TranscriptHost
    /** A message that is not in the turns yet. */
    outgoing?: OutgoingMessage | null
    /** The element the turns scroll in; scrolling it up renders older turns. */
    scrollerRef: RefObject<HTMLDivElement | null>
}

/** The one transcript: every host draws its turns here. */
export const Transcript = ({turns, run, host, outgoing = null, scrollerRef}: TranscriptProps) => {
    const features = useTranscriptFeatures()
    const start = useTranscriptWindow(turns.length, scrollerRef, host.sessionId)
    // Opening a chat moves nothing: only a turn that joins one already on screen arrives.
    // Counted, because a saved turn may come back under a new id in the same place.
    const seen = useRef<number | null>(null)
    const count = turns.length + (outgoing ? 1 : 0)
    const arrives = (at: number) => seen.current !== null && at >= seen.current
    useEffect(() => {
        seen.current = count
    }, [count])
    const cards = useMemo(
        () => ({hover: features.fileHoverCard, image: features.imageCards}),
        [features.fileHoverCard, features.imageCards],
    )

    const lastTurn = turns.at(-1)
    // The run has no part yet: its turn is drawn empty and fills in under the same key.
    const unborn = isRunOpen(run) && (!lastTurn || lastTurn.isUser || Boolean(outgoing))
    const nextRunId = runIdFor(turns, turns.length)
    // One list: React keeps a run's turn only while it stays in the same one.
    const rows = turns.slice(start).map((turn, offset) => {
        const at = start + offset
        const last = at === turns.length - 1 && !unborn && !outgoing
        const runId = runIdFor(turns, turn.isUser ? at + 1 : at) ?? turn.message.id
        return turn.isUser ? (
            <MemoUserTurn key={`user:${runId}`} turn={turn} last={last} arrives={arrives(at)} />
        ) : (
            <MemoAgentTurn
                key={`agent:${runId}`}
                turn={turn}
                run={last ? run : IDLE_RUN}
                runId={runId}
                runStartedAt={runStartedAtFor(turns, at)}
                last={last}
                arrives={arrives(at)}
            />
        )
    })
    if (outgoing)
        rows.push(
            <OutgoingTurn key="outgoing" message={outgoing} arrives={arrives(turns.length)} />,
        )
    if (unborn)
        rows.push(
            <MemoAgentTurn
                key={`agent:${nextRunId ?? "first"}`}
                turn={null}
                run={run}
                runId={nextRunId ?? `pending:${host.sessionId}`}
                runStartedAt={runStartedAtFor(turns, turns.length)}
                last
                arrives={arrives(turns.length)}
            />,
        )
    return (
        <TranscriptHostContext.Provider value={host}>
            <ChatFileCardsContext.Provider value={cards}>
                <div className="@container flex min-w-0 flex-col">{rows}</div>
            </ChatFileCardsContext.Provider>
        </TranscriptHostContext.Provider>
    )
}
