import {createContext, useContext, useMemo, type ReactNode} from "react"

/**
 * The parts of the transcript a host can turn off. Every switch is on by default; a host sets only
 * what it wants off. Turning one off removes the feature, not just its control:
 *
 * - `timeline`: the steps under the run line (off: the run line is plain text and opens nothing).
 * - `thoughts`: the agent's thoughts, in the chat while it works and as steps in the timeline.
 * - `metaLine`: the time, the figures and the actions under a turn (off: the slot stays empty).
 * - `feedback`: the thumbs and their note.
 * - `quoteReply`: select a part of an answer to copy it or ask about it.
 * - `childSessions`: the rows of the sessions a reply started, and their update rows.
 * - `changeCards`: the files a run changed, their diffs and the saved agent changes.
 * - `imageCards`: a picture in an answer as a card (off: the picture alone).
 * - `fileHoverCard`: the preview that opens over a file name.
 * - `suggestions`: the suggested replies under the last answer.
 * - `floatingBar`: the live words and ↓ over the composer while the transcript is scrolled up.
 */
export interface TranscriptFeatures {
    timeline: boolean
    thoughts: boolean
    metaLine: boolean
    feedback: boolean
    quoteReply: boolean
    childSessions: boolean
    changeCards: boolean
    imageCards: boolean
    fileHoverCard: boolean
    suggestions: boolean
    floatingBar: boolean
}

export const DEFAULT_TRANSCRIPT_FEATURES: Readonly<TranscriptFeatures> = Object.freeze({
    timeline: true,
    thoughts: true,
    metaLine: true,
    feedback: true,
    quoteReply: true,
    childSessions: true,
    changeCards: true,
    imageCards: true,
    fileHoverCard: true,
    suggestions: true,
    floatingBar: true,
})

const TranscriptFeaturesContext = createContext<Readonly<TranscriptFeatures>>(
    DEFAULT_TRANSCRIPT_FEATURES,
)

/** Sets the transcript features for everything inside; unset switches keep the outer value. */
export const TranscriptFeaturesProvider = ({
    features,
    children,
}: {
    features: Partial<TranscriptFeatures>
    children: ReactNode
}) => {
    const outer = useContext(TranscriptFeaturesContext)
    const merged = useMemo(() => ({...outer, ...features}), [outer, features])
    return (
        <TranscriptFeaturesContext.Provider value={merged}>
            {children}
        </TranscriptFeaturesContext.Provider>
    )
}

export const useTranscriptFeatures = (): Readonly<TranscriptFeatures> =>
    useContext(TranscriptFeaturesContext)
