// @vitest-environment jsdom
/** The one transcript, state by state. The ids are the design board's. */
import {useRef, type ReactNode} from "react"

import {activeUserIdAtom, playgroundInspectorEnabledAtom} from "@agenta/shared/state"
import {act, cleanup, fireEvent, render, screen, within} from "@testing-library/react"
import type {UIMessage} from "ai"
import {atom, createStore, Provider} from "jotai"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    buildTurnViewModels,
    createExecutedToolIdentityCache,
    createTurnViewModelCache,
    IDLE_RUN,
    mergeAssistantRuns,
    type ConversationRun,
} from "../../../src/model"
import {startTurnClockAtom} from "../../../src/state/turnClock"
import {
    ChildSessionsContext,
    FloatingRunBar,
    RETRYABLE_CODES,
    Transcript,
    TranscriptFeaturesProvider,
    type ChildSessionsView,
    type OutgoingMessage,
    type TranscriptFeatures,
    type TranscriptHost,
} from "../../../src/transcript"
import {stubWindow} from "../components/composer/media"

vi.mock("@agenta/entities/gatewayTool", () => ({
    useToolIntegrationDetail: () => ({integration: null}),
}))

type Part = UIMessage["parts"][number]
const [RETRYABLE] = [...RETRYABLE_CODES]
const ASK = "Write the release notes."
const ANSWER = "The notes are in the changelog."
const RUNNING: ConversationRun = {kind: "running", elsewhere: false}

const text = (words: string, streaming = false): Part => ({
    type: "text",
    text: words,
    state: streaming ? "streaming" : "done",
})
const tool = (name: string, state: string, more: object = {}): Part =>
    ({
        type: `tool-${name}`,
        toolCallId: `${name}-${state}`,
        state,
        input: {file_path: "CHANGELOG.md"},
        ...(state === "output-available" ? {output: "ok"} : {}),
        ...more,
    }) as unknown as Part
const read = tool("Read", "output-available")
const WRITTEN = {input: {file_path: "notes.md", content: "One"}}
const reading = tool("Read", "input-available")
const user = (words: string, id = "u1", metadata: object = {}): UIMessage => ({
    id,
    role: "user",
    parts: words ? [text(words)] : [],
    metadata,
})
const agent = (parts: Part[], metadata: object = {}, id = "a1"): UIMessage => ({
    id,
    role: "assistant",
    parts,
    metadata,
})

const answers = vi.fn()
const NEXT_STEPS = {titles: [] as string[]}
const PARTS: TranscriptHost["parts"] = {
    NextSteps: ({children}) => (
        <>
            {NEXT_STEPS.titles.length ? <nav>{NEXT_STEPS.titles.join()}</nav> : null}
            {children(NEXT_STEPS.titles)}
        </>
    ),
    Answer: ({text: words}) => {
        answers(words)
        return <p>{words}</p>
    },
    UserText: ({text: words}) => <p>{words}</p>,
    RunFailure: ({failure}) => (
        <p data-after-answer={failure.afterAnswer ? "" : undefined}>{failure.text}</p>
    ),
    AgentChanges: () => null,
    SessionLink: ({sessionId}) => <a href={`/s/${sessionId}`}>Email writer</a>,
}
const NO_TIMES = () => atom({})
const onRewind = vi.fn()
const onReply = vi.fn()
const HOST: TranscriptHost = {
    sessionId: "s1",
    readsTurns: false,
    parts: PARTS,
    onRewind,
    onReply,
}

interface Shown {
    messages: UIMessage[]
    run?: ConversationRun
    outgoing?: OutgoingMessage
    features?: Partial<TranscriptFeatures>
    children?: ChildSessionsView
    bar?: boolean
    traces?: TranscriptHost["traces"]
}

const NO_SWITCHES: Partial<TranscriptFeatures> = {}
const caches = () => ({
    executedFor: createExecutedToolIdentityCache(),
    cache: createTurnViewModelCache(),
})

const Chat = ({
    messages,
    run = IDLE_RUN,
    outgoing,
    features = NO_SWITCHES,
    children,
    bar = false,
    traces,
}: Shown) => {
    const scroller = useRef<HTMLDivElement>(null)
    const kept = useRef(caches())
    const turns = mergeAssistantRuns(
        buildTurnViewModels(messages, {busy: run.kind === "running", ...kept.current}),
    )
    return (
        <TranscriptFeaturesProvider features={features}>
            <ChildSessionsContext.Provider value={children ?? null}>
                <div ref={scroller}>
                    <Transcript
                        turns={turns}
                        run={run}
                        host={traces ? {...HOST, traces} : HOST}
                        outgoing={outgoing}
                        scrollerRef={scroller}
                    />
                </div>
                <div data-testid="bar">
                    <FloatingRunBar
                        turns={turns}
                        run={run}
                        host={traces ? {...HOST, traces} : HOST}
                        show={bar}
                        onJump={vi.fn()}
                    />
                </div>
            </ChildSessionsContext.Provider>
        </TranscriptFeaturesProvider>
    )
}

let store = createStore()
const wrapper = ({children}: {children: ReactNode}) => <Provider store={store}>{children}</Provider>
const show = (shown: Shown) => render(<Chat {...shown} />, {wrapper})
/** The last turn's slot: the live line, the meta line or an error. */
const slot = () => document.querySelectorAll<HTMLElement>("[data-slot=turn-slot]")
const lastSlot = () => {
    const all = slot()
    return all[all.length - 1]
}
/** The run line, not a step and not the slot. */
const line = () =>
    [...document.querySelectorAll<HTMLElement>(".ag-turn [aria-live=polite]")]
        .filter((words) => !words.closest("[data-slot=turn-slot]"))
        .at(-1)?.parentElement ?? null

beforeEach(() => {
    NEXT_STEPS.titles = []
    store = createStore()
    answers.mockClear()
    onRewind.mockClear()
    onReply.mockClear()
    // jsdom draws no canvas; the dots need none to be there.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})
afterEach(cleanup)

describe("a run's one signal", () => {
    it.each<[string, Shown, {line: string | null; slot: string}]>([
        ["sm-thinking", {messages: [user(ASK)], run: RUNNING}, {line: null, slot: "Working"}],
        [
            "act-live",
            {messages: [user(ASK), agent([reading])], run: RUNNING},
            {line: "Reading CHANGELOG.md", slot: ""},
        ],
        [
            "run-thoughts",
            {messages: [user(ASK), agent([text("First I read."), reading])], run: RUNNING},
            {line: "Working", slot: "Reading CHANGELOG.md"},
        ],
        [
            "run-waiting",
            {
                messages: [
                    user(ASK),
                    agent([tool("Bash", "approval-requested", {approval: {id: "1"}})]),
                ],
                run: {kind: "waiting"},
            },
            {line: "approval", slot: ""},
        ],
        [
            "run-stopping",
            {messages: [user(ASK), agent([reading])], run: {kind: "stopping"}},
            {line: "Stopping", slot: ""},
        ],
        [
            "run-elsewhere",
            {
                messages: [user(ASK), agent([reading])],
                run: {kind: "running", elsewhere: true},
            },
            {line: "Reading", slot: ""},
        ],
        [
            "ro-reconnecting",
            {
                messages: [user(ASK), agent([reading])],
                run: {kind: "reconnecting", running: true},
            },
            {line: "Reconnecting", slot: ""},
        ],
        [
            "err-stop-failed",
            {
                messages: [user(ASK), agent([reading])],
                run: {
                    kind: "stop_failed",
                    failure: {
                        what: "stop",
                        reason: {
                            text: "The server did not answer.",
                            brief: "The server did not answer.",
                        },
                    },
                },
            },
            {line: "Reading CHANGELOG.md", slot: "The server did not answer."},
        ],
        [
            "err-stopped",
            {messages: [user(ASK), agent([read], {runStopped: true})]},
            {line: "Stopped", slot: ""},
        ],
    ])("%s", (_id, shown, expected) => {
        show(shown)
        const words = line()?.textContent ?? ""
        if (expected.line === null) expect(line()).toBeNull()
        else expect(words.toLowerCase()).toContain(expected.line.toLowerCase())
        expect(lastSlot().textContent).toContain(expected.slot)
    })

    it("sm-starting says what a cold start does", () => {
        store.set(startTurnClockAtom, "s1", "opening_session")
        show({messages: [user(ASK)], run: RUNNING})
        expect(lastSlot().textContent).toContain("Almost there")
    })

    it("keeps the turn's element when its first part arrives, so nothing jumps", () => {
        const {rerender} = show({messages: [user(ASK)], run: RUNNING})
        const turn = lastSlot().closest(".ag-turn")
        rerender(<Chat messages={[user(ASK), agent([reading])]} run={RUNNING} />)
        expect(lastSlot().closest(".ag-turn")).toBe(turn)
    })

    it("run-scrolled, run-waiting-scrolled, run-failed-scrolled: the bar reads the same turn", () => {
        const bar = () => screen.getByTestId("bar").textContent ?? ""
        const chat = (shown: Shown) => <Chat bar {...shown} />
        const live = [user(ASK), agent([reading])]
        const {rerender} = render(chat({messages: live, run: RUNNING}), {wrapper})
        expect(bar()).toContain("Reading CHANGELOG.md")
        rerender(chat({messages: live, run: {kind: "waiting"}}))
        expect(bar()).toBe("")
        rerender(chat({messages: [user(ASK), agent([read], {runError: {message: "No."}})]}))
        expect(bar()).toContain("Run failed")
    })
})

describe("a run that ends", () => {
    it("run-settled keeps the line of a text-only run the reader watched; history has none", () => {
        const {rerender, unmount} = show({
            messages: [user(ASK), agent([text("Yes.")])],
            run: RUNNING,
        })
        rerender(<Chat messages={[user(ASK), agent([text("Yes.")])]} />)
        expect(line()?.textContent).toContain("Worked")
        unmount()
        show({messages: [user(ASK), agent([text("Yes.")])]})
        expect(line()).toBeNull()
    })

    it("msg-no-reply: steps alone are no reply; an open approval still waits", () => {
        const said = () => screen.queryByText(/without a reply/)
        const {unmount} = show({messages: [user(ASK), agent([read])]})
        expect(said()).not.toBeNull()
        unmount()
        show({
            messages: [
                user(ASK),
                agent([tool("Bash", "approval-requested", {approval: {id: "1"}})]),
            ],
        })
        expect(said()).toBeNull()
    })
})

describe("the timeline", () => {
    it("act-closed opens, and a run the reader watched folds it away at the end", () => {
        const live = [user(ASK), agent([reading])]
        const {rerender} = show({messages: live, run: RUNNING})
        fireEvent.click(line()!)
        expect(line()!.getAttribute("aria-expanded")).toBe("true")
        rerender(<Chat messages={[user(ASK), agent([read, text(ANSWER)])]} />)
        expect(line()!.getAttribute("aria-expanded")).toBe("false")
    })

    it("act-thoughts: the thought leaves the chat for the timeline when the answer is in", async () => {
        const thought = "First I read the changelog."
        show({messages: [user(ASK), agent([text(thought), read, text(ANSWER)])]})
        expect(answers.mock.calls.flat()).not.toContain(thought)
        expect(screen.getByText(ANSWER)).toBeTruthy()
        fireEvent.click(line()!)
        const steps = [...document.querySelectorAll("ol > li")]
        expect(steps[0].textContent).toBe("Thought")
        fireEvent.click(within(steps[0] as HTMLElement).getByRole("button", {name: "Thought"}))
        expect(steps[0].textContent).toContain(thought)
        expect(steps.map((step) => step.querySelectorAll(".ag-tl-dot").length)).toEqual([1, 1])
    })

    it("err-stopped: a run stopped before it wrote anything has nothing to rate or run again", () => {
        show({messages: [user(ASK), agent([read], {runStopped: true, turnId: "t1"})]})
        expect(within(lastSlot()).queryByRole("button", {name: "Good response"})).toBeNull()
        expect(within(lastSlot()).queryByRole("button", {name: "Run again"})).toBeNull()
    })

    it("err-stopped-partial: what a stopped run wrote can be rated", () => {
        show({messages: [user(ASK), agent([read, text(ANSWER)], {runStopped: true, turnId: "t1"})]})
        expect(within(lastSlot()).getByRole("button", {name: "Good response"})).toBeTruthy()
    })

    it("err-stopped-partial keeps the thoughts of a run that was cut short", () => {
        const thought = "First I read the changelog."
        show({messages: [user(ASK), agent([text(thought), read], {runStopped: true})]})
        expect(answers.mock.calls.flat()).toContain(thought)
    })
})

describe("a run you stopped", () => {
    const stopped = (parts: Part[]) => ({
        messages: [user(ASK), agent(parts, {runStopped: true, turnId: "t1"})],
    })
    const cut = tool("Grep", "output-error", {errorText: "aborted", input: {pattern: "v0.132"}})

    it("stop-steps: the title is one fact, and the step it cut off says so", () => {
        show(stopped([read, tool("Bash", "output-available", {input: {command: "ls"}}), cut]))
        expect(line()?.textContent).toBe("Stopped")
        fireEvent.click(line()!)
        const rows = Array.from(document.querySelectorAll("ol > li"), (row) => row.textContent)
        expect(rows.at(-1)).toMatch(/^Stopped while searching/)
    })

    it("stop-one: a stop that cut the only step is titled by it", () => {
        show(stopped([tool("Read", "input-available")]))
        expect(line()?.textContent).toMatch(/^Stopped while reading CHANGELOG\.md/)
    })

    it("stop-approval: a request the stop left unanswered is not a denial", () => {
        show(
            stopped([
                tool("Bash", "output-denied", {
                    approval: {id: "1", approved: false},
                    input: {command: "rm notes.md"},
                }),
            ]),
        )
        expect(line()?.textContent).toMatch(/^Stopped before you approved/)
        expect(line()?.textContent).not.toContain("denied")
    })

    it("err-stopped: kept thoughts are not an answer, so there is nothing to copy or rate", () => {
        show(stopped([text("First I read the changelog."), read]))
        expect(within(lastSlot()).queryByRole("button", {name: "Copy"})).toBeNull()
        expect(within(lastSlot()).queryByRole("button", {name: "Good response"})).toBeNull()
        expect(within(lastSlot()).queryByRole("button", {name: "Run again"})).toBeNull()
    })

    it("err-stopped-empty: nothing ran, so the turn is one line with no actions", () => {
        show(stopped([]))
        expect(line()).toBeNull()
        expect(lastSlot().textContent).toBe("Stopped before it started")
        expect(within(lastSlot()).queryByRole("button")).toBeNull()
    })

    it("stop-steps-open: the step it cut off says only that, not its error", () => {
        show(stopped([read, cut]))
        fireEvent.click(line()!)
        const rows = document.querySelectorAll<HTMLElement>("ol > li button[aria-expanded]")
        fireEvent.click(rows[rows.length - 1])
        expect(screen.getByText("You stopped the run before this step finished.")).toBeTruthy()
        expect(screen.queryByText("aborted")).toBeNull()
        expect(screen.queryByText("Note")).toBeNull()
    })

    it("stop-then-send: an older stopped turn offers no run again from it", () => {
        show({
            messages: [
                user(ASK),
                agent([read], {runStopped: true, turnId: "t1"}),
                user("Again", "u2"),
                agent([read, text(ANSWER)], {turnId: "t2"}, "a2"),
            ],
        })
        const rerun = within(slot()[1]).queryByRole("button", {name: "Run again", hidden: true})
        expect(rerun).toBeNull()
    })

    it("err-stopped-partial: no suggested replies under a stopped turn", () => {
        const offer = tool("suggest_replies", "output-available", {
            output: {replies: ["Post it"]},
        })
        show(stopped([read, text(ANSWER), offer]))
        expect(screen.queryByRole("button", {name: "Post it"})).toBeNull()
    })
})

describe("a run your message cut short", () => {
    const cutShort = (parts: Part[]) => ({
        messages: [
            user(ASK),
            agent(parts, {runInterrupted: true, turnId: "t1"}),
            user("Leave out the tests.", "u2"),
        ],
    })
    const cut = tool("Grep", "output-error", {errorText: "aborted", input: {pattern: "v0.132"}})
    const turn = () => slot()[1]

    it("st-partial: what it wrote stays to copy, with no rating and no Run again", () => {
        show(cutShort([read, text(ANSWER)]))
        expect(line()?.textContent).toBe("Interrupted")
        expect(within(turn()).getByRole("button", {name: "Copy", hidden: true})).toBeTruthy()
        expect(
            within(turn()).queryByRole("button", {name: "Good response", hidden: true}),
        ).toBeNull()
        expect(within(turn()).queryByRole("button", {name: "Run again", hidden: true})).toBeNull()
    })

    it("st-steps: the step it cut off says your message came in", () => {
        show(cutShort([read, cut]))
        expect(screen.queryByText(/without a reply/)).toBeNull()
        fireEvent.click(line()!)
        const rows = document.querySelectorAll<HTMLElement>("ol > li button[aria-expanded]")
        expect(rows[rows.length - 1].textContent).toMatch(/^Interrupted while searching/)
        fireEvent.click(rows[rows.length - 1])
        expect(screen.getByText("Your message came in before this step finished.")).toBeTruthy()
        expect(screen.queryByText("aborted")).toBeNull()
    })

    it("st-before: nothing ran, so the turn is one line with no actions", () => {
        show(cutShort([]))
        expect(turn().textContent).toBe("Interrupted before it answered")
        expect(within(turn()).queryByRole("button", {hidden: true})).toBeNull()
    })

    it("st-skipped: a request your message passed over is skipped, not denied", () => {
        const gate = tool("Bash", "output-denied", {
            approval: {id: "1", approved: false},
            input: {command: "rm notes.md"},
        })
        show(cutShort([read, gate]))
        fireEvent.click(line()!)
        const rows = document.querySelectorAll<HTMLElement>("ol > li button[aria-expanded]")
        const last = rows[rows.length - 1]
        expect(last.textContent).toMatch(/^You skipped/)
        fireEvent.click(last)
        expect(
            screen.getByText("You sent a message instead of answering. Nothing was done."),
        ).toBeTruthy()
    })

    it("st-sending: the turn says it stops for your message", () => {
        show({
            messages: [user(ASK), agent([text("First I read.", true)])],
            run: {kind: "stopping", forMessage: true},
        })
        expect(line()?.textContent).toBe("Stopping for your message")
        expect(lastSlot().textContent).toBe("")
    })

    it("rt-older: an older reply and your message name their actions as the board does", () => {
        show({
            messages: [
                user(ASK),
                agent([read, text(ANSWER)], {turnId: "t1"}),
                user("Again", "u2"),
                agent([read, text(ANSWER)], {turnId: "t2"}, "a2"),
            ],
        })
        fireEvent.click(within(slot()[1]).getByRole("button", {name: "Run again", hidden: true}))
        expect(onRewind).toHaveBeenCalledOnce()
        expect(
            within(slot()[0]).getByRole("button", {name: "Edit message", hidden: true}),
        ).toBeTruthy()
    })
})

describe("a turn with only one step", () => {
    const stepRow = () => document.querySelector<HTMLElement>("ol > li button[aria-expanded]")

    it("one-done: the step is the title, with no Worked", () => {
        show({messages: [user(ASK), agent([read, text(ANSWER)])]})
        expect(line()?.textContent).toContain("CHANGELOG.md")
        expect(line()?.textContent).not.toContain("Worked")
    })

    it("one-deny: a step you denied is the title", () => {
        show({
            messages: [
                user(ASK),
                agent([
                    tool("Bash", "output-denied", {approval: {id: "1", approved: false}}),
                    text(ANSWER),
                ]),
            ],
        })
        expect(line()?.textContent).toMatch(/^You denied/)
    })

    it("one-fail: a failed step is the title, in the line's own muted color", () => {
        show({
            messages: [
                user(ASK),
                agent([
                    tool("Read", "output-error", {errorText: "The file is empty."}),
                    text(ANSWER),
                ]),
            ],
        })
        expect(line()?.textContent).not.toContain("Worked")
        expect(line()?.textContent).toContain("CHANGELOG.md")
        expect(line()?.querySelector(".text-destructive")).toBeNull()
    })

    it("one-open: a started session's details name its fields, not its slug", () => {
        const start = tool("start_session", "output-available", {
            input: {agent: "octopus-fun-facts", name: "Octopus Fun Facts", text: "Share one fact."},
        })
        show({messages: [user(ASK), agent([start, text(ANSWER)])]})
        fireEvent.click(line()!)
        expect(screen.getByText("First message")).toBeTruthy()
        expect(screen.queryByText("Input")).toBeNull()
    })

    it("one-open: opening the title opens the step's details too", () => {
        show({messages: [user(ASK), agent([read, text(ANSWER)])]})
        fireEvent.click(line()!)
        expect(stepRow()?.getAttribute("aria-expanded")).toBe("true")
    })

    it("one-two: a second step brings back Worked and the timeline", () => {
        show({
            messages: [
                user(ASK),
                agent([read, tool("Write", "output-available", WRITTEN), text(ANSWER)]),
            ],
        })
        expect(line()?.textContent).toContain("Worked")
    })

    it("one-live: a running step keeps the running line", () => {
        show({messages: [user(ASK), agent([reading])], run: RUNNING})
        expect(line()?.textContent).not.toMatch(/^Read CHANGELOG/)
    })
})

describe("how a turn ends", () => {
    it("msg-no-reply says so", () => {
        const thought: Part = {type: "reasoning", text: "Let me see.", state: "done"}
        show({messages: [user(ASK), agent([thought])]})
        expect(screen.getByText(/without a reply/)).toBeTruthy()
    })

    it("err-older: every failed turn has one Run again, the same ↻ and words", () => {
        const failed = {runError: {message: "Rate limited.", code: RETRYABLE}}
        show({
            messages: [user(ASK), agent([], failed), user("Again", "u2"), agent([], failed, "a2")],
        })
        const retries = (at: number) =>
            within(slot()[at]).queryAllByRole("button", {name: "Run again", hidden: true})
        expect(retries(1)).toHaveLength(1)
        expect(retries(3)).toHaveLength(1)
        fireEvent.click(retries(3)[0])
        expect(onRewind).toHaveBeenCalledOnce()
    })

    it("err-viewer: a run that failed after its steps can be copied and rated", () => {
        const failed = {runError: {message: "No key.", code: RETRYABLE}, turnId: "t1"}
        show({messages: [user(ASK), agent([read], failed)]})
        expect(within(lastSlot()).getByRole("button", {name: "Good response"})).toBeTruthy()
        expect(within(lastSlot()).getByRole("button", {name: "Copy"})).toBeTruthy()
    })

    it("stop-lost: a run that failed before doing anything has nothing to copy or rate", () => {
        const failed = {runError: {message: "Lost.", code: RETRYABLE}, turnId: "t1"}
        show({messages: [user(ASK), agent([], failed)]})
        expect(within(lastSlot()).queryByRole("button", {name: "Good response"})).toBeNull()
        expect(within(lastSlot()).queryByRole("button", {name: "Copy"})).toBeNull()
    })

    it("ad-fail-partial: a failure after part of the answer is drawn as a line under it", () => {
        const failed = {runError: {message: "Overloaded.", code: RETRYABLE}, turnId: "t1"}
        show({messages: [user(ASK), agent([text(ANSWER)], failed)]})
        expect(screen.getByText("Overloaded.").hasAttribute("data-after-answer")).toBe(true)
    })

    it("sm-not-sent offers both ways out; sm-refused only the one that can help", () => {
        const onEdit = vi.fn()
        const failure = {
            what: "send" as const,
            reason: {text: "This agent was deleted.", brief: "This agent was deleted."},
            onEdit,
        }
        const outgoing = {id: "o", text: ASK, files: [], failure}
        const {rerender} = show({messages: [], outgoing: [outgoing]})
        expect(lastSlot().textContent).toContain("This agent was deleted.")
        expect(within(lastSlot()).queryByRole("button", {name: "Send again"})).toBeNull()
        fireEvent.click(within(lastSlot()).getByRole("button", {name: "Edit message"}))
        expect(onEdit).toHaveBeenCalled()
        const both = {...outgoing, failure: {...failure, onRetry: vi.fn()}}
        rerender(<Chat messages={[]} outgoing={[both]} />)
        expect(within(lastSlot()).getByRole("button", {name: "Send again"})).toBeTruthy()
    })

    it("sm-not-sent on a phone: the line has Retry, and the message's own actions have Edit", () => {
        const before = window.matchMedia
        stubWindow({touch: true, compact: true})
        const onEdit = vi.fn()
        const failure = {
            what: "send" as const,
            reason: {text: "No connection.", brief: "No connection"},
            onEdit,
            onRetry: vi.fn(),
        }
        show({messages: [], outgoing: [{id: "o", text: ASK, files: [], failure}]})
        expect(within(lastSlot()).getByRole("button", {name: "Retry"})).toBeTruthy()
        fireEvent.click(screen.getByRole("button", {name: "Message actions"}))
        fireEvent.click(screen.getByRole("menuitem", {name: "Edit message"}))
        expect(onEdit).toHaveBeenCalledOnce()
        window.matchMedia = before
    })

    it("sm-busy: a message not sent stays under the run that blocked it", () => {
        const failure = {
            what: "send" as const,
            reason: {text: "The chat is busy.", brief: "The chat is busy."},
        }
        show({
            messages: [user("Their question"), agent([read])],
            run: {kind: "running", elsewhere: true},
            outgoing: [{id: "o", text: ASK, files: [], failure}],
        })
        expect(lastSlot().textContent).toContain("Failed to send")
        const words = document.body.textContent ?? ""
        expect(words).not.toContain("another tab")
        expect(words.indexOf("Working")).toBeLessThan(words.indexOf(ASK))
    })

    it("offers a trace only in debug mode, and where the host can open one", () => {
        const messages = [user(ASK), agent([text(ANSWER)], {traceId: "trace-1"})]
        const {rerender} = show({messages})
        expect(screen.queryByRole("button", {name: "View trace"})).toBeNull()
        const traces = {open: vi.fn(), read: () => atom({isPending: false}), toolTimes: NO_TIMES}
        rerender(<Chat messages={messages} traces={traces} />)
        expect(screen.queryByRole("button", {name: "View trace"})).toBeNull()
        act(() => {
            store.set(activeUserIdAtom, "person")
            store.set(playgroundInspectorEnabledAtom, true)
        })
        fireEvent.click(screen.getByRole("button", {name: "View trace"}))
        expect(traces.open).toHaveBeenCalledExactlyOnceWith("trace-1")
    })

    it("a run that died with no answer waits for its trace, then says why", () => {
        const trace = atom<{isPending: boolean; error?: string}>({isPending: true})
        const traces = {open: vi.fn(), read: () => trace, toolTimes: NO_TIMES}
        const messages = [user(ASK), agent([read], {traceId: "trace-1"})]
        show({messages, traces})
        expect(screen.queryByText(/without a reply/)).toBeNull()

        act(() => store.set(trace, {isPending: false, error: "Quota exceeded"}))
        expect(screen.getByText("Quota exceeded")).toBeTruthy()
        expect(screen.queryByText(/without a reply/)).toBeNull()
    })

    it("reads the calls' times from every trace of the run, and only once it is opened", () => {
        const toolTimes = vi.fn((id: string) =>
            atom({[id === "trace-1" ? "read" : "list"]: id === "trace-1" ? 400 : 3100}),
        )
        const traces = {read: () => atom({isPending: false}), toolTimes}
        const call = (name: string, id: string) =>
            tool(name, "output-available", {toolCallId: id, input: {}})
        show({
            messages: [
                user(ASK),
                agent([call("Read", "read")], {traceId: "trace-1"}),
                agent([call("Bash", "list"), text(ANSWER)], {traceId: "trace-2"}, "a2"),
            ],
            traces,
        })
        expect(toolTimes).not.toHaveBeenCalled()
        fireEvent.click(line()!)
        expect(screen.getByText("0.4 s")).toBeTruthy()
        expect(screen.getByText("3.1 s")).toBeTruthy()
    })

    it("msg-suggested sends a reply once, under the last answer only", () => {
        const offer = tool("suggest_replies", "output-available", {
            output: {replies: ["Post it", "Make it shorter"]},
        })
        show({messages: [user(ASK), agent([text(ANSWER), offer])]})
        const reply = screen.getByRole("button", {name: "Post it"})
        fireEvent.click(reply)
        fireEvent.click(reply)
        expect(onReply).toHaveBeenCalledExactlyOnceWith("Post it")
    })

    it("puts the host's next steps over the replies, and repeats none of their titles", () => {
        const offer = tool("suggest_replies", "output-available", {
            output: {replies: ["connect a channel.", "Make it shorter"]},
        })
        NEXT_STEPS.titles = ["Connect a channel"]
        show({messages: [user(ASK), agent([text(ANSWER), offer])]})
        const reply = screen.getByRole("button", {name: "Make it shorter"})
        const steps = screen.getByRole("navigation")
        expect(steps.compareDocumentPosition(reply)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
        expect(screen.queryByRole("button", {name: "connect a channel."})).toBeNull()
    })

    it("msg-suggested closes without sending", () => {
        const offer = tool("suggest_replies", "output-available", {output: {replies: ["Post it"]}})
        show({messages: [user(ASK), agent([text(ANSWER), offer])]})
        fireEvent.click(screen.getByRole("button", {name: "Dismiss suggested replies"}))
        expect(onReply).not.toHaveBeenCalled()
    })
})

describe("the sessions a chat started", () => {
    const update = user("[Update from child session c2]", "u2", {
        childUpdate: {sessionId: "c2", turnId: "t1", status: "completed"},
    })
    const children: ChildSessionsView = {
        hasRow: (id) => id === "c2",
        startedBy: (parts) =>
            parts.length
                ? [
                      {
                          kind: "session",
                          key: "k",
                          sessionId: "c2",
                          title: "Check the links",
                          agent: "Docs",
                          state: {kind: "done"},
                          onOpen: vi.fn(),
                      },
                  ]
                : [],
    }

    it("ch-update names the session, and never shows the model's text", () => {
        show({messages: [user(ASK), agent([text(ANSWER)]), update]})
        expect(screen.getByRole("link", {name: "Email writer"}).getAttribute("href")).toBe("/s/c2")
        expect(screen.queryByText(/Update from child session/)).toBeNull()
    })

    it("ch-done: a session with a row needs no line for its update", () => {
        show({messages: [user(ASK), agent([text(ANSWER)]), update], children})
        expect(screen.getByRole("button", {name: /Check the links/})).toBeTruthy()
        expect(screen.queryByRole("link", {name: "Email writer"})).toBeNull()
    })
})

describe("the rows of started sessions sit where the agent started them", () => {
    const start = tool("start_session", "output-available")
    const children: ChildSessionsView = {
        hasRow: () => false,
        startedBy: (parts) =>
            parts.includes(start)
                ? [
                      {
                          kind: "session",
                          key: "start_session-output-available",
                          sessionId: "c3",
                          title: "Draft the notes",
                          agent: null,
                          state: {kind: "done"},
                          onOpen: vi.fn(),
                      },
                  ]
                : [],
    }
    const follows = (first: Node, then: Node) =>
        Boolean(first.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING)

    it("ch-mid: while it runs, a session shows under the text that started it", () => {
        show({
            messages: [user(ASK), agent([text("Starting a draft."), start, reading])],
            children,
            run: RUNNING,
        })
        const row = screen.getByRole("button", {name: /Draft the notes/})
        expect(follows(screen.getByText("Starting a draft."), row)).toBe(true)
    })

    it("ch-mid: once answered, the session shows under the answer, not under the run line", () => {
        show({
            messages: [user(ASK), agent([text("Starting a draft."), start, read, text(ANSWER)])],
            children,
        })
        const row = screen.getByRole("button", {name: /Draft the notes/})
        expect(follows(screen.getByText(ANSWER), row)).toBe(true)
    })

    it("ch-done: a row has one tooltip, the status, and no native title", () => {
        show({messages: [user(ASK), agent([read, text(ANSWER), start])], children})
        const row = screen.getByRole("button", {name: /Draft the notes/})
        expect(row.querySelector("[title]")).toBeNull()
    })

    it("ch-done: a session started after the text shows under it", () => {
        show({messages: [user(ASK), agent([read, text(ANSWER), start])], children})
        const row = screen.getByRole("button", {name: /Draft the notes/})
        expect(follows(screen.getByText(ANSWER), row)).toBe(true)
    })
})

describe("feature switches remove the feature", () => {
    const chat: UIMessage[] = [user(ASK), agent([text("A thought."), read, text(ANSWER)])]

    it("timeline: the run line is plain text", () => {
        show({messages: chat, features: {timeline: false}})
        expect(line()?.tagName).toBe("DIV")
        expect(document.querySelector("ol")).toBeNull()
        expect(screen.getByText(/^Worked/)).toBeTruthy()
    })

    it("thoughts: neither in the chat nor in the timeline", () => {
        show({messages: chat, features: {thoughts: false}})
        expect(document.body.textContent).not.toContain("A thought.")
    })

    it("metaLine: the slot stays, empty", () => {
        show({messages: chat, features: {metaLine: false}})
        expect(slot()).toHaveLength(2)
        expect(lastSlot().textContent).toBe("")
        expect(within(lastSlot()).queryAllByRole("button")).toEqual([])
    })

    it("quoteReply: an answer cannot be quoted", () => {
        const {rerender} = show({messages: chat})
        expect(document.querySelector("[data-quotable]")).not.toBeNull()
        rerender(<Chat messages={chat} features={{quoteReply: false}} />)
        expect(document.querySelector("[data-quotable]")).toBeNull()
    })

    it("changeCards: no card, and no count of files on the run line", () => {
        // Two steps: one step would be the run line's title, in place of the count.
        const wrote = [
            user(ASK),
            agent([read, tool("Write", "output-available", WRITTEN), text(ANSWER)]),
        ]
        const {rerender} = show({messages: wrote})
        expect(line()?.textContent).toContain("1 file")
        rerender(<Chat messages={wrote} features={{changeCards: false}} />)
        expect(line()?.textContent).not.toContain("1 file")
        expect(screen.queryByText("New file")).toBeNull()
    })

    it("floatingBar: no bar", () => {
        show({messages: chat, features: {floatingBar: false}, bar: true})
        expect(screen.getByTestId("bar").childElementCount).toBe(0)
    })
})

describe("streaming and history", () => {
    it("a new token draws no finished turn again", () => {
        // The run's last message opened after its tool result: two messages, one turn.
        const history = [user(ASK), agent([read]), agent([text(ANSWER)], {}, "a1b")]
        const next = (words: string) => [
            ...history,
            user("More", "u2"),
            agent([text(words, true)], {}, "a2"),
        ]
        const first = next("One")
        const {rerender} = show({messages: first, run: RUNNING})
        answers.mockClear()
        rerender(
            <Chat
                messages={[...first.slice(0, -1), agent([text("One two", true)], {}, "a2")]}
                run={RUNNING}
            />,
        )
        expect(answers.mock.calls.flat()).not.toContain(ANSWER)
        expect(answers.mock.calls.flat()).toContain("One two")
    })

    it("history does not move; a turn that joins it does", () => {
        const history = [user(ASK), agent([text(ANSWER)])]
        const {rerender} = show({messages: history})
        expect(document.querySelector(".ag-enter")).toBeNull()
        act(() => rerender(<Chat messages={[...history, user("More", "u2")]} run={RUNNING} />))
        expect(document.querySelector(".ag-enter")?.textContent).toContain("More")
    })
})
