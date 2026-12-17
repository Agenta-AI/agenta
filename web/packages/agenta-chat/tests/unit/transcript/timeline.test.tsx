// @vitest-environment jsdom
/** The run's steps: what each call says, and which ones the line folds. */
import {activeLanguageAtom} from "@agenta/i18n"
import {languageAtom, useLanguageSync} from "@agenta/i18n/language"
import {cleanup, fireEvent, render, renderHook, screen, waitFor} from "@testing-library/react"
import type {ToolUIPart} from "ai"
import {getDefaultStore} from "jotai"
import {afterEach, describe, expect, it, vi} from "vitest"

import type {ActivityStep} from "../../../src/model"
import {Timeline} from "../../../src/transcript/timeline"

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
        ["a refused start", start("market-research", REFUSED), "Could not start a session"],
        [
            "a start that failed after the person approved it",
            start("email-writer", {...REFUSED, approval: {id: "a", approved: true}}),
            "Could not start a session",
        ],
        [
            "a running start, by the agent's name",
            start("email-writer", {state: "input-available"}),
            "Starting a session of Email writer",
        ],
        [
            "a running start of an agent nobody knows",
            start("unknown", {state: "input-available"}),
            "Starting a session of an agent",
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
            "the agent's setup",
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
