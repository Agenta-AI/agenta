import {useContext, useEffect, useMemo, useRef, useState} from "react"

import {SuggestedRepliesCard} from "@agenta/chat/components"
import {findSuggestedReplies, type RenderItem} from "@agenta/chat/model"
import {AnimatePresence} from "motion/react"

import {ChangeResultHostContext} from "./changeResultHost"
import {SuggestedReplyHostContext} from "./suggestedReplyHost"

/** The replies offered under the latest finished turn: a tap sends one, ✕ starts nothing. */
export const TurnSuggestedReplies = ({
    items,
    finished,
    latest,
    failed,
}: {
    items: readonly RenderItem[]
    finished: boolean
    latest: boolean
    failed: boolean
}) => {
    const {readOnly, send} = useContext(ChangeResultHostContext)
    // The call the person tapped or dismissed: a new call shows its card again. The conversation
    // owns it when it can, so Tab in the composer closes the card too.
    const host = useContext(SuggestedReplyHostContext)
    const [ownClosedCallId, setOwnClosedCallId] = useState<string | null>(null)
    const closedCallId = host ? host.closedCallId : ownClosedCallId
    const setClosedCallId = host ? host.close : setOwnClosedCallId
    // Read at tap time: the fading card keeps the props it had when it was closed.
    const handledCallId = useRef<string | null>(null)
    const offer = useMemo(() => findSuggestedReplies(items), [items])

    const open =
        offer !== null &&
        send !== undefined &&
        !readOnly &&
        finished &&
        latest &&
        !failed &&
        offer.toolCallId !== closedCallId

    // The open card lends its replies to the composer, and takes them back when it closes.
    const shownCallId = open ? offer.toolCallId : null
    const shownReplies = open ? offer.replies : null
    const show = host?.show
    useEffect(() => {
        if (!show || !shownCallId || !shownReplies) return
        show({toolCallId: shownCallId, replies: shownReplies})
        return () => show((current) => (current?.toolCallId === shownCallId ? null : current))
    }, [show, shownCallId, shownReplies])

    // Under AnimatePresence, a dismiss fades the card out instead of cutting it.
    return (
        <AnimatePresence initial={false}>
            {open ? (
                <SuggestedRepliesCard
                    key={offer.toolCallId}
                    replies={offer.replies}
                    onReply={(reply) => {
                        // A tap on the fading card, after a send or a dismiss, sends nothing.
                        if (handledCallId.current === offer.toolCallId) return
                        handledCallId.current = offer.toolCallId
                        setClosedCallId(offer.toolCallId)
                        send(reply)
                    }}
                    onDismiss={() => {
                        handledCallId.current = offer.toolCallId
                        setClosedCallId(offer.toolCallId)
                    }}
                />
            ) : null}
        </AnimatePresence>
    )
}
