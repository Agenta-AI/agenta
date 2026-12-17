import {useMemo} from "react"

import {traceDataSummaryAtomFamily} from "@agenta/entities/loadable"
import {useAtomValue} from "jotai"

import {getMessageTraceId, isMessageRunErrorTransport} from "../assets"
import {useHeldFor} from "../hooks/useHeldFor"
import {
    currentStep,
    isRunOpen,
    readableTraceError,
    splitTurnActivity,
    turnPhase,
    turnSignal,
    type ActivitySplit,
    type ActivityStep,
    type ConversationRun,
    type TurnOutcome,
    type TurnSignal,
    type TurnViewModel,
} from "../model"
import {useTurnStage} from "../state/turnClock"

import type {RunFailureInput} from "./failure"
import {useTranscriptFeatures} from "./features"

/** How long a settled step's words bridge the gap before the line reads "Working". */
const VERB_HOLD_MS = 2500

const EMPTY_SPLIT: ActivitySplit = {steps: [], messages: []}

/** The last step of the agent's own: a settled ask's words must not hold the line. */
const lastAgentStep = (steps: readonly ActivityStep[]): ActivityStep | null =>
    steps.findLast((step) => step.kind !== "client") ?? null

export interface TurnState {
    activity: ActivitySplit
    signal: TurnSignal
    /** The run works, waits or stops; false once it is over. */
    open: boolean
    failure: Pick<RunFailureInput, "text" | "code" | "transport"> | null
    /** The run ended with no word and no failure. */
    silent: boolean
    stopped: boolean
}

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
    readTrace: boolean
}): TurnState => {
    const features = useTranscriptFeatures()
    const open = isRunOpen(run)
    const stage = useTurnStage(open ? sessionId : "")

    // A model call that died with no answer leaves its failure on the trace only.
    const answerless = Boolean(turn && !open && turn.status.noResponse && !turn.status.showError)
    const traceId = turn ? getMessageTraceId(turn.message) : undefined
    const asked = answerless && readTrace && traceId ? traceId : ""
    const trace = useAtomValue(traceDataSummaryAtomFamily(asked))
    // A trace keeps the provider's raw body; only its readable sentence may reach the screen.
    const traceError = answerless ? readableTraceError(trace.error) : null
    const failed = !open && Boolean(turn?.status.showError || traceError)
    const stopped = Boolean(turn?.status.stopped)

    const items = turn?.items
    const activity = useMemo(() => {
        if (!items) return EMPTY_SPLIT
        const split = splitTurnActivity(items, {settled: !open, cutShort: failed || stopped})
        return features.thoughts
            ? split
            : {
                  steps: split.steps.filter((step) => step.kind !== "thought"),
                  messages: split.messages.filter((message) => message.role === "answer"),
              }
    }, [items, open, failed, stopped, features.thoughts])
    const {steps, messages} = activity

    const working = run.kind === "running" && steps.length > 0 && !currentStep(steps)
    const heldTooLong = useHeldFor(working, VERB_HOLD_MS)
    const outcome: TurnOutcome = failed
        ? "failed"
        : stopped
          ? "stopped"
          : answerless
            ? "no_reply"
            : "done"
    const writing = messages.at(-1)?.part.state === "streaming"
    const hasText = messages.length > 0
    const signal = useMemo(
        () =>
            turnSignal(
                turnPhase(
                    {run, stage, steps, hasText, writing, outcome},
                    heldTooLong || writing ? null : lastAgentStep(steps),
                ),
                {hasSteps: steps.length > 0, hasText},
            ),
        [run, stage, steps, hasText, writing, outcome, heldTooLong],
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
        failure,
        silent: outcome === "no_reply" && !(asked && trace.isPending),
        stopped: outcome === "stopped",
    }
}
