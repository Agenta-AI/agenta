import {useId} from "react"

import {useT} from "@agenta/i18n"
import chatActivityCatalog from "@agenta/i18n/catalogs/chat.activity"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"

import {formatElapsed} from "../hooks/useTurnClock"
import type {LineSignal} from "../model/turnSignal"

import {RunLineRow} from "./RunLineRow"
import {SignalMark} from "./SignalMark"
import {SwapWords} from "./SwapWords"
import {useRunClock, type RunClockInput} from "./useRunClock"
import {useSignalText} from "./useSignalText"

const RESULT_KEYS = {
    stopped: "chat.transcript.stopped",
    failed: "chat.transcript.runStopped",
} as const satisfies Record<NonNullable<LineSignal["result"]>, string>

/** A turn's first line: what the run does now, or how long it worked. It opens the timeline. */
export const RunLine = ({
    signal,
    clock,
    files,
    open,
    onToggle,
    controls,
}: {
    signal: LineSignal
    clock: RunClockInput
    /** How many files the run changed, once it is over. */
    files: number
    open: boolean
    /** Absent when there is no timeline to open. */
    onToggle?: () => void
    controls: string
}) => {
    const t = useT(chatTranscriptCatalog, chatActivityCatalog)
    const wordsId = useId()
    const elapsed = useRunClock(clock)
    const {text, format} = useSignalText(signal.words)
    const worked = signal.words.kind === "worked"
    const words =
        worked && elapsed !== null
            ? t("chat.activity.workedFor", {time: formatElapsed(elapsed, {live: false})})
            : text
    const row = (
        <>
            <SignalMark mark={signal.mark} format={format} />
            <span id={wordsId} aria-live="polite" className="flex min-w-0">
                <SwapWords text={words} />
            </span>
            {signal.clock && elapsed !== null ? (
                <span className="shrink-0 tabular-nums">
                    {formatElapsed(elapsed, {live: true})}
                </span>
            ) : null}
            {signal.result ? (
                <span className="ml-1 shrink-0">{t(RESULT_KEYS[signal.result])}</span>
            ) : null}
            {worked && files ? (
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
            <RunLineRow open={open} controls={controls} onToggle={onToggle}>
                {row}
            </RunLineRow>
        </div>
    )
}
