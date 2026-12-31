import {useState} from "react"

import {cn} from "@agenta/ui/ui"
import {AnimatePresence, motion, useReducedMotion} from "motion/react"

import {isLiveTextItem, type TurnBlock, type TurnViewModel} from "../model"

import {ChildSessionList} from "./ChildSessionList"
import type {ChildSession} from "./childSessions"
import {useTranscriptHost} from "./host"
import {ANSWER_ATTR} from "./scroll/attributes"

// `duration-fast` for the fade and `duration-base` for the height, on the theme's `ease-out`.
const EASE_OUT: [number, number, number, number] = [0.2, 0.8, 0.2, 1]
// It clips only while it leaves, so a row's hover fill and focus ring show whole at rest.
const LEAVE = {
    opacity: 0,
    height: 0,
    overflow: "hidden",
    transition: {opacity: {duration: 0.12}, height: {duration: 0.2, ease: EASE_OUT}},
}

/**
 * What the agent wrote: its thoughts, muted, while it works, then the answer. When the answer
 * starts the thoughts fade and their room closes; the timeline keeps them. The sessions it
 * started sit between the messages, where it started them.
 */
export const TurnTexts = ({
    turn,
    blocks,
    open,
    quotable,
}: {
    turn: TurnViewModel
    blocks: readonly TurnBlock<ChildSession>[]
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
    // A turn that mounts finished never animates: plain blocks, no animation tracking. A turn
    // that mounts live keeps its motion blocks, so the answer is not built again when it ends.
    const [animated] = useState(open)
    const lastMessage = blocks.findLastIndex((block) => block.kind === "message")
    const shown = blocks.map((block, at) => {
        const key = block.kind === "message" ? block.message.index : block.key
        const inner =
            block.kind === "message" ? (
                <div
                    className={cn(
                        at < blocks.length - 1 && "pb-3",
                        block.message.role === "thought" &&
                            "text-muted-foreground [&_p]:!text-muted-foreground",
                    )}
                >
                    <Answer
                        text={block.message.part.text}
                        streaming={isLiveTextItem(turn, block.message.index)}
                    />
                </div>
            ) : (
                <div className={cn(at > 0 ? "-mt-2" : "-mt-1", at < blocks.length - 1 && "pb-3")}>
                    <ChildSessionList rows={block.rows} />
                </div>
            )
        const answer = at === lastMessage ? {[ANSWER_ATTR]: ""} : {}
        return animated ? (
            <motion.div
                key={key}
                initial={open && !reduced ? {opacity: 0} : false}
                animate={{opacity: 1}}
                exit={reduced ? undefined : LEAVE}
                transition={{duration: 0.2, ease: EASE_OUT}}
                className="min-w-0"
                {...answer}
            >
                {inner}
            </motion.div>
        ) : (
            <div key={key} className="min-w-0" {...answer}>
                {inner}
            </div>
        )
    })
    return (
        <div {...quote} className="flex min-w-0 flex-col">
            {animated ? <AnimatePresence initial={false}>{shown}</AnimatePresence> : shown}
        </div>
    )
}
