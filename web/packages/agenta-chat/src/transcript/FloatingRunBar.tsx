import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"
import {SimpleTooltip} from "@agenta/ui/composed"
import {useIsPhone} from "@agenta/ui/phone"
import {cn, LIFT} from "@agenta/ui/styles"
import {LiftSurface} from "@agenta/ui/ui"
import {ArrowDown, WarningCircle} from "@phosphor-icons/react"

import type {ConversationRun, FloatingSignal, TurnViewModel} from "../model"

import {useTranscriptFeatures} from "./features"
import type {TranscriptHost} from "./host"
import {SignalMark} from "./SignalMark"
import {SwapWords} from "./SwapWords"
import {useSignalText} from "./useSignalText"
import {useTurnState} from "./useTurnState"

const LiveWords = ({signal}: {signal: FloatingSignal & {kind: "words"}}) => {
    const {text, format} = useSignalText(signal.live.words)
    return (
        <>
            <SignalMark mark={signal.live.mark} format={format} />
            <SwapWords text={text} className={cn("max-w-60", LIFT.label)} />
        </>
    )
}

/** The way back to the newest words, with what the run does now. It floats, so nothing moves. */
export const FloatingRunBar = ({
    turns,
    run,
    host,
    show,
    onJump,
}: {
    turns: readonly TurnViewModel[]
    run: ConversationRun
    host: Pick<TranscriptHost, "sessionId" | "traces">
    /** The transcript is scrolled away from its end. */
    show: boolean
    onJump: () => void
}) => {
    const t = useT(chatTranscriptCatalog)
    const phone = useIsPhone()
    const {floatingBar} = useTranscriptFeatures()
    const last = turns.at(-1)
    // The same reading as the last turn's own line, so the two never differ.
    const {floating: signal} = useTurnState({
        turn: last && !last.isUser ? last : null,
        run,
        sessionId: host.sessionId,
        readTrace: host.traces?.read,
    }).signal
    if (!floatingBar) return null
    const label = t("chat.transcript.jumpToLatest")
    return (
        <LiftSurface phone={phone}>
            <div
                inert={!show}
                data-show={show}
                className="ag-run-bar pointer-events-none absolute inset-x-0 bottom-full z-10 flex justify-center pb-2"
            >
                <SimpleTooltip title={label}>
                    <button
                        type="button"
                        aria-label={signal.kind === "arrow" ? label : undefined}
                        onClick={onJump}
                        className={cn(
                            "focus-ring pointer-events-auto flex h-control-sm max-w-[calc(100%-32px)] cursor-pointer items-center gap-2 rounded-md border-0 bg-popover text-label text-foreground shadow-overlay",
                            "bg-[image:linear-gradient(transparent,transparent)] hover:bg-[image:linear-gradient(var(--accent),var(--accent))]",
                            signal.kind === "arrow" ? "w-control-sm justify-center p-0" : "px-2.5",
                        )}
                    >
                        {signal.kind === "words" ? <LiveWords signal={signal} /> : null}
                        {signal.kind === "failed" ? (
                            <>
                                <WarningCircle
                                    aria-hidden
                                    className="size-3.5 text-muted-foreground"
                                />
                                <span className={LIFT.label}>{t("chat.transcript.runFailed")}</span>
                            </>
                        ) : null}
                        {signal.kind === "arrow" ? null : <span className="sr-only">{label}</span>}
                        <ArrowDown aria-hidden size={14} className="shrink-0" />
                    </button>
                </SimpleTooltip>
            </div>
        </LiftSurface>
    )
}
