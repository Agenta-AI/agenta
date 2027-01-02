import {useRef} from "react"

import {useAtomValue} from "jotai"

import {useTurnClock} from "../hooks/useTurnClock"
import {parseTraceTime} from "../model"
import {turnSpanAtomFamily} from "../state/turnClock"

/** How a clock or a count after the words looks: 13px on every scale. */
export const CLOCK = "shrink-0 tabular-nums in-data-[phone-scale]:text-(length:--text-meta)"

export interface RunClockInput {
    /** Keys the clock to the run, so the turn before its first step and the real one share it. */
    clockId: string
    /** The run is going on, parked or not. */
    open: boolean
    /** The run is parked on the reader: the clock stands. */
    parked: boolean
    hasSteps: boolean
    /** Some step of the turn waited on the reader, shown or not. */
    hadGate: boolean
    /** This tab streamed the run itself; false for one found already in progress. */
    streamedHere: boolean
    /** When the server saved the user message that opened this run (ms). */
    runStartedAt?: number
    sessionTurnStartedAt?: string | null
    sessionTurnDurationMs?: number
}

/** The run's working time in ms, or null when nobody can say it without counting a wait. */
export const useRunClock = ({
    clockId,
    open,
    parked,
    hasSteps,
    hadGate: recordedGate,
    streamedHere,
    runStartedAt,
    sessionTurnStartedAt,
    sessionTurnDurationMs,
}: RunClockInput): number | null => {
    const span = useAtomValue(turnSpanAtomFamily(clockId))
    // An open clock inherited on mount may have missed a gate while this turn was not mounted.
    const inheritedRunningClock = useRef(Boolean(span && span.endedAt === undefined))
    const hadGate = recordedGate || Boolean(span?.gated) || parked
    // The saved user row is when the run began. With a gate, only a run streamed here may use it:
    // only then were all its pauses counted.
    const fromSend = runStartedAt !== undefined && (streamedHere || !hadGate)
    const metMidFlight = open && !streamedHere
    const startedAt = fromSend
        ? runStartedAt
        : metMidFlight && !hadGate
          ? parseTraceTime(sessionTurnStartedAt)
          : undefined
    const measured = useTurnClock(clockId, open && !parked && hasSteps, {
        startedAt,
        seenFromSend: fromSend && streamedHere,
        waitingOnReader: parked,
    })
    // A tab that joined later cannot account for earlier waits.
    const counted =
        hadGate && (!streamedHere || span?.anchored || inheritedRunningClock.current)
            ? null
            : measured
    if (open || hadGate) return counted
    // The session turn covers the whole run, parked time included, so only an ungated run uses it.
    if (sessionTurnDurationMs === undefined && counted === null) return null
    return Math.max(sessionTurnDurationMs ?? 0, counted ?? 0)
}
