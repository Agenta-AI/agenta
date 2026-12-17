import {cn} from "@agenta/ui/ui"
import {AnimatePresence, motion, useReducedMotion} from "motion/react"

import {isLiveTextItem, type TurnMessage, type TurnViewModel} from "../model"

import {useTranscriptHost} from "./host"
import {ANSWER_ATTR} from "./scroll/attributes"

// `duration-fast` for the fade and `duration-base` for the height, on the theme's `ease-out`.
const EASE_OUT: [number, number, number, number] = [0.2, 0.8, 0.2, 1]
const LEAVE = {
    opacity: 0,
    height: 0,
    transition: {opacity: {duration: 0.12}, height: {duration: 0.2, ease: EASE_OUT}},
}

/**
 * What the agent wrote: its thoughts, muted, while it works, then the answer. When the answer
 * starts the thoughts fade and their room closes; the timeline keeps them.
 */
export const TurnTexts = ({
    turn,
    messages,
    open,
    quotable,
}: {
    turn: TurnViewModel
    messages: readonly TurnMessage[]
    open: boolean
    quotable: boolean
}) => {
    const {Answer} = useTranscriptHost().parts
    const reduced = useReducedMotion()
    const quote = quotable
        ? {
              "data-quotable": "true",
              "data-quote-kind": "message",
              "data-quote-message-id": turn.message.id,
          }
        : {}
    return (
        <div {...quote} className="flex min-w-0 flex-col">
            <AnimatePresence initial={false}>
                {messages.map((message, at) => (
                    <motion.div
                        key={message.index}
                        initial={open && !reduced ? {opacity: 0} : false}
                        animate={{opacity: 1}}
                        exit={reduced ? undefined : LEAVE}
                        transition={{duration: 0.2, ease: EASE_OUT}}
                        className="min-w-0 overflow-hidden"
                        {...(at === messages.length - 1 ? {[ANSWER_ATTR]: ""} : {})}
                    >
                        <div
                            className={cn(
                                at < messages.length - 1 && "pb-3",
                                message.role === "thought" &&
                                    "text-muted-foreground [&_p]:!text-muted-foreground",
                            )}
                        >
                            <Answer
                                text={message.part.text}
                                streaming={isLiveTextItem(turn, message.index)}
                            />
                        </div>
                    </motion.div>
                ))}
            </AnimatePresence>
        </div>
    )
}
