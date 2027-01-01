import {useT} from "@agenta/i18n"
import chatTranscriptCatalog from "@agenta/i18n/catalogs/chat.transcript"

import type {EmptyNote, SlotSignal} from "../model/turnSignal"

import {useTranscriptFeatures} from "./features"
import {LiveLine} from "./LiveLine"
import {MetaLine, type MetaLineProps} from "./MetaLine"
import {SlotError} from "./SlotError"

const NOTE_KEYS = {
    stopped_before_start: "chat.transcript.stoppedBeforeStart",
    interrupted_before_answer: "chat.transcript.interruptedBeforeAnswer",
} as const satisfies Record<EmptyNote, string>

/** The 24px every turn ends in. What it holds cross-fades; its height changes only for a long reason on a phone. */
export const TurnSlot = ({
    signal,
    meta,
    since = null,
    align = "start",
}: {
    signal: SlotSignal
    meta: MetaLineProps
    /** When the send left, for a cold start's clock. */
    since?: number | null
    align?: "start" | "end"
}) => {
    const {metaLine} = useTranscriptFeatures()
    const t = useT(chatTranscriptCatalog)
    const body = () => {
        switch (signal.kind) {
            case "empty":
                return null
            case "meta":
                return metaLine ? (
                    <MetaLine
                        {...meta}
                        note={signal.note ? t(NOTE_KEYS[signal.note]) : undefined}
                    />
                ) : null
            case "live":
                return <LiveLine live={signal.live} since={since} />
            case "error":
                return <SlotError failure={signal.failure} align={align} />
            default: {
                const unreachable: never = signal
                return unreachable
            }
        }
    }
    return (
        <div
            data-slot="turn-slot"
            className={`flex min-h-6 min-w-0 max-w-full items-center ${align === "end" ? "justify-end" : ""}`}
        >
            <div key={signal.kind} className="ag-slot-in min-w-0">
                {body()}
            </div>
        </div>
    )
}
