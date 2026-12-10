/**
 * @vitest-environment jsdom
 *
 * The activity fold's collapsed line: it narrates the step in flight while live, reads
 * "Worked for …" once settled, rests closed, and opens itself only when parked on the reader.
 */
import {act, cleanup, render, screen} from "@testing-library/react"
import type {ToolUIPart, UIMessage} from "ai"
import {createStore, Provider} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ActivityTimeline} from "../../../src/components/activity/ActivityTimeline"
import {splitTurnActivity, type ActivityStep} from "../../../src/model/activitySteps"
import {
    buildTurnViewModels,
    createExecutedToolIdentityCache,
} from "../../../src/model/turnViewModel"
import {startTurnClockAtom} from "../../../src/state/turnClock"

vi.mock("@agenta/entities/gatewayTool", () => ({
    useToolIntegrationDetail: () => ({integration: null}),
}))

/** Session turn starts and durations by test key, for the turns that have one. */
const turnStarts = new Map<string, string>()
const turnDurations = new Map<string, number>()

/** The session turn props of the turn stored under `key`. */
const sessionTurnOf = (key: string) => ({
    sessionTurnStartedAt: turnStarts.get(key) ?? null,
    sessionTurnDurationMs: turnDurations.get(key),
})

const toolStep = (state: string, key = "c1"): ActivityStep => ({
    kind: "tool",
    key,
    files: [],
    part: {
        type: "tool-read",
        toolCallId: key,
        state,
        input: {file_path: "src/a.ts"},
        ...(state === "output-available" ? {output: "ok"} : {}),
    } as ToolUIPart,
})

const mount = (props: Partial<Parameters<typeof ActivityTimeline>[0]>) =>
    render(
        <Provider>
            <ActivityTimeline
                messageId="m1"
                steps={[]}
                streaming={false}
                answerStarted={false}
                {...props}
            />
        </Provider>,
    )

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            disconnect() {}
        },
    )
    vi.useFakeTimers()
})

afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    turnStarts.clear()
    turnDurations.clear()
    cleanup()
})

describe("ActivityTimeline", () => {
    it("narrates the running step, with the clock, while live", () => {
        mount({steps: [toolStep("input-available")], streaming: true})
        const line = screen.getByRole("button", {expanded: false})
        expect(line.textContent).toContain("Reading a file")
        expect(line.textContent).not.toContain("step")
        expect(line.textContent).toMatch(/0:00/)
    })

    // #6934: open a tab on a response already in progress and the clock counted the age of the
    // TAB, not of the run, so a long wait read as a fresh one.
    it("counts from the run's start for a turn it met mid-flight", () => {
        vi.setSystemTime(new Date("2026-09-21T10:00:40Z"))
        turnStarts.set("t1", "2026-09-21T10:00:00Z")
        mount({
            steps: [toolStep("input-available")],
            streaming: true,
            ...sessionTurnOf("t1"),
            streamedHere: false,
        })
        expect(screen.getByRole("button", {expanded: false}).textContent).toMatch(/0:40/)
    })

    it("counts from now for a run it streamed itself, session turn or not", () => {
        vi.setSystemTime(new Date("2026-09-21T10:00:40Z"))
        turnStarts.set("t1", "2026-09-21T10:00:00Z")
        mount({steps: [toolStep("input-available")], streaming: true, ...sessionTurnOf("t1")})
        expect(screen.getByRole("button", {expanded: false}).textContent).toMatch(/0:00/)
    })

    it("narrates the turn's stage on any turn, and rotates its words while it lasts", () => {
        const store = createStore()
        store.set(startTurnClockAtom, "s1", "opening_session")
        render(
            <Provider store={store}>
                <ActivityTimeline
                    messageId="m1"
                    sessionId="s1"
                    steps={[]}
                    streaming
                    answerStarted={false}
                />
            </Provider>,
        )
        const line = () => screen.getByRole("button").textContent ?? ""
        expect(line()).toContain("Almost there")
        act(() => {
            vi.advanceTimersByTime(3000)
        })
        expect(line()).toContain("Opening the agent session")
        // A long phase never falls back to a bare "Working".
        act(() => {
            vi.advanceTimersByTime(60_000)
        })
        expect(line()).not.toContain("Working")
        act(() => {
            store.set(startTurnClockAtom, "s1", "environment_ready")
        })
        expect(line()).toContain("Working")
    })

    it("says Sending until the turn is named, then rotates neutral words", () => {
        const store = createStore()
        store.set(startTurnClockAtom, "s1", "sending")
        render(
            <Provider store={store}>
                <ActivityTimeline
                    messageId="m1"
                    sessionId="s1"
                    steps={[]}
                    streaming
                    answerStarted={false}
                />
            </Provider>,
        )
        const line = () => screen.getByRole("button").textContent ?? ""
        expect(line()).toContain("Sending")
        act(() => {
            store.set(startTurnClockAtom, "s1", "started")
        })
        expect(line()).toContain("Working")
        act(() => {
            vi.advanceTimersByTime(2000)
        })
        expect(line()).toContain("Thinking")
        cleanup()
        mount({streaming: true, sessionId: "s2"})
        expect(screen.getByRole("button").textContent).toContain("Working")
    })

    it("settles to the worked time and stays closed", () => {
        const view = mount({steps: [toolStep("input-available")], streaming: true})
        act(() => {
            vi.advanceTimersByTime(3000)
        })
        view.rerender(
            <Provider>
                <ActivityTimeline
                    messageId="m1"
                    steps={[toolStep("output-available")]}
                    streaming={false}
                    answerStarted
                />
            </Provider>,
        )
        // The tool step is now expandable too, so the fold line is the first button.
        const line = screen.getAllByRole("button")[0]
        expect(line.textContent).toContain("Worked for 3 s")
        expect(line.getAttribute("aria-expanded")).toBe("false")
    })

    it("passes each step its duration", () => {
        mount({
            steps: [{...toolStep("output-available"), durationMs: 1_500}],
            answerStarted: true,
            sessionTurnDurationMs: 389_000,
        })
        expect(screen.getAllByRole("button")[0].textContent).toContain("Worked for 6 m 29 s")
        expect(document.body.textContent).toContain("1.5 s")
    })

    it("says Answering while the agent writes a message and no step runs", () => {
        mount({steps: [], streaming: true, answerStarted: true, writing: true})
        expect(screen.getAllByRole("button")[0].textContent).toContain("Answering")
    })

    it("does not say Answering between calls once a message is written", () => {
        mount({steps: [toolStep("output-available")], streaming: true, answerStarted: true})
        expect(screen.getAllByRole("button")[0].textContent).not.toContain("Answering")
    })

    it("does not narrate an answered question once the run moves on", () => {
        const answered: ActivityStep = {
            kind: "client",
            key: "q",
            part: {
                type: "tool-request_input",
                toolCallId: "q",
                state: "output-available",
                input: {},
                output: {content: {}},
            } as ToolUIPart,
        }
        mount({steps: [toolStep("output-available"), answered], streaming: true})
        const line = screen.getAllByRole("button")[0].textContent ?? ""
        expect(line).toContain("Reading a file")
        expect(line).not.toContain("Waiting")
    })

    it("holds the last verb for a beat after a step settles, then reads Working", () => {
        mount({steps: [toolStep("output-available")], streaming: true})
        const line = () => screen.getAllByRole("button")[0].textContent ?? ""
        expect(line()).toContain("Reading a file")
        act(() => {
            vi.advanceTimersByTime(3000)
        })
        expect(line()).toContain("Working")
        // The roll shows both rows while it slides; once settled only the new verb remains.
        act(() => {
            vi.advanceTimersByTime(1000)
        })
        expect(line()).not.toContain("Reading a file")
    })

    it("shows no clock and no caret before the first step, and starts counting at the first", () => {
        const view = mount({streaming: true})
        const button = screen.getByRole("button")
        const line = button.textContent ?? ""
        expect(line).toContain("Working")
        expect(line).not.toMatch(/\d:\d\d/)
        expect(button.querySelector("svg")).toBeNull()
        // Ten seconds of warm-up add nothing: the count begins with the first step.
        act(() => {
            vi.advanceTimersByTime(10_000)
        })
        view.rerender(
            <Provider>
                <ActivityTimeline
                    messageId="m1"
                    steps={[toolStep("input-available")]}
                    streaming
                    answerStarted={false}
                />
            </Provider>,
        )
        expect(screen.getAllByRole("button")[0].textContent).toMatch(/0:00/)
    })

    it("renders nothing for a settled turn with no steps", () => {
        const {container} = mount({steps: []})
        expect(container.textContent).toBe("")
    })

    it("hides the outcome count until the run settles", () => {
        const step = toolStep("output-available")
        step.files = [{op: "write", path: "a.md", toolName: "write"}]
        mount({steps: [step]})
        expect(screen.getAllByRole("button")[0].textContent).toContain("1 file")
    })

    it("reads Worked for a lone thought too, and draws no wire for one step", () => {
        const {container} = mount({
            steps: [{kind: "thought", key: "t", text: "hmm", streaming: false}],
        })
        expect(screen.getAllByRole("button")[0].textContent).toContain("Worked")
        expect(container.querySelector("[aria-hidden].w-px")).toBeNull()
    })

    it("keeps Worked for a lone tool call", () => {
        mount({steps: [toolStep("output-available")]})
        expect(screen.getAllByRole("button")[0].textContent).toContain("Worked")
    })

    it("shows no clock while parked on the reader", () => {
        mount({steps: [toolStep("approval-requested")], streaming: true})
        const line = screen.getAllByRole("button")[0].textContent ?? ""
        expect(line).toContain("Waiting for you")
        expect(line).not.toMatch(/\d:\d\d/)
    })

    it("folds back a fold the reader opened once the run ends", () => {
        const store = createStore()
        const tree = (state: string, streaming: boolean) => (
            <Provider store={store}>
                <ActivityTimeline
                    messageId="m1"
                    steps={[toolStep(state)]}
                    streaming={streaming}
                    answerStarted={false}
                />
            </Provider>
        )
        const {rerender} = render(tree("input-available", true))
        act(() => screen.getAllByRole("button")[0].click())
        expect(screen.getAllByRole("button")[0].getAttribute("aria-expanded")).toBe("true")
        rerender(tree("output-available", false))
        expect(screen.getAllByRole("button")[0].getAttribute("aria-expanded")).toBe("false")
    })

    it("never rotates stage words once a step exists, in a live or a settled turn", () => {
        const store = createStore()
        store.set(startTurnClockAtom, "s1", "opening_session")
        const tree = (streaming: boolean) => (
            <Provider store={store}>
                <ActivityTimeline
                    messageId="m1"
                    sessionId="s1"
                    steps={[toolStep("output-available")]}
                    streaming={streaming}
                    answerStarted={false}
                />
            </Provider>
        )
        const {rerender} = render(tree(true))
        const line = () => screen.getAllByRole("button")[0].textContent ?? ""
        act(() => {
            vi.advanceTimersByTime(10_000)
        })
        expect(line()).toContain("Working")
        for (const word of ["Almost there", "Opening the agent session", "Thinking", "Still"]) {
            expect(line()).not.toContain(word)
        }
        rerender(tree(false))
        expect(line()).toContain("Worked")
    })

    it("keeps narrating while the run streams past an answer, and stays folded for a gate", () => {
        mount({
            steps: [toolStep("output-available")],
            streaming: true,
            answerStarted: true,
            writing: true,
        })
        const line = screen.getAllByRole("button")[0]
        expect(line.textContent).toContain("Answering")
        expect(line.getAttribute("aria-expanded")).toBe("false")
        cleanup()
        mount({steps: [toolStep("approval-requested")], streaming: true})
        expect(screen.getAllByRole("button")[0].getAttribute("aria-expanded")).toBe("false")
    })

    // #7445: After a turn resumes from an approval, the header showed "Worked for 85m 9s"
    // because the recorded duration spanned from the parked turn's start to the end of the resume.
    it("does not count time waiting for an approval into worked time", () => {
        turnDurations.set("t1", (85 * 60 + 9) * 1000)
        const view = mount({steps: [toolStep("input-available")], streaming: true})
        act(() => {
            vi.advanceTimersByTime(3000)
        })
        // Parks on approval gate
        view.rerender(
            <Provider>
                <ActivityTimeline
                    messageId="m1"
                    steps={[toolStep("approval-requested")]}
                    streaming={false}
                    answerStarted={false}
                />
            </Provider>,
        )
        // Parked for 85 minutes
        act(() => {
            vi.advanceTimersByTime(85 * 60 * 1000)
        })
        // User approves and turn resumes
        view.rerender(
            <Provider>
                <ActivityTimeline
                    messageId="m1"
                    steps={[toolStep("approval-requested")]}
                    streaming={true}
                    resuming={true}
                    answerStarted={false}
                />
            </Provider>,
        )
        // Resume executes for 6 seconds
        act(() => {
            vi.advanceTimersByTime(6000)
        })
        // Turn settles
        view.rerender(
            <Provider>
                <ActivityTimeline
                    messageId="m1"
                    steps={[toolStep("output-available")]}
                    streaming={false}
                    answerStarted={true}
                    {...sessionTurnOf("t1")}
                />
            </Provider>,
        )
        const line = screen.getAllByRole("button")[0]
        expect(line.textContent).toContain("Worked for 9 s")
        expect(line.textContent).not.toContain("85 m")
    })

    it("settles to Worked without duration when an unclocked turn had an approval", () => {
        turnDurations.set("t2", (85 * 60 + 9) * 1000)
        const stepWithApproval: ActivityStep = {
            ...toolStep("output-available", "c2"),
            part: {
                ...toolStep("output-available", "c2").part,
                approval: {id: "appr_1", approved: true},
            } as ToolUIPart,
        }
        mount({
            messageId: "m2",
            steps: [stepWithApproval],
            streaming: false,
            answerStarted: true,
            ...sessionTurnOf("t2"),
        })
        const line = screen.getAllByRole("button")[0]
        expect(line.textContent).toBe("Worked")
        expect(line.textContent).not.toContain("85 m")
    })

    it("keeps approval history when replay removes the answered gate from the timeline", () => {
        turnDurations.set("replayed", (85 * 60 + 9) * 1000)
        const parts: UIMessage["parts"] = [
            {
                type: "tool-read",
                toolCallId: "gate",
                state: "approval-responded",
                input: {file_path: "src/a.ts"},
                approval: {id: "approval", approved: true},
            },
            {
                type: "tool-read",
                toolCallId: "replayed",
                state: "output-available",
                input: {file_path: "src/a.ts"},
                output: "ok",
            },
        ]
        const [turn] = buildTurnViewModels([{id: "replayed", role: "assistant", parts}], {
            busy: false,
            executedFor: createExecutedToolIdentityCache(),
        })
        const activity = splitTurnActivity(turn.items)
        expect(activity.steps).toHaveLength(1)
        mount({
            messageId: turn.message.id,
            steps: activity.steps,
            hadGate: turn.hadGate,
            ...sessionTurnOf("replayed"),
        })
        expect(screen.getAllByRole("button")[0].textContent).toBe("Worked")
    })

    it("does not use the session turn start for a gated turn opened after approval", () => {
        vi.setSystemTime(new Date("2026-09-21T11:25:03Z"))
        turnStarts.set("resumed", "2026-09-21T10:00:00Z")
        turnDurations.set("resumed", (85 * 60 + 9) * 1000)
        const tree = (streaming: boolean) => (
            <Provider>
                <ActivityTimeline
                    messageId="resumed"
                    steps={[toolStep("output-available")]}
                    streaming={streaming}
                    answerStarted={!streaming}
                    streamedHere={false}
                    hadGate
                    {...sessionTurnOf("resumed")}
                />
            </Provider>
        )
        const view = render(tree(true))
        expect(screen.getAllByRole("button")[0].textContent).not.toMatch(/85:|85 m/)
        act(() => {
            vi.advanceTimersByTime(6000)
        })
        view.rerender(tree(false))
        expect(screen.getAllByRole("button")[0].textContent).toBe("Worked")
    })

    it("discards an anchored clock when approval history arrives after the session turn start", () => {
        vi.setSystemTime(new Date("2026-09-21T11:25:03Z"))
        turnStarts.set("late-gate", "2026-09-21T10:00:00Z")
        turnDurations.set("late-gate", (85 * 60 + 9) * 1000)
        const tree = (hadGate: boolean, streaming: boolean) => (
            <Provider>
                <ActivityTimeline
                    messageId="late-gate"
                    steps={[toolStep("output-available")]}
                    streaming={streaming}
                    answerStarted={!streaming}
                    streamedHere={!streaming}
                    hadGate={hadGate}
                    {...sessionTurnOf("late-gate")}
                />
            </Provider>
        )
        const view = render(tree(false, true))
        expect(screen.getAllByRole("button")[0].textContent).toContain("85:03")
        act(() => {
            vi.advanceTimersByTime(6000)
        })
        view.rerender(tree(true, false))
        expect(screen.getAllByRole("button")[0].textContent).toBe("Worked")
    })

    it("keeps the session turn duration for a settled turn without a gate", () => {
        turnDurations.set("ungated", 9000)
        mount({steps: [toolStep("output-available")], ...sessionTurnOf("ungated")})
        expect(screen.getAllByRole("button")[0].textContent).toBe("Worked for 9 s")
    })

    it("discards a running clock that missed an approval while the timeline was unmounted", () => {
        const store = createStore()
        const tree = (hadGate: boolean, streaming: boolean) => (
            <Provider store={store}>
                <ActivityTimeline
                    messageId="unmounted"
                    steps={[toolStep(streaming ? "input-available" : "output-available")]}
                    streaming={streaming}
                    answerStarted={!streaming}
                    hadGate={hadGate}
                />
            </Provider>
        )
        const initial = render(tree(false, true))
        act(() => {
            vi.advanceTimersByTime(3000)
        })
        initial.unmount()
        act(() => {
            vi.advanceTimersByTime(85 * 60 * 1000)
        })
        const resumed = render(tree(true, true))
        act(() => {
            vi.advanceTimersByTime(6000)
        })
        resumed.rerender(tree(true, false))
        expect(screen.getAllByRole("button")[0].textContent).toBe("Worked")
    })
})

describe("ActivityTimeline: a failed run", () => {
    it("names the failure beside the work and keeps the raw text as the last step", () => {
        mount({
            steps: [toolStep("output-available")],
            failure: {label: "Run stopped", detail: "raw server text"},
        })
        const line = screen.getAllByRole("button")[0]
        expect(line.textContent).toContain("Run stopped")

        act(() => line.click())
        expect(screen.getByText("raw server text")).toBeTruthy()
    })

    it("is a plain line when the run failed before any step with nothing raw to show", () => {
        mount({failure: {label: "Run stopped", detail: null}})
        const line = screen.getByRole("button")
        expect(line.textContent).toBe("Run stopped")
        expect((line as HTMLButtonElement).disabled).toBe(true)
        expect(line.getAttribute("aria-expanded")).toBeNull()
    })

    it("shows no failure while the run is still live", () => {
        mount({streaming: true, failure: {label: "Run stopped"}})
        expect(screen.queryByText("Run stopped")).toBeNull()
    })
})

describe("ActivityTimeline: the live line at the turn's end", () => {
    let report: (entry: Partial<IntersectionObserverEntry>) => void = () => undefined
    beforeEach(() => {
        vi.stubGlobal(
            "IntersectionObserver",
            class {
                constructor(callback: IntersectionObserverCallback) {
                    report = (entry) =>
                        act(() => callback([entry as IntersectionObserverEntry], this as never))
                }
                observe() {}
                disconnect() {}
            },
        )
    })

    const rect = (top: number, bottom: number) => ({top, bottom}) as DOMRectReadOnly
    const mountWithTail = () => {
        const tail = document.createElement("div")
        document.body.appendChild(tail)
        mount({steps: [toolStep("input-available")], streaming: true, tailTarget: tail})
        return tail
    }

    it("stays in the header while the header is on screen", () => {
        const tail = mountWithTail()
        report({isIntersecting: true, boundingClientRect: rect(10, 32), rootBounds: rect(0, 600)})
        expect(tail.textContent).toBe("")
        expect(screen.getByRole("button", {expanded: false}).textContent).toContain(
            "Reading a file",
        )
    })

    it("moves to the turn's end only once no pixel of the header shows", () => {
        const tail = mountWithTail()
        // One pixel still on screen: no second line.
        report({isIntersecting: true, boundingClientRect: rect(-21, 1), rootBounds: rect(0, 600)})
        expect(tail.textContent).toBe("")
        report({
            isIntersecting: false,
            boundingClientRect: rect(-40, -18),
            rootBounds: rect(0, 600),
        })
        expect(tail.textContent).toContain("Reading a file")
        // Scrolled back: the header has it again.
        report({isIntersecting: true, boundingClientRect: rect(4, 26), rootBounds: rect(0, 600)})
        expect(tail.textContent).toBe("")
    })

    it("never shows at the end for a header below the view", () => {
        const tail = mountWithTail()
        report({
            isIntersecting: false,
            boundingClientRect: rect(700, 722),
            rootBounds: rect(0, 600),
        })
        expect(tail.textContent).toBe("")
    })
})
