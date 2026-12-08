import {useContext, useEffect, useMemo, useRef} from "react"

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
    // The conversation owns which call is closed, so Tab in the composer closes the card too.
    const host = useContext(SuggestedReplyHostContext)
    const closedCallId = host?.closedCallId ?? null
    // Read at tap time: the fading card keeps the props it had when it was closed, so a tap on it
    // after a send, a dismiss or Tab must see the close at once.
    const closedRef = useRef(closedCallId)
    useEffect(() => {
        closedRef.current = closedCallId
    }, [closedCallId])
    const offer = useMemo(() => findSuggestedReplies(items), [items])

    const open =
        host !== null &&
        offer !== null &&
        send !== undefined &&
        !readOnly &&
        finished &&
        latest &&
        !failed &&
        offer.toolCallId !== closedCallId

    // The open card lends its first reply to the composer, and takes it back when it closes.
    const shownCallId = open ? offer.toolCallId : null
    const shownText = open ? offer.replies[0] : undefined
    const show = host?.show
    useEffect(() => {
        if (!show || !shownCallId || !shownText) return
        show({toolCallId: shownCallId, text: shownText})
        return () => show((current) => (current?.toolCallId === shownCallId ? null : current))
    }, [show, shownCallId, shownText])

    // Under AnimatePresence, a dismiss fades the card out instead of cutting it.
    return (
        <AnimatePresence initial={false}>
            {open ? (
                <SuggestedRepliesCard
                    key={offer.toolCallId}
                    replies={offer.replies}
                    onReply={(reply) => {
                        // A tap on the fading card, after a send, a dismiss or Tab, sends nothing.
                        if (closedRef.current === offer.toolCallId) return
                        closedRef.current = offer.toolCallId
                        host.close(offer.toolCallId)
                        send(reply)
                    }}
                    onDismiss={() => {
                        closedRef.current = offer.toolCallId
                        host.close(offer.toolCallId)
                    }}
                />
            ) : null}
        </AnimatePresence>
    )
}
