import type {ToolUIPart} from "ai"
import {describe, expect, it} from "vitest"

import type {ActivityStep, AgentStep} from "../../../src/model/activitySteps"
import {
    IDLE_RUN,
    isRunOpen,
    turnPhase,
    turnSignal,
    turnWait,
    type ConversationRun,
    type TurnOutcome,
    type TurnPhaseInput,
    type TurnSignal,
} from "../../../src/model/turnSignal"

const part = (name: string, state: string): ToolUIPart =>
    ({type: `tool-${name}`, toolCallId: name, state, input: {}}) as unknown as ToolUIPart
const tool = (state: string, name = "Read"): AgentStep => ({
    kind: "tool",
    key: name,
    part: part(name, state),
    later: [],
    files: [],
})
const client = (name: string, state = "input-available"): ActivityStep => ({
    kind: "client",
    key: name,
    part: part(name, state),
})
const RUNNING: ConversationRun = {kind: "running", elsewhere: false}
const FAILURE = {
    what: "stop",
    reason: {text: "The server did not answer. Try again.", brief: "No answer"},
} as const

type Case = Partial<Omit<TurnPhaseInput, "activity">> & {
    steps?: AgentStep[]
    /** The agent worked, and every step of it is hidden. */
    hiddenWork?: boolean
}

const signalFor = ({steps = [], hiddenWork = false, ...input}: Case): TurnSignal => {
    const step = steps.at(-1)
    const worked = steps.length > 0 || hiddenWork
    const running = step?.kind === "tool" && !step.part.state.startsWith("output-")
    const full: TurnPhaseInput = {
        run: IDLE_RUN,
        stage: null,
        activity: {steps, worked, latest: step ? {step, running} : null},
        hasText: false,
        writing: false,
        outcome: "done",
        ...input,
    }
    return turnSignal(turnPhase(full), {
        hasSteps: steps.length > 0,
        worked,
        hasText: full.hasText,
        watched: false,
    })
}

/** One line per field: `mark words [clock] [>]`, as a reader sees it. */
const read = ({line, slot, floating}: TurnSignal) => ({
    line:
        line &&
        [line.mark.kind, line.words.kind, line.clock && "clock", line.toggles && ">"]
            .filter(Boolean)
            .join(" "),
    slot:
        slot.kind === "live"
            ? `${slot.live.mark.kind} ${slot.live.words.kind}`
            : slot.kind === "meta" && slot.note
              ? `meta ${slot.note}`
              : slot.kind,
    floating: floating.kind === "words" ? `words ${floating.live.words.kind}` : floating.kind,
})

const reading = tool("input-available")
const read1 = tool("output-available")

describe("turnSignal, by state id", () => {
    const cases: [string, Case, ReturnType<typeof read>][] = [
        [
            "sm-sending",
            {run: RUNNING, stage: "sending"},
            {line: null, slot: "dots stage", floating: "words stage"},
        ],
        [
            "sm-home-held",
            {run: {kind: "held", wait: {on: "model_setup"}}},
            {line: null, slot: "wait wait", floating: "arrow"},
        ],
        [
            "run-fold-live",
            {run: RUNNING, steps: [reading]},
            {line: "dots step clock >", slot: "empty", floating: "words step"},
        ],
        [
            "run-thoughts",
            {run: RUNNING, steps: [reading], hasText: true},
            {line: "none working clock >", slot: "dots step", floating: "words step"},
        ],
        [
            "run-answer-streaming",
            {run: RUNNING, steps: [read1], hasText: true, writing: true},
            {line: "none working clock >", slot: "dots writing", floating: "words writing"},
        ],
        [
            "run-elsewhere",
            {run: {kind: "running", elsewhere: true}, steps: [reading]},
            {line: "dots step clock >", slot: "empty", floating: "words step"},
        ],
        [
            "run-elsewhere-between-steps",
            {run: {kind: "running", elsewhere: true}, steps: [read1]},
            {line: "dots working clock >", slot: "empty", floating: "words working"},
        ],
        [
            "run-waiting",
            {run: {kind: "waiting"}, steps: [tool("approval-requested")]},
            {line: "wait wait >", slot: "empty", floating: "arrow"},
        ],
        [
            "run-waiting-tail",
            {run: {kind: "waiting"}, steps: [tool("approval-requested")], hasText: true},
            {line: "none working clock >", slot: "wait wait", floating: "arrow"},
        ],
        [
            "run-stopping",
            {run: {kind: "stopping"}, steps: [reading], hasText: true},
            {line: "none working clock >", slot: "dots stopping", floating: "words stopping"},
        ],
        [
            "err-stop-unknown",
            {run: {kind: "stopping"}},
            {line: null, slot: "dots stopping", floating: "words stopping"},
        ],
        [
            "err-stop-failed",
            {run: {kind: "stop_failed", failure: FAILURE}, steps: [reading], hasText: true},
            {line: "dots step clock >", slot: "error", floating: "words step"},
        ],
        [
            "ro-reconnecting",
            {run: {kind: "reconnecting", running: true}, steps: [reading]},
            {line: "spinner reconnecting", slot: "empty", floating: "words reconnecting"},
        ],
        [
            "ro-reconnecting-idle",
            {run: {kind: "reconnecting", running: false}, steps: [read1], hasText: true},
            {line: "none worked >", slot: "spinner reconnecting", floating: "arrow"},
        ],
        [
            "act-closed",
            {steps: [read1], hasText: true},
            {line: "none worked >", slot: "meta", floating: "arrow"},
        ],
        [
            "msg-no-reply",
            {outcome: "no_reply"},
            {line: "none worked", slot: "meta", floating: "arrow"},
        ],
        [
            "err-stopped",
            {steps: [read1], hasText: true, outcome: "stopped"},
            {line: "none stopped >", slot: "meta", floating: "arrow"},
        ],
        [
            "err-stopped-empty",
            {outcome: "stopped"},
            {line: null, slot: "meta stopped_before_start", floating: "arrow"},
        ],
        [
            "err-generic",
            {outcome: "failed"},
            {line: "none failed", slot: "meta", floating: "failed"},
        ],
        [
            "act-closed, with every step hidden",
            {hiddenWork: true, hasText: true},
            {line: "none worked", slot: "meta", floating: "arrow"},
        ],
        [
            "err-after-steps",
            {steps: [read1], outcome: "failed"},
            {line: "none failed >", slot: "meta", floating: "failed"},
        ],
    ]
    it.each(cases)("%s", (_id, input, expected) => {
        expect(read(signalFor(input))).toEqual(expected)
    })

    it("shows at most one moving mark and one clock, whatever the run and the turn hold", () => {
        const runs: ConversationRun[] = [
            IDLE_RUN,
            RUNNING,
            {kind: "running", elsewhere: true},
            {kind: "held", wait: {on: "model_check"}},
            {kind: "waiting"},
            {kind: "stopping"},
            {kind: "stop_failed", failure: FAILURE},
            {kind: "reconnecting", running: true},
            {kind: "reconnecting", running: false},
        ]
        const outcomes: TurnOutcome[] = ["done", "stopped", "failed", "no_reply"]
        for (const run of runs)
            for (const outcome of outcomes)
                for (const steps of [[], [reading]])
                    for (const hasText of [false, true]) {
                        const {line, slot} = signalFor({run, outcome, steps, hasText})
                        const live = slot.kind === "live" ? slot.live : null
                        const moves = [line?.mark.kind, live?.mark.kind].filter(
                            (kind) => kind === "dots" || kind === "spinner",
                        )
                        expect(moves.length).toBeLessThanOrEqual(1)
                        expect(line?.clock && live?.clock).toBeFalsy()
                    }
    })
})

describe("turnWait", () => {
    it.each([
        ["approval", [read1, tool("approval-requested")]],
        ["questions", [client("request_input")]],
        ["connection", [client("request_connection")]],
        ["secret", [client("request_secret"), tool("output-available")]],
    ])("names the last step still open: %s", (on, steps) => {
        expect(turnWait(steps as ActivityStep[]).on).toBe(on)
    })
})

it("a chat that reconnects with no run going is not an open run", () => {
    expect(isRunOpen({kind: "reconnecting", running: false})).toBe(false)
    expect(isRunOpen({kind: "reconnecting", running: true})).toBe(true)
    expect(isRunOpen(IDLE_RUN)).toBe(false)
})
