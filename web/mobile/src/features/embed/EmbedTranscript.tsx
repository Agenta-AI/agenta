import {useMemo, useState, type ReactNode} from "react"

import {
    buildTurnViewModels,
    createExecutedToolIdentityCache,
    createTurnViewModelCache,
    IDLE_RUN,
    isRunOpen,
    mergeAssistantRuns,
    type ConversationRun,
} from "@agenta/chat/model"
import {
    FloatingRunBar,
    Transcript,
    TranscriptFeaturesProvider,
    useTranscriptAutoScroll,
    type TranscriptHost,
} from "@agenta/chat/transcript"
import type {UIMessage} from "ai"

import {FileBlobContext} from "./EmbedFileList"
import {EMBED_FEATURES, EMBED_PARTS} from "./embedTranscriptParts"
import {visitorTurn} from "./visitorTurn"

/** The open conversation's turns, and the greeting while it is empty. */
export const EmbedTranscript = ({
    messages,
    sessionId,
    running,
    waitingOnUser,
    resuming,
    fileBlob,
    greeting,
}: {
    messages: UIMessage[]
    sessionId: string
    /** A run works on the visitor's message, or is about to. */
    running: boolean
    waitingOnUser: boolean
    /** An answered approval whose run has not started again yet. */
    resuming: boolean
    fileBlob: (fileId: string) => Promise<Blob>
    greeting: ReactNode
}) => {
    // Mounted per conversation (keyed by session), so these caches never span two.
    const [executedFor] = useState(createExecutedToolIdentityCache)
    const [turnCache] = useState(createTurnViewModelCache)
    const turns = useMemo(
        () =>
            mergeAssistantRuns(
                buildTurnViewModels(messages, {
                    busy: running,
                    executedFor,
                    cache: turnCache,
                }).filter((turn) => !turn.hidden),
            ).map(visitorTurn),
        [messages, running, executedFor, turnCache],
    )
    const run = useMemo<ConversationRun>(
        () =>
            waitingOnUser && !resuming
                ? {kind: "waiting"}
                : running || resuming
                  ? {kind: "running", elsewhere: false}
                  : IDLE_RUN,
        [running, waitingOnUser, resuming],
    )
    const host = useMemo<TranscriptHost>(
        () => ({sessionId, readsTurns: false, parts: EMBED_PARTS}),
        [sessionId],
    )
    const autoScroll = useTranscriptAutoScroll({
        content: turns,
        sessionId,
        live: isRunOpen(run),
    })

    return (
        <TranscriptFeaturesProvider features={EMBED_FEATURES}>
            <FileBlobContext.Provider value={fileBlob}>
                <div
                    ref={autoScroll.ref}
                    onScroll={autoScroll.onScroll}
                    className="flex min-h-0 grow flex-col overflow-y-auto"
                >
                    <div className="flex grow flex-col p-3">
                        {greeting}
                        <Transcript
                            turns={turns}
                            run={run}
                            host={host}
                            scrollerRef={autoScroll.ref}
                        />
                    </div>
                </div>
                <div className="relative shrink-0">
                    <FloatingRunBar
                        turns={turns}
                        run={run}
                        sessionId={sessionId}
                        show={autoScroll.showJump}
                        onJump={autoScroll.jumpToLatest}
                    />
                </div>
            </FileBlobContext.Provider>
        </TranscriptFeaturesProvider>
    )
}
