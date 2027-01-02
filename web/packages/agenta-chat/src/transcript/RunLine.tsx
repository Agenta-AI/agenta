import {useId, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {cn, LIFT} from "@agenta/ui/styles"
import {SkeletonBlock} from "@agenta/ui/ui"
import {AnimatePresence, motion, useReducedMotion} from "motion/react"

import {DIGIT_LIFT} from "../assets/digitLift"
import {formatElapsed} from "../hooks/useTurnClock"
import type {LineSignal} from "../model/turnSignal"

import {RunLineRow} from "./RunLineRow"
import {SignalMark} from "./SignalMark"
import {SwapWords} from "./SwapWords"
import {CLOCK, useRunClock, type RunClockInput} from "./useRunClock"
import {useSignalText} from "./useSignalText"

// The mark gives back its 20px and the 8px gap, on `duration-fast` and `ease-in-out`.
const LEAVE = {
    opacity: 0,
    width: 0,
    marginRight: -8,
    transition: {duration: 0.12, ease: [0.4, 0, 0.2, 1] as const},
}

/** A settled run's title with its time, by how it ended. */
const TIMED_KEYS = {
    worked: "chat.activity.workedFor",
    stopped: "chat.activity.stoppedAfter",
    interrupted: "chat.activity.interruptedAfter",
    failed: "chat.activity.failedAfter",
} as const

type TimedKind = keyof typeof TIMED_KEYS
const isTimed = (kind: string): kind is TimedKind => Object.hasOwn(TIMED_KEYS, kind)

/** A turn's first line: what the run does now, or how long it worked. It opens the timeline. */
export const RunLine = ({
    signal,
    clock,
    pending,
    files,
    title,
    open,
    onToggle,
    controls,
}: {
    signal: LineSignal
    clock: RunClockInput
    /** The time is still being read: a skeleton holds its place, so nothing slides when it comes. */
    pending: boolean
    /** How many files the run changed, once it is over. */
    files: number
    /** A finished run of one step reads as that step, in place of how long it took. */
    title?: ReactNode
    open: boolean
    /** Absent when there is no timeline to open. */
    onToggle?: () => void
    controls: string
}) => {
    const t = useT(chatTranscriptCatalog, chatActivityCatalog)
    const reduced = useReducedMotion()
    const wordsId = useId()
    const elapsed = useRunClock(clock)
    const {text, format} = useSignalText(signal.words)
    const kind = signal.words.kind
    const settled = isTimed(kind)
    const titled = settled && title !== undefined
    // A title needs no time, so it does not wait for one.
    const waiting = settled && pending && !titled
    const words =
        isTimed(kind) && elapsed !== null
            ? t(TIMED_KEYS[kind], {time: formatElapsed(elapsed, {live: false})})
            : text
    const row = waiting ? (
        <>
            <SkeletonBlock active className="h-3 w-28" />
            <span className="sr-only">{text}</span>
        </>
    ) : (
        <>
            <AnimatePresence initial={false}>
                {signal.mark.kind === "none" ? null : (
                    <motion.span className="flex shrink-0" exit={reduced ? undefined : LEAVE}>
                        <SignalMark mark={signal.mark} format={format} />
                    </motion.span>
                )}
            </AnimatePresence>
            <span id={wordsId} aria-live="polite" className={cn("flex min-w-0", LIFT.label)}>
                {titled ? <span className="truncate">{title}</span> : <SwapWords text={words} />}
            </span>
            {signal.clock && elapsed !== null ? (
                <span className={cn(CLOCK, DIGIT_LIFT.label)}>
                    {formatElapsed(elapsed, {live: true})}
                </span>
            ) : null}
            {kind === "worked" && files && !titled ? (
                <span className={cn("ml-1", CLOCK, LIFT.detail)}>
                    {t("chat.activity.fileCount", {count: files})}
                </span>
            ) : null}
        </>
    )
    return (
        <div className="relative">
            {open && signal.mark.kind !== "none" ? (
                <span aria-hidden className="ag-tl-mark-line" />
            ) : null}
            <RunLineRow open={open} controls={controls} onToggle={onToggle} caret={!waiting}>
                {row}
            </RunLineRow>
        </div>
    )
}
