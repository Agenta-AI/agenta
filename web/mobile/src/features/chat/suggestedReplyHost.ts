import {createContext, useCallback, useMemo, useState} from "react"

export interface ShownReplies {
    toolCallId: string
    replies: readonly string[]
}

type ShowReplies = (
    shown: ShownReplies | null | ((current: ShownReplies | null) => ShownReplies | null),
) => void

interface SuggestedReplyHost {
    /** The call whose card the person tapped, dismissed or took with Tab: it shows no more. */
    closedCallId: string | null
    close: (toolCallId: string) => void
    /** The open card reports its replies, so the composer can offer the first one on Tab. */
    show: ShowReplies
}

/**
 * One state for the replies card and the composer, owned by the conversation: closing either one
 * closes both. With no provider the card keeps its own state and the composer offers nothing.
 */
export const SuggestedReplyHostContext = createContext<SuggestedReplyHost | null>(null)

const sameReplies = (a: ShownReplies, b: ShownReplies) =>
    a.toolCallId === b.toolCallId &&
    a.replies.length === b.replies.length &&
    a.replies.every((reply, index) => reply === b.replies[index])

/** The conversation's side: the context value for the card, and the composer's Tab reply. */
export const useSuggestedReplyHost = () => {
    const [closedCallId, setClosedCallId] = useState<string | null>(null)
    const [shown, setShown] = useState<ShownReplies | null>(null)
    const show = useCallback<ShowReplies>(
        (next) =>
            setShown((current) => {
                const value = typeof next === "function" ? next(current) : next
                // The same offer again keeps the old object, so the card's effect settles.
                return value && current && sameReplies(value, current) ? current : value
            }),
        [],
    )
    const host = useMemo<SuggestedReplyHost>(
        () => ({closedCallId, close: setClosedCallId, show}),
        [closedCallId, show],
    )
    const composerSuggestedReply = useMemo(
        () =>
            shown?.replies[0]
                ? {text: shown.replies[0], onAccept: () => setClosedCallId(shown.toolCallId)}
                : null,
        [shown],
    )
    return {host, composerSuggestedReply}
}
