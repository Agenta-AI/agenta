import {memo, useEffect, useMemo, useRef, type ReactNode, type RefObject} from "react"

import {ChatFileCardsContext} from "@agenta/entity-ui/drive"
import {useIsPhone} from "@agenta/ui/phone"
import {LiftSurface} from "@agenta/ui/ui"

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

const NONE: readonly OutgoingMessage[] = []

export interface TranscriptProps {
    turns: readonly TurnViewModel[]
    /** What the conversation's last run does. */
    run: ConversationRun
    host: TranscriptHost
    /** Stands above the conversation's first turn, once that turn is rendered. */
    opening?: ReactNode
    /** Messages that are not in the turns: held, on their way, or not sent. */
    outgoing?: readonly OutgoingMessage[]
    /** The element the turns scroll in; scrolling it up renders older turns. */
    scrollerRef: RefObject<HTMLDivElement | null>
}

/** The one transcript: every host draws its turns here. */
export const Transcript = ({
    turns,
    run,
    host,
    opening,
    outgoing = NONE,
    scrollerRef,
}: TranscriptProps) => {
    const features = useTranscriptFeatures()
    const phone = useIsPhone()
    const start = useTranscriptWindow(turns.length, scrollerRef, host.sessionId)
    // Opening a chat moves nothing: only a turn that joins one already on screen arrives.
    // Counted, because a saved turn may come back under a new id in the same place.
    const seen = useRef<number | null>(null)
    const count = turns.length + outgoing.length
    const arrives = (at: number) => seen.current !== null && at >= seen.current
    useEffect(() => {
        seen.current = count
    }, [count])
    const cards = useMemo(
        () => ({hover: features.fileHoverCard, image: features.imageCards}),
        [features.fileHoverCard, features.imageCards],
    )

    // A message on its way opens the run; one that was not sent stays under whatever ran.
    const leaving = outgoing.filter((message) => !message.failure)
    const unsent = outgoing.filter((message) => message.failure)
    const lastTurn = turns.at(-1)
    // The run has no part yet: its turn is drawn empty and fills in under the same key.
    const unborn = isRunOpen(run) && (!lastTurn || lastTurn.isUser || leaving.length > 0)
    // A message that still leaves has no run: the last turn's run is not its own.
    const nextRunId = leaving.length ? undefined : runIdFor(turns, turns.length)
    // One list: React keeps a run's turn only while it stays in the same one.
    const rows = turns.slice(start).map((turn, offset) => {
        const at = start + offset
        const last = at === turns.length - 1 && !unborn && leaving.length === 0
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
    const outgoingRow = (message: OutgoingMessage) => (
        <OutgoingTurn
            key={`outgoing:${message.id}`}
            message={message}
            arrives={arrives(turns.length)}
        />
    )
    rows.push(...leaving.map(outgoingRow))
    if (unborn)
        rows.push(
            <MemoAgentTurn
                key={`agent:${nextRunId ?? "first"}`}
                turn={null}
                run={run}
                runId={nextRunId ?? `pending:${host.sessionId}`}
                runStartedAt={nextRunId ? runStartedAtFor(turns, turns.length) : undefined}
                last
                arrives={arrives(turns.length)}
            />,
        )
    rows.push(...unsent.map(outgoingRow))
    return (
        <TranscriptHostContext.Provider value={host}>
            <ChatFileCardsContext.Provider value={cards}>
                {/* The turns take the small layout under 608px: a 640px window less its gutters. */}
                <LiftSurface phone={phone}>
                    <div className="@container flex min-w-0 flex-col">
                        {start === 0 && turns.length ? opening : null}
                        {rows}
                    </div>
                </LiftSurface>
            </ChatFileCardsContext.Provider>
        </TranscriptHostContext.Provider>
    )
}
