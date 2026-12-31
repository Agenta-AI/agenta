import {useRef, useState} from "react"

import {isClientToolPart} from "@agenta/chat/clientTools"
import {
    buildTurnViewModels,
    createExecutedToolIdentityCache,
    IDLE_RUN,
    mergeAssistantRuns,
    type ConversationRun,
} from "@agenta/chat/model"
import {
    ChildSessionsContext,
    Transcript,
    TranscriptFeaturesProvider,
    type TranscriptFeatures,
    type TranscriptHost,
} from "@agenta/chat/transcript"
import {atom} from "jotai"

import {TRANSCRIPT_PARTS} from "../../../mobile/src/features/chat/transcriptParts"

import {STATES, type TranscriptState} from "./transcriptStates"

const noop = () => undefined
const READ_TRACE = atom({isPending: false})
const HOST: TranscriptHost = {
    sessionId: "story",
    readsTurns: false,
    parts: TRANSCRIPT_PARTS,
    onClientToolOutput: noop,
    onRewind: noop,
    traces: {open: noop, read: () => READ_TRACE},
    fixesMcpServers: true,
    onReload: noop,
    onReply: noop,
}

const NO_SWITCHES: Partial<TranscriptFeatures> = {}

const runOf = (state: TranscriptState): ConversationRun => {
    if (state.run) return state.run
    if (state.waiting) return {kind: "waiting"}
    if (state.busy || state.remote || state.pending)
        return {kind: "running", elsewhere: Boolean(state.remote)}
    return IDLE_RUN
}

export type StateId = keyof typeof STATES

/** One transcript state, as a conversation draws it. */
export const TranscriptStateView = ({
    id,
    features = NO_SWITCHES,
}: {
    id: StateId
    features?: Partial<TranscriptFeatures>
}) => {
    const scrollerRef = useRef<HTMLDivElement>(null)
    const [state] = useState<TranscriptState>(STATES[id])
    const [turns] = useState(() =>
        mergeAssistantRuns(
            buildTurnViewModels(state.messages, {
                busy: Boolean(state.busy) && !state.pending,
                executedFor: createExecutedToolIdentityCache(),
                isClientToolPart,
            }).filter((turn) => !turn.hidden),
        ),
    )
    const transcript = (
        <ChildSessionsContext.Provider value={state.children ?? null}>
            <div ref={scrollerRef} className="flex flex-col">
                <Transcript
                    turns={turns}
                    run={runOf(state)}
                    host={HOST}
                    outgoing={state.outgoing}
                    scrollerRef={scrollerRef}
                />
            </div>
        </ChildSessionsContext.Provider>
    )
    return (
        <section aria-label={id} className="flex min-w-0 flex-col gap-2">
            <h3 className="m-0 font-mono text-meta text-muted-foreground">{id}</h3>
            <TranscriptFeaturesProvider features={features}>
                {transcript}
            </TranscriptFeaturesProvider>
        </section>
    )
}
