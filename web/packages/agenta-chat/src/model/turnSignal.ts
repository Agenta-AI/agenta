import {canonicalClientToolName} from "@agenta/shared/clientTools"
import type {ToolUIPart} from "ai"

import type {TurnStage} from "../assets/startupPhases"

import type {ActivitySplit, ActivityStep} from "./activitySteps"
import {partToolName} from "./parts"

/** What a paused run waits for; the part names the app or the key. */
export type TurnWait =
    | {on: "approval"}
    | {on: "questions"}
    | {on: "connection"; part: ToolUIPart}
    | {on: "secret"; part: ToolUIPart}
    | {on: "model_setup"}
    | {on: "model_check"}

export interface FailureReason {
    /** A whole sentence, or the server's own words. */
    text: string
    /** The same in two or three words, for a phone, which has no tooltip. */
    brief: string
}

/** Why something was not sent or not stopped. A way out that cannot help is absent. */
export interface TurnFailure {
    what: "send" | "stop"
    reason: FailureReason
    onEdit?: () => void
    onRetry?: () => void
}

export type SendFailure = TurnFailure & {what: "send"}
export type StopFailure = TurnFailure & {what: "stop"}

/** What the conversation knows about its last run. The host derives one value; no flags beside it. */
export type ConversationRun =
    | {kind: "idle"}
    /** The server has not said yet whether a run goes on: the turn passes no verdict. */
    | {kind: "checking"}
    /** Sent, but held until the model is ready: no run exists yet. */
    | {kind: "held"; wait: TurnWait}
    | {kind: "running"; elsewhere: boolean}
    | {kind: "waiting"}
    /** `forMessage`: a message the reader sent ends the run, not their Stop. */
    | {kind: "stopping"; forMessage?: boolean}
    | {kind: "stop_failed"; failure: StopFailure}
    /** The live updates dropped; `running` says whether a run was going. */
    | {kind: "reconnecting"; running: boolean}

export const IDLE_RUN: ConversationRun = {kind: "idle"}

export const isRunOpen = (run: ConversationRun): boolean =>
    run.kind === "reconnecting" ? run.running : run.kind !== "idle" && run.kind !== "checking"

/** How a settled run ended. "interrupted": the reader's next message replaced it. */
export type TurnOutcome = "done" | "stopped" | "interrupted" | "failed" | "no_reply"

/** One value per agent turn, so two signals can never show at once. */
export type TurnPhase =
    | {kind: "held"; wait: TurnWait}
    | {kind: "starting"; stage: TurnStage | null}
    | {kind: "running"; step: ActivityStep | null; writing: boolean}
    | {kind: "waiting"; wait: TurnWait}
    | {kind: "stopping"; started: boolean; forMessage: boolean}
    | {kind: "stop_failed"; step: ActivityStep | null; failure: StopFailure}
    | {kind: "reconnecting"}
    | {kind: "settled"; outcome: TurnOutcome; reconnecting: boolean}

/** The words of a signal, before any language: `useSignalText` says them. */
export type SignalWords =
    | {kind: "stage"; stage: TurnStage | null}
    | {kind: "step"; step: ActivityStep}
    | {kind: "wait"; wait: TurnWait}
    | {
          kind:
              | "working"
              | "writing"
              | "stopping"
              | "stoppingForMessage"
              | "reconnecting"
              | "worked"
              | "stopped"
              | "interrupted"
              | "failed"
      }

export type SignalMark = {kind: "none" | "dots" | "spinner"} | {kind: "wait"; wait: TurnWait}

export interface LiveSignal {
    mark: SignalMark
    words: SignalWords
    /** The clock shows here only before the turn has a run line. */
    clock: boolean
}

export interface LineSignal {
    mark: SignalMark
    words: SignalWords
    clock: boolean
    /** The line opens the timeline. */
    toggles: boolean
}

export type SlotSignal =
    | {kind: "empty"}
    /** With a note, the line is the whole turn: a run cut short before it did anything. */
    | {kind: "meta"; note?: EmptyNote}
    | {kind: "live"; live: LiveSignal}
    | {kind: "error"; failure: TurnFailure}

export type FloatingSignal =
    | {kind: "arrow"}
    | {kind: "words"; live: LiveSignal}
    /** The run failed; the bar says so only to a reader who was scrolled away. */
    | {kind: "failed"}

export interface TurnSignal {
    line: LineSignal | null
    slot: SlotSignal
    floating: FloatingSignal
}

const NO_MARK: SignalMark = {kind: "none"}
const DOTS: SignalMark = {kind: "dots"}
const SPINNER: SignalMark = {kind: "spinner"}
const EMPTY: SlotSignal = {kind: "empty"}
const META: SlotSignal = {kind: "meta"}

const CLIENT_WAITS: Record<string, "questions" | "connection" | "secret" | undefined> = {
    request_input: "questions",
    request_connection: "connection",
    request_secret: "secret",
}

/** What a call the reader fulfils waits for; null for any other call. */
export const clientWait = (part: ToolUIPart): TurnWait | null => {
    const on = CLIENT_WAITS[canonicalClientToolName(partToolName(part))]
    if (!on) return null
    return on === "questions" ? {on} : {on, part}
}

/** What the run is parked on: the last step still open. */
export const turnWait = (steps: readonly ActivityStep[]): TurnWait => {
    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i]
        if (step.kind === "thought") continue
        const state: string = step.part.state
        if (state.startsWith("output-")) continue
        if (step.kind === "tool") {
            if (state === "approval-requested") return {on: "approval"}
            continue
        }
        return clientWait(step.part) ?? {on: "approval"}
    }
    return {on: "approval"}
}

export interface TurnPhaseInput {
    run: ConversationRun
    stage: TurnStage | null
    activity: Pick<ActivitySplit, "steps" | "worked" | "latest">
    hasText: boolean
    /** The agent is writing a message right now. */
    writing: boolean
    outcome: TurnOutcome
}

/** `holds`: the words of the last settled step still stand, before the line says "Working". */
export const turnPhase = (
    {run, stage, activity: {steps, worked, latest}, hasText, writing, outcome}: TurnPhaseInput,
    holds = false,
): TurnPhase => {
    const started = worked || hasText
    const step = latest && (latest.running || holds) ? latest.step : null
    switch (run.kind) {
        case "idle":
        case "checking":
            return {kind: "settled", outcome, reconnecting: false}
        case "held":
            return {kind: "held", wait: run.wait}
        case "waiting":
            return {kind: "waiting", wait: turnWait(steps)}
        case "stopping":
            return {kind: "stopping", started, forMessage: run.forMessage === true}
        case "stop_failed":
            return {kind: "stop_failed", step, failure: run.failure}
        case "reconnecting":
            return run.running
                ? {kind: "reconnecting"}
                : {kind: "settled", outcome, reconnecting: true}
        case "running":
            if (!started && !run.elsewhere) return {kind: "starting", stage}
            // A run in another tab reads like one here: its steps arrive by the poll.
            return {kind: "running", step, writing}
        default: {
            const unreachable: never = run
            return unreachable
        }
    }
}

const COLD_STAGES: ReadonlySet<TurnStage | null> = new Set<TurnStage | null>([
    "environment_starting",
    "preparing_workspace",
    "opening_session",
])

const stepWords = (step: ActivityStep | null): SignalWords =>
    step ? {kind: "step", step} : {kind: "working"}

const QUIET_LINE: LineSignal = {
    mark: NO_MARK,
    words: {kind: "working"},
    clock: true,
    toggles: true,
}

/** The one signal sits at the lowest point of the turn: the run line, or the slot once there is text. */
const oneSignal = (live: LiveSignal, hasText: boolean, floating: FloatingSignal): TurnSignal =>
    hasText
        ? {line: QUIET_LINE, slot: {kind: "live", live}, floating}
        : {
              line: {
                  ...live,
                  clock: live.mark.kind === "dots",
                  toggles: live.mark.kind !== "spinner",
              },
              slot: EMPTY,
              floating,
          }

/** Before the run has a line of its own, the slot's live line is the only signal. */
const beforeRun = (live: LiveSignal, floating: FloatingSignal): TurnSignal => ({
    line: null,
    slot: {kind: "live", live},
    floating,
})

/** The one line a run the reader cut short says when it did nothing. */
export type EmptyNote = "stopped_before_start" | "interrupted_before_answer"

const EMPTY_NOTES: Partial<Record<TurnOutcome, EmptyNote>> = {
    stopped: "stopped_before_start",
    interrupted: "interrupted_before_answer",
}

/** What the turn holds, beside its phase. */
export interface TurnShape {
    hasSteps: boolean
    /** The agent did something; with every step hidden, the line tells the time and stays shut. */
    worked: boolean
    hasText: boolean
    /** The reader saw it run: its line stays, so the answer under it does not move. */
    watched: boolean
}

/** "Stopped", "Interrupted" and "Failed" are each one fact with their time. */
const settledLine = (
    outcome: TurnOutcome,
    {hasSteps, worked, watched}: TurnShape,
): LineSignal | null => {
    const base = {mark: NO_MARK, clock: false, toggles: hasSteps}
    switch (outcome) {
        case "stopped":
            return {...base, words: {kind: "stopped"}}
        case "interrupted":
            return {...base, words: {kind: "interrupted"}}
        case "failed":
            return {...base, words: {kind: "failed"}}
        case "no_reply":
            return {...base, words: {kind: "worked"}}
        case "done":
            return worked || watched ? {...base, words: {kind: "worked"}} : null
        default: {
            const unreachable: never = outcome
            return unreachable
        }
    }
}

/** The only place that decides what a turn says, and where. */
export const turnSignal = (phase: TurnPhase, shape: TurnShape): TurnSignal => {
    const {hasText} = shape
    switch (phase.kind) {
        case "held":
            return beforeRun(
                {
                    mark: {kind: "wait", wait: phase.wait},
                    words: {kind: "wait", wait: phase.wait},
                    clock: false,
                },
                {kind: "arrow"},
            )
        case "starting": {
            const live: LiveSignal = {
                mark: DOTS,
                words: {kind: "stage", stage: phase.stage},
                clock: COLD_STAGES.has(phase.stage),
            }
            return beforeRun(live, {kind: "words", live})
        }
        case "running": {
            const words: SignalWords =
                phase.writing && phase.step === null ? {kind: "writing"} : stepWords(phase.step)
            const live: LiveSignal = {mark: DOTS, words, clock: false}
            return oneSignal(live, hasText, {kind: "words", live})
        }
        case "waiting": {
            const live: LiveSignal = {
                mark: {kind: "wait", wait: phase.wait},
                words: {kind: "wait", wait: phase.wait},
                clock: false,
            }
            return oneSignal(live, hasText, {kind: "arrow"})
        }
        case "stopping": {
            if (phase.forMessage && phase.started) {
                // A message on its way ends the run: the run line says what it does with it, and
                // the text it wrote stays still under it.
                const live: LiveSignal = {
                    mark: SPINNER,
                    words: {kind: "stoppingForMessage"},
                    clock: false,
                }
                return {
                    line: {...live, toggles: true},
                    slot: EMPTY,
                    floating: {kind: "words", live},
                }
            }
            const live: LiveSignal = phase.forMessage
                ? {mark: SPINNER, words: {kind: "stoppingForMessage"}, clock: false}
                : {mark: DOTS, words: {kind: "stopping"}, clock: false}
            const floating: FloatingSignal = {kind: "words", live}
            return phase.started ? oneSignal(live, hasText, floating) : beforeRun(live, floating)
        }
        case "stop_failed": {
            const live: LiveSignal = {mark: DOTS, words: stepWords(phase.step), clock: false}
            // The run still works, so the line keeps the dots beside the error in the slot.
            return {
                line: {...live, clock: true, toggles: true},
                slot: {kind: "error", failure: phase.failure},
                floating: {kind: "words", live},
            }
        }
        case "reconnecting": {
            const live: LiveSignal = {mark: SPINNER, words: {kind: "reconnecting"}, clock: false}
            return oneSignal(live, hasText, {kind: "words", live})
        }
        case "settled": {
            const live: LiveSignal = {mark: SPINNER, words: {kind: "reconnecting"}, clock: false}
            // Nothing ran, so the turn is one line of words.
            const note = !shape.worked && !hasText ? EMPTY_NOTES[phase.outcome] : undefined
            return {
                line: note ? null : settledLine(phase.outcome, shape),
                slot: phase.reconnecting
                    ? {kind: "live", live}
                    : note
                      ? {kind: "meta", note}
                      : META,
                floating: phase.outcome === "failed" ? {kind: "failed"} : {kind: "arrow"},
            }
        }
        default: {
            const unreachable: never = phase
            return unreachable
        }
    }
}
