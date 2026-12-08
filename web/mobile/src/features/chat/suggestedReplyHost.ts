import {createContext, useMemo, useState, type Dispatch, type SetStateAction} from "react"

/** The reply the open card lends the composer, bound to the call that offered it. */
export interface ComposerReply {
    toolCallId: string
    text: string
}

interface SuggestedReplyHost {
    /** The call whose card the person tapped, dismissed or took with Tab: it shows no more. */
    closedCallId: string | null
    close: (toolCallId: string) => void
    /** The open card reports its first reply, so the composer can offer it on Tab. */
    show: Dispatch<SetStateAction<ComposerReply | null>>
}

/**
 * One state for the replies card and the composer, owned by the conversation: closing either one
 * closes both. With no provider the card shows nothing.
 */
export const SuggestedReplyHostContext = createContext<SuggestedReplyHost | null>(null)

/** The conversation's side: the context value for the card, and the composer's Tab reply. */
export const useSuggestedReplyHost = () => {
    const [closedCallId, setClosedCallId] = useState<string | null>(null)
    const [shown, setShown] = useState<ComposerReply | null>(null)
    const host = useMemo<SuggestedReplyHost>(
        () => ({closedCallId, close: setClosedCallId, show: setShown}),
        [closedCallId],
    )
    const composerSuggestedReply = useMemo(
        () =>
            shown ? {text: shown.text, onAccept: () => setClosedCallId(shown.toolCallId)} : null,
        [shown],
    )
    return {host, composerSuggestedReply}
}
