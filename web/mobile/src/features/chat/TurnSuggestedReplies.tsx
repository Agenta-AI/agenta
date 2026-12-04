import {useContext, useMemo, useRef, useState} from "react"

import {SuggestedRepliesCard} from "@agenta/chat/components"
import {findSuggestedReplies, type RenderItem} from "@agenta/chat/model"
import {AnimatePresence} from "motion/react"

import {ChangeResultHostContext} from "./changeResultHost"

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
    // The call the person tapped or dismissed: a new call shows its card again.
    const [closedCallId, setClosedCallId] = useState<string | null>(null)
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
