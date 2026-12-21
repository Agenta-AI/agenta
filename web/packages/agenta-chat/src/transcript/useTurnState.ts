import {useMemo, useRef} from "react"

import {playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {atom, useAtomValue, type Atom} from "jotai"

import {getMessageTraceId, isMessageRunErrorTransport} from "../assets"
import {useHeldFor} from "../hooks/useHeldFor"
import {
    type RenderItem,
    isRunOpen,
    readableTraceError,
    splitTurnActivity,
    turnPhase,
    turnSignal,
    type ActivitySplit,
    type ConversationRun,
    type RunCut,
    type TurnOutcome,
    type TurnSignal,
    type TurnViewModel,
} from "../model"
import {useTurnStage} from "../state/turnClock"

import type {RunFailureInput} from "./failure"
import {useTranscriptFeatures} from "./features"
import type {TraceRead, TranscriptTraces} from "./host"

/** How long a settled step's words bridge the gap before the line reads "Working". */
const VERB_HOLD_MS = 2500

const EMPTY_SPLIT: ActivitySplit = {
    steps: [],
    messages: [],
    worked: false,
    latest: null,
    cut: null,
}

export interface TurnState {
    activity: ActivitySplit
    signal: TurnSignal
    /** The run works, waits or stops; false once it is over. */
    open: boolean
    /** The reader saw it run, so what it brings at its end arrives with a motion. */
    watched: boolean
    failure: Pick<RunFailureInput, "text" | "code" | "transport"> | null
    /** The run ended with no word and no failure. */
    silent: boolean
    /** The trace may still say why. */
    tracing: boolean
    /** How the reader cut the run short; null when they did not. */
    cut: RunCut | null
}

/** Something to read, or a request that still waits for the reader. Steps alone are no reply. */
const isReply = (item: RenderItem): boolean => {
    switch (item.kind) {
        case "files":
        case "mcpNotice":
            return true
        case "part":
            return item.part.type === "text"
                ? Boolean(item.part.text.trim())
                : item.part.type === "source-url"
        case "tools":
            return item.parts.some((part) => part.state === "approval-requested")
        case "clientTool":
            return !item.part.state.startsWith("output-")
        default: {
            const unreachable: never = item
            return unreachable
        }
    }
}

const NO_TRACE: Atom<TraceRead> = atom({isPending: false})

const CUT_OUTCOMES = {stop: "stopped", message: "interrupted"} as const satisfies Record<
    RunCut,
    TurnOutcome
>

/**
 * The one reading of an agent turn. The turn and the floating bar both ask here, so the line, the
 * slot and the bar can never say two things. `turn` is null before the run's first part arrives.
 */
export const useTurnState = ({
    turn,
    run,
    sessionId,
    readTrace,
}: {
    turn: TurnViewModel | null
    run: ConversationRun
    sessionId: string
    /** The reader may see traces, where an answerless turn keeps its failure. */
    readTrace?: TranscriptTraces["read"]
}): TurnState => {
    const features = useTranscriptFeatures()
    const debug = useAtomValue(playgroundInspectorEnabledAtom)
    const open = isRunOpen(run)
    const stage = useTurnStage(open ? sessionId : "")

    const watchedRef = useRef(open)
    if (open) watchedRef.current = true
    const watched = watchedRef.current

    // A model call that died with no answer leaves its failure on the trace only.
    const answerless = Boolean(
        turn &&
        !open &&
        run.kind !== "checking" &&
        turn.status.cut === null &&
        !turn.status.showError &&
        !turn.items.some(isReply),
    )
    const traceId = turn ? getMessageTraceId(turn.message) : undefined
    const asked = answerless && traceId ? readTrace?.(traceId) : undefined
    const trace = useAtomValue(asked ?? NO_TRACE)
    // A trace keeps the provider's raw body; only its readable sentence may reach the screen.
    const traceError = answerless ? readableTraceError(trace.error) : null
    const failed = !open && Boolean(turn?.status.showError || traceError)
    const cut = turn?.status.cut ?? null

    const items = turn?.items
    const activity = useMemo(() => {
        if (!items) return EMPTY_SPLIT
        return splitTurnActivity(items, {
            settled: !open,
            cutShort: failed || cut !== null,
            stopped: cut !== null,
            thoughts: features.thoughts,
            every: debug,
        })
    }, [items, open, failed, cut, features.thoughts, debug])
    const {steps, messages, worked, latest} = activity

    const working = run.kind === "running" && worked && !latest?.running
    const heldTooLong = useHeldFor(working, VERB_HOLD_MS)
    const outcome: TurnOutcome = failed
        ? "failed"
        : cut
          ? CUT_OUTCOMES[cut]
          : answerless
            ? "no_reply"
            : "done"
    const writing = messages.at(-1)?.part.state === "streaming"
    const hasText = messages.length > 0
    const signal = useMemo(
        () =>
            turnSignal(
                turnPhase(
                    {run, stage, activity, hasText, writing, outcome},
                    !heldTooLong && !writing,
                ),
                {hasSteps: steps.length > 0, worked, hasText, watched},
            ),
        [run, stage, activity, steps, worked, hasText, writing, outcome, heldTooLong, watched],
    )

    const failureText = failed ? (turn?.status.errorText ?? traceError ?? "") : null
    const code = turn?.status.errorCode ?? undefined
    const transport = turn ? isMessageRunErrorTransport(turn.message) : false
    const failure = useMemo(
        () => (failureText === null ? null : {text: failureText, code, transport}),
        [failureText, code, transport],
    )
    return {
        activity,
        signal,
        open,
        watched,
        failure,
        silent: outcome === "no_reply",
        tracing: trace.isPending,
        cut: failed ? null : cut,
    }
}
