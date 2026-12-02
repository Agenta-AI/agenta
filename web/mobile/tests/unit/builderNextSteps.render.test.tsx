// @vitest-environment jsdom
/**
 * The next steps block under a builder turn (design D7): the turn's last successful
 * `suggest_next_steps` result, "Test it" first, "Open agent" second with its caret, then the
 * builder's steps; nothing outside a builder chat or for a refused call.
 */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {
    NextStepsContext,
    nextStepPageHref,
    readNextSteps,
    type NextStepsActions,
} from "../../src/features/builder-page/nextSteps"
import {NextStepsBlock} from "../../src/features/builder-page/NextStepsBlock"

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

const AGENT = {id: "agent-1", name: "Email Summary", slug: "email-summary"}

const call = (output: unknown, state = "output-available", toolName = "suggest_next_steps") => ({
    type: `tool-${toolName}`,
    toolCallId: `call-${Math.random()}`,
    state,
    input: {},
    output,
})

describe("readNextSteps", () => {
    it("reads the agent and the steps in the builder's order", () => {
        const steps = [
            {kind: "share_access", detail: "Let your team see its reviews"},
            {kind: "connect_channel", detail: "Get the summary in Slack"},
        ]
        const part = call({agent: AGENT, steps})
        expect(readNextSteps([part])).toEqual({
            agent: {id: "agent-1", name: "Email Summary"},
            steps,
            callId: part.toolCallId,
        })
    })

    it("reads a result given as JSON text", () => {
        const output = JSON.stringify({agent: AGENT, steps: []})
        expect(readNextSteps([call(output)])?.agent.id).toBe("agent-1")
    })

    it("shows nothing for a refused or denied call", () => {
        expect(readNextSteps([call({error: {code: "agent_not_found"}})])).toBeNull()
        expect(readNextSteps([call(undefined, "output-denied")])).toBeNull()
        expect(readNextSteps([call(undefined, "output-error")])).toBeNull()
        expect(readNextSteps([{type: "text", text: "Done."}])).toBeNull()
    })

    it("leaves out a step of an unknown kind", () => {
        const steps = [
            {kind: "invent_a_kind", detail: "No"},
            {kind: "connect_app", detail: "Read your calendar"},
        ]
        expect(readNextSteps([call({agent: AGENT, steps})])?.steps).toEqual([
            {kind: "connect_app", detail: "Read your calendar"},
        ])
    })

    it("uses the turn's last successful call", () => {
        const first = call({agent: {id: "agent-0", name: "Old"}, steps: []})
        const last = call({agent: AGENT, steps: []})
        const refused = call({error: {code: "file_too_large"}})
        expect(readNextSteps([first, last, refused])?.agent.id).toBe("agent-1")
    })

    it("reads the call under the name Claude gives it", () => {
        const part = call({agent: AGENT, steps: []}, "output-available", "x")
        Object.assign(part, {
            type: "dynamic-tool",
            toolName: "mcp__agenta-tools__suggest_next_steps",
        })
        expect(readNextSteps([part])?.agent.id).toBe("agent-1")
    })
})

const actions = (): NextStepsActions => ({
    testIt: vi.fn(),
    openAgent: vi.fn(),
    openAgentInNewTab: vi.fn(),
    openStep: vi.fn(),
})

const renderBlock = (parts: unknown[], value: NextStepsActions | null) =>
    render(
        <NextStepsContext.Provider value={value}>
            <NextStepsBlock parts={parts} chatId="chat-1" />
        </NextStepsContext.Provider>,
    )

describe("NextStepsBlock", () => {
    const parts = [
        call({
            agent: AGENT,
            steps: [{kind: "connect_channel", detail: "Get the summary in Slack"}],
        }),
    ]

    it("lists Test it, Open agent, then the builder's rows", () => {
        renderBlock(parts, actions())
        const block = screen.getByTestId("next-steps")
        expect(block.textContent).toContain("Next steps")
        const rows = Array.from(block.querySelectorAll("[data-testid^='next-step-']")).map((row) =>
            row.getAttribute("data-testid"),
        )
        expect(rows).toEqual([
            "next-step-test",
            "next-step-open-agent",
            "next-step-open-agent-menu",
            "next-step-connect_channel",
        ])
        expect(screen.getByTestId("next-step-test").textContent).toContain(
            "Opens a new session of Email Summary beside this chat",
        )
        expect(screen.getByTestId("next-step-connect_channel").textContent).toContain(
            "Get the summary in Slack",
        )
    })

    it("runs each row's action for the block's agent", () => {
        const value = actions()
        renderBlock(parts, value)
        fireEvent.click(screen.getByTestId("next-step-test"))
        fireEvent.click(screen.getByTestId("next-step-open-agent"))
        fireEvent.click(screen.getByTestId("next-step-connect_channel"))
        const agent = {id: "agent-1", name: "Email Summary"}
        expect(value.testIt).toHaveBeenCalledWith(agent)
        expect(value.openAgent).toHaveBeenCalledWith(agent)
        expect(value.openStep).toHaveBeenCalledWith(agent, "connect_channel")
    })

    it("closes, and stays closed for that call in that chat after a reload", () => {
        const first = renderBlock(parts, actions())
        const close = screen.getByRole("button", {name: "Close"})
        fireEvent.click(close)
        expect(screen.queryByTestId("next-steps")).toBeNull()
        first.unmount()
        renderBlock(parts, actions())
        expect(screen.queryByTestId("next-steps")).toBeNull()
        cleanup()
        // Another call in the same chat still shows its block.
        renderBlock([call({agent: AGENT, steps: []})], actions())
        expect(screen.getByTestId("next-steps")).toBeTruthy()
    })

    it("shows nothing outside a builder chat", () => {
        renderBlock(parts, null)
        expect(screen.queryByTestId("next-steps")).toBeNull()
    })

    it("shows nothing for a refused call", () => {
        renderBlock([call({error: {code: "agent_not_allowed"}})], actions())
        expect(screen.queryByTestId("next-steps")).toBeNull()
    })
})

describe("nextStepPageHref", () => {
    it("opens the agent page of each step from the Builder panel", () => {
        const base = "/w/w1/p/p1"
        expect(nextStepPageHref(base, "a1", "connect_channel")).toBe(
            "/w/w1/p/p1/agents/a1?view=channels",
        )
        expect(nextStepPageHref(base, "a1", "share_access")).toBe(
            "/w/w1/p/p1/agents/a1?view=configuration&tab=access",
        )
        expect(nextStepPageHref(base, "a1", "connect_app")).toBe(
            "/w/w1/p/p1/agents/a1?view=configuration&tab=agent",
        )
    })
})
