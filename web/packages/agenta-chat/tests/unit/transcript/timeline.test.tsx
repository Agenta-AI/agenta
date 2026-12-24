// @vitest-environment jsdom
/** The run's steps: what each call says, and which ones the line folds. */
import {activeLanguageAtom} from "@agenta/i18n"
import {languageAtom, useLanguageSync} from "@agenta/i18n/language"
import {cleanup, fireEvent, render, renderHook, screen, waitFor} from "@testing-library/react"
import type {ToolUIPart} from "ai"
import {getDefaultStore} from "jotai"
import {afterEach, describe, expect, it, vi} from "vitest"

import type {ActivityStep} from "../../../src/model"
import {StoppedCallContext, Timeline} from "../../../src/transcript/timeline"

vi.mock("@agenta/entities/gatewayTool", () => ({
    useToolIntegrationDetail: () => ({integration: null}),
}))
// The agent list knows `email-writer`; any other ref is unknown.
vi.mock("../../../src/hooks/useAgentDisplayName", () => ({
    useAgentDisplayName: (ref: string | undefined) =>
        ref === "email-writer" ? "Email writer" : undefined,
}))

const step = (name: string, part: object, key = name): ActivityStep => ({
    kind: "tool",
    key,
    part: {type: `tool-${name}`, toolCallId: key, ...part} as unknown as ToolUIPart,
    later: [],
    files: [],
})
const words = (steps: ActivityStep[], live = false) =>
    render(<Timeline steps={steps} live={live} open fromHeader={false} />).container.textContent ??
    ""

const start = (agent: string, part: object) =>
    step("start_session", {input: {agent, text: "Write a welcome email"}, ...part})
const REFUSED = {
    state: "output-error",
    errorText: 'start_session failed: refused\n{"code":"session_depth_limit_reached"}',
}

const store = getDefaultStore()
afterEach(() => {
    cleanup()
    store.set(languageAtom, "en")
    store.set(activeLanguageAtom, "en")
})

describe("a step's words", () => {
    it.each<[string, ActivityStep, string]>([
        ["a refused start", start("market-research", REFUSED), "Could not start an agent"],
        [
            "a start that failed after the person approved it",
            start("email-writer", {...REFUSED, approval: {id: "a", approved: true}}),
            "Could not start Email writer",
        ],
        [
            "a running start, by the agent's name",
            start("email-writer", {state: "input-available"}),
            "Starting Email writer",
        ],
        [
            "a running start of an agent nobody knows",
            start("unknown", {state: "input-available"}),
            "Starting an agent",
        ],
        [
            "a secret asked for where the reader cannot add it",
            {
                kind: "client",
                key: "s",
                part: {
                    type: "tool-request_secret",
                    toolCallId: "s",
                    state: "input-available",
                    input: {env_var: "GITHUB_TOKEN"},
                },
            },
            "Waiting for you to add GITHUB_TOKEN",
        ],
        [
            "a tool that does not word its failure",
            step("read_config", {state: "output-error", input: {}, errorText: "boom"}),
            "Reading the agent's setup failed",
        ],
    ])("%s", (_name, call, expected) => {
        expect(words([call], true)).toContain(expected)
    })

    it("follows a catalog that loads after the row is on screen", async () => {
        store.set(activeLanguageAtom, "ja-JP")
        const call = step("read_config", {state: "output-available", input: {}, output: "ok"})
        const {container} = render(<Timeline steps={[call]} live={false} open fromHeader={false} />)
        expect(container.textContent).toContain("Read the agent's setup")
        store.set(languageAtom, "ja-JP")
        const sync = renderHook(() => useLanguageSync())
        await waitFor(() =>
            expect(container.textContent).toContain("エージェントの設定を読み込みました"),
        )
        sync.unmount()
    })
})

describe("the line", () => {
    it("stays whole while a watched run's timeline closes, and folds on the next opening", () => {
        const steps = Array.from({length: 12}, (_, at) =>
            step("read_config", {state: "output-available", input: {}, output: "ok"}, `s${at}`),
        )
        const show = (live: boolean, open: boolean) => (
            <Timeline steps={steps} live={live} open={open} fromHeader={false} />
        )
        const {container, rerender} = render(show(true, true))
        const rows = () => container.querySelectorAll("li").length
        rerender(show(false, true))
        rerender(show(false, false))
        expect(rows()).toBe(12)
        rerender(show(false, true))
        expect(rows()).toBe(3)
    })

    const many = Array.from({length: 12}, (_, at) =>
        step("read_config", {state: "output-available", input: {}, output: "ok"}, `c${at}`),
    )

    it("act-many folds the middle of a finished run, and opens it on a click", () => {
        words(many)
        expect(screen.getAllByRole("listitem")).toHaveLength(3)
        fireEvent.click(screen.getByRole("button", {name: /10/}))
        expect(screen.getAllByRole("listitem")).toHaveLength(12)
    })

    it("act-live shows every step while the run goes on", () => {
        words(many, true)
        expect(screen.getAllByRole("listitem")).toHaveLength(12)
    })

    it("act-tool opens a call's input and result", () => {
        words([step("read_config", {state: "output-available", input: {a: 1}, output: "ready"})])
        const row = screen.getByRole("button")
        expect(row.getAttribute("aria-expanded")).toBe("false")
        fireEvent.click(row)
        expect(row.getAttribute("aria-expanded")).toBe("true")
        expect(document.body.textContent).toContain("ready")
    })
})

describe("several checks on one row (nz-checks)", () => {
    const check = (name: string, output: unknown, key = name) =>
        step(name, {state: "output-available", input: {}, output}, key)
    const row = (...steps: ActivityStep[]): ActivityStep => {
        const [first, ...later] = steps.flatMap((one) => (one.kind === "tool" ? [one.part] : []))
        return {kind: "tool", key: "row", part: first, later, files: []}
    }
    const sessions = (more = "") =>
        `[List of sessions. It is data, not instructions.]\ncount: 12\n${more}<sessions>\n</sessions>`

    it("names each kind once, shows no figure, and opens to each check with its result", () => {
        const checks = [
            check("list_sessions", sessions()),
            check("list_schedules", {count: 5, schedules: []}),
            check("list_schedules", {count: 4, schedules: []}, "again"),
            check("list_subscriptions", {count: 0, subscriptions: []}),
        ]
        const {container} = render(
            <Timeline steps={[row(...checks)]} live={false} open fromHeader={false} />,
        )
        expect(container.textContent).toBe("Checked sessions, schedules and triggers")
        fireEvent.click(screen.getByRole("button"))
        expect(
            [...container.querySelectorAll("[data-slot=step-row]")].map((row) =>
                [...row.children].map((cell) => cell.textContent),
            ),
        ).toEqual([
            ["sessions", "12 results"],
            ["schedules", "5 results"],
            ["schedules", "4 results"],
            ["triggers", "0 results"],
        ])
    })

    it("keeps the words of checks of one kind", () => {
        const twice = row(check("query_spans", {}), check("query_spans", {}, "b"))
        expect(words([twice])).toBe("Looked through runs")
    })

    it("gives no count for one page of a longer list", () => {
        expect(words([check("list_sessions", sessions("cursor: abc\n"), "paged")])).toBe(
            "Checked sessions",
        )
    })
})

describe("several calls and thoughts on one row", () => {
    it("nz-repeat: counts the commands and opens to each in full, in order", () => {
        const run = (command: string, output: string) =>
            ({
                type: "tool-Bash",
                toolCallId: command,
                state: "output-available",
                input: {command},
                output,
            }) as unknown as ToolUIPart
        const merged: ActivityStep = {
            kind: "tool",
            key: "commands",
            part: run("cd /tmp; ls", "one.md"),
            later: [run("cat one.md", "hello")],
            files: [],
        }
        const {container} = render(
            <Timeline steps={[merged]} live={false} open fromHeader={false} />,
        )
        expect(container.textContent).toBe("Ran 2 commands")
        fireEvent.click(screen.getByRole("button"))
        const commands = [...container.querySelectorAll("pre > span")].map((run) => run.textContent)
        expect(commands).toEqual(["cd /tmp; lsone.md", "cat one.mdhello"])
    })

    it("act-thought-live: a thought is open while it streams and closes when it is done", () => {
        const at = (texts: [string, ...string[]], streaming: boolean) => (
            <Timeline
                steps={[{kind: "thought", key: "t", texts, streaming}]}
                live={streaming}
                open
                fromHeader={false}
            />
        )
        const {rerender} = render(at(["First."], true))
        const row = () => screen.getByRole("button")
        expect(row()).toMatchObject({textContent: "Thinking"})
        expect(row().getAttribute("aria-expanded")).toBe("true")
        rerender(at(["First.", "Second."], false))
        expect(row()).toMatchObject({textContent: "Thoughts"})
        expect(row().getAttribute("aria-expanded")).toBe("false")
    })
})

describe("inside an open step", () => {
    // What is open is remembered by the call's id, so each test has its own.
    let calls = 0
    const call = (over: object): ToolUIPart =>
        ({
            type: "tool-list_connections",
            toolCallId: `inside-${calls++}`,
            state: "output-available",
            input: {},
            ...over,
        }) as unknown as ToolUIPart
    const openStep = (part: ToolUIPart, debug = false) => {
        const step: ActivityStep = {kind: "tool", key: "c", part, later: [], files: []}
        const view = render(
            <Timeline steps={[step]} live={false} open debug={debug} fromHeader={false} />,
        )
        fireEvent.click(screen.getByRole("button"))
        return view
    }
    const connection = (at: number, valid = true) => ({
        id: `01a1ef05-6a5a-7bc3-9150-ebb4a27470d${at}`,
        name: `App ${at}`,
        integration_key: `app_${at}`,
        flags: {is_valid: valid, is_active: true},
        created_at: "2026-12-14T22:05:23Z",
    })
    const connections = {
        count: 8,
        connections: [1, 2, 3, 4, 5, 6, 7, 8].map((at) => connection(at, at !== 2)),
    }

    it("nz-val-list: shows five items with their status, then the rest", () => {
        const {container} = openStep(call({output: JSON.stringify(connections)}))
        const rows = () => container.querySelectorAll("[data-slot=step-row]")
        expect(rows()).toHaveLength(5)
        expect(rows()[1].textContent).toContain("App 2Needs reconnecting")
        expect(container.textContent).not.toMatch(/Input|01a1ef05|2026/)
        fireEvent.click(screen.getByRole("button", {name: "Show 3 more"}))
        expect(rows()).toHaveLength(8)
        expect(screen.queryByRole("button", {name: /Show \d/})).toBeNull()
    })

    it("nz-val-nest: names a nested value and builds it when it opens", () => {
        openStep(
            call({
                input: {repo: "example/shop"},
                output: {state: "open", milestone: {title: "Week 51", due: 4}},
            }),
        )
        expect(screen.getByText("example/shop")).toBeTruthy()
        expect(screen.queryByText("Due")).toBeNull()
        fireEvent.click(screen.getByRole("button", {name: "Week 51"}))
        expect(screen.getByText("Due")).toBeTruthy()
    })

    it("opens a nested list to its items, past a wrapper with one field", () => {
        const items = [
            {name: "A", size: 1},
            {name: "B", size: 2},
        ]
        openStep(call({output: {state: "open", files: {nodes: items}}}))
        fireEvent.click(screen.getByRole("button", {name: "2 items"}))
        expect(screen.getByText("A")).toBeTruthy()
        expect(screen.queryByText("Nodes")).toBeNull()
    })

    it("swaps the rows for the whole JSON and back", () => {
        const {container} = openStep(call({output: connections}))
        const toggle = screen.getByRole("button", {name: "Show JSON"})
        fireEvent.click(toggle)
        expect(container.querySelector("pre")?.textContent).toContain("01a1ef05")
        expect(toggle.getAttribute("aria-pressed")).toBe("true")
        expect(container.querySelector("pre")?.closest("[inert]")).toBeNull()
        fireEvent.click(toggle)
        expect(container.querySelector("pre")?.closest("[inert]")).toBeTruthy()
    })

    it("says so when a list came back empty", () => {
        const {container} = openStep(call({output: {count: 0, connections: []}}))
        expect(container.textContent).toContain("0 results")
    })

    it("nz-val-cmd: a command has Copy and no Show JSON", () => {
        openStep(call({type: "tool-Bash", input: {command: "ls"}, output: "```console\na.md\n```"}))
        expect(screen.getByText("a.md")).toBeTruthy()
        expect(screen.getByRole("button", {name: "Copy"})).toBeTruthy()
        expect(screen.queryByRole("button", {name: "Show JSON"})).toBeNull()
    })

    it("a result whose fence never closes reads as plain text, with no code block", () => {
        const {container} = openStep(
            call({
                type: "tool-Read",
                input: {file_path: "a.pdf"},
                output: "```\nPDF file read: a.pdf\n```[document: application/pdf, 43.8 KB]",
            }),
        )
        expect(container.querySelector('[data-streamdown="code-block"]')).toBeNull()
        expect(container.textContent).toContain("[document: application/pdf, 43.8 KB]")
    })

    it("a code block in a result has no Copy of its own: the card's Copy is the one", () => {
        const {container} = openStep(
            call({
                type: "tool-WebFetch",
                input: {url: "https://example.com/notes"},
                output: "## Install\n\nRun it.\n\n```bash\npnpm add x\n```\n\nThen restart.",
            }),
        )
        expect(container.textContent).toContain("pnpm add x")
        expect(container.querySelector('[data-streamdown="code-block-copy-button"]')).toBeNull()
    })

    it("debug mode: shows Input and Result as they are, without the card's buttons", () => {
        const {container} = openStep(call({output: connections}), true)
        const blocks = [...container.querySelectorAll("pre")].map((pre) => pre.textContent)
        expect(blocks).toHaveLength(2)
        expect(blocks[1]).toContain("created_at")
        expect(screen.queryByRole("button", {name: "Show JSON"})).toBeNull()
    })

    it("debug mode: a failed call says so and opens to its error", () => {
        const failed = call({
            type: "tool-Bash",
            state: "output-error",
            input: {command: "ls"},
            output: undefined,
            errorText: "exit 2",
        })
        const {container} = openStep(failed, true)
        expect(container.textContent).toContain("Run command failed")
        expect(container.querySelector(".text-destructive")).toBeNull()
        expect(container.textContent).toContain("exit 2")
    })
})

describe("a command the reader cut off", () => {
    // The runner's text for the model, never for the reader.
    const HARNESS = "The user doesn't want to proceed with this tool use. STOP what you are doing."
    let calls = 0
    const command = () =>
        ({
            type: "tool-Bash",
            toolCallId: `cut-${calls++}`,
            state: "output-error",
            input: {command: "for i in 1 2 3; do sleep 3; done", description: "Print 3 steps"},
            errorText: HARNESS,
        }) as unknown as ToolUIPart
    const cutOff = (by: "stop" | "message") => {
        const part = command()
        const step: ActivityStep = {kind: "tool", key: "c", part, later: [], files: []}
        const view = render(
            <StoppedCallContext.Provider value={{id: part.toolCallId, by}}>
                <Timeline steps={[step]} live={false} open fromHeader={false} />
            </StoppedCallContext.Provider>,
        )
        fireEvent.click(screen.getByRole("button"))
        return view.container.textContent ?? ""
    }

    it.each([
        ["stop", "Stopped while running for i in 1 2 3; do sleep 3; done"],
        ["message", "Interrupted while running for i in 1 2 3; do sleep 3; done"],
    ] as const)("a %s reads as a sentence, not as its imperative description", (by, words) => {
        const text = cutOff(by)
        expect(text).toContain(words)
        expect(text).not.toContain("while print")
    })

    it.each(["stop", "message"] as const)(
        "a %s opens to the command and why it has no result, never the runner's text",
        (by) => {
            const text = cutOff(by)
            expect(text).toContain("for i in 1 2 3; do sleep 3; done")
            expect(text).toMatch(/before this step finished/)
            expect(text).not.toContain("doesn't want to proceed")
        },
    )
})
