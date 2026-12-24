import {useMemo, useRef, useState} from "react"

import {useT} from "@agenta/i18n"
import chatSuggestedRepliesCatalog from "@agenta/i18n/catalogs/chat.suggestedReplies"
import {SimpleTooltip} from "@agenta/ui/composed"
import {Button, cn, MENU_ITEM, MenuGlide} from "@agenta/ui/ui"
import {ArrowBendDownRight, X} from "@phosphor-icons/react"
import {AnimatePresence, motion, MotionConfig} from "motion/react"

import {findSuggestedReplies, type RenderItem} from "../model"

import {useTranscriptFeatures} from "./features"
import {useTranscriptHost} from "./host"

// Its height and the 8px gap over it close, so the meta line slides up.
const LEAVE = {
    opacity: 0,
    height: 0,
    marginTop: -8,
    overflow: "hidden",
    transition: {duration: 0.2, ease: [0.2, 0.8, 0.2, 1] as const},
}

const plainWords = (text: string) =>
    text
        .trim()
        .replace(/[.!]+$/, "")
        .toLowerCase()

/** The replies the agent offers under its last answer: a tap sends one, ✕ takes them away. */
export const SuggestedReplies = ({
    items,
    shown = [],
}: {
    items: readonly RenderItem[]
    /** Titles of the rows above: a reply with the same words is left out. */
    shown?: readonly string[]
}) => {
    const t = useT(chatSuggestedRepliesCatalog)
    const {suggestions} = useTranscriptFeatures()
    const {onReply} = useTranscriptHost()
    const offer = useMemo(() => findSuggestedReplies(items), [items])
    const titles = new Set(shown.map(plainWords))
    const replies = offer?.replies.filter((reply) => !titles.has(plainWords(reply))) ?? []
    // The call the person answered or closed: a new call shows its replies again.
    const [closedCallId, setClosedCallId] = useState<string | null>(null)
    // Read at tap time: the fading list keeps the props it had when it was closed.
    const handled = useRef<string | null>(null)
    const open =
        suggestions && onReply && offer && replies.length > 0 && offer.toolCallId !== closedCallId
    const listRef = useRef<HTMLDivElement>(null)
    const close = (callId: string) => {
        // The list goes away under the focus: its turn takes it, so Tab goes on from there.
        const turn = listRef.current?.closest<HTMLElement>(".ag-turn")
        if (turn) {
            turn.tabIndex = -1
            turn.focus({preventScroll: true})
        }
        handled.current = callId
        setClosedCallId(callId)
    }
    return (
        <MotionConfig reducedMotion="user">
            <AnimatePresence initial={false}>
                {open ? (
                    <motion.div
                        key={offer.toolCallId}
                        ref={listRef}
                        role="group"
                        aria-label={t("chat.suggestedReplies.label")}
                        exit={LEAVE}
                        // The fill hangs outside the answer's line by the row's padding (ALIGN-01).
                        className="ag-turn-end relative -mx-2 flex flex-col pr-8"
                    >
                        <MenuGlide rest={false} hover />
                        {replies.map((reply, at) => (
                            // The model may repeat a reply; the position is the stable key.
                            <button
                                key={at}
                                type="button"
                                // The whole row width, as the composer menu rows (ROW-HOVER).
                                className={cn(MENU_ITEM, "focus-ring text-left")}
                                onClick={() => {
                                    // A tap on the fading list sends nothing.
                                    if (handled.current === offer.toolCallId) return
                                    close(offer.toolCallId)
                                    onReply(reply)
                                }}
                            >
                                <ArrowBendDownRight />
                                <span className="min-w-0 break-words">{reply}</span>
                            </button>
                        ))}
                        {/* Last in the DOM so Tab reaches the replies first. */}
                        <SimpleTooltip title={t("chat.suggestedReplies.dismiss")}>
                            <Button
                                variant="ghost"
                                size="icon-xs"
                                className="absolute right-1 top-1 text-muted-foreground"
                                onClick={() => close(offer.toolCallId)}
                                aria-label={t("chat.suggestedReplies.dismiss")}
                            >
                                <X size={14} />
                            </Button>
                        </SimpleTooltip>
                    </motion.div>
                ) : null}
            </AnimatePresence>
        </MotionConfig>
    )
}
