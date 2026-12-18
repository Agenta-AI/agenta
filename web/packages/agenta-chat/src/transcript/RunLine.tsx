import {useId, type ReactNode} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {SkeletonBlock} from "@agenta/ui/ui"
import {AnimatePresence, motion, useReducedMotion} from "motion/react"

import {formatElapsed} from "../hooks/useTurnClock"
import type {LineSignal} from "../model/turnSignal"

import {RunLineRow} from "./RunLineRow"
import {SignalMark} from "./SignalMark"
import {SwapWords} from "./SwapWords"
import {useRunClock, type RunClockInput} from "./useRunClock"
import {useSignalText} from "./useSignalText"

// The mark gives back its 20px and the 8px gap, on `duration-fast` and `ease-in-out`.
const LEAVE = {
    opacity: 0,
    width: 0,
    marginRight: -8,
    transition: {duration: 0.12, ease: [0.4, 0, 0.2, 1] as const},
}

const RESULT_KEYS = {
    stopped: "chat.transcript.stopped",
    failed: "chat.transcript.runStopped",
} as const satisfies Record<NonNullable<LineSignal["result"]>, string>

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
    /** A finished run of one step reads as that step, in place of how long it worked. */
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
    const worked = signal.words.kind === "worked"
    const titled = worked && title !== undefined
    // A title needs no time, so it does not wait for one.
    const waiting = worked && pending && !titled
    const words =
        worked && elapsed !== null
            ? t("chat.activity.workedFor", {time: formatElapsed(elapsed, {live: false})})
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
            <span id={wordsId} aria-live="polite" className="flex min-w-0">
                {titled ? <span className="truncate">{title}</span> : <SwapWords text={words} />}
            </span>
            {signal.clock && elapsed !== null ? (
                <span className="shrink-0 tabular-nums">
                    {formatElapsed(elapsed, {live: true})}
                </span>
            ) : null}
            {signal.result ? (
                <span className="ml-1 shrink-0">{t(RESULT_KEYS[signal.result])}</span>
            ) : null}
            {worked && files && !titled ? (
                <span className="ml-1 shrink-0">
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
