// @vitest-environment jsdom
/**
 * The divider as it is drawn: "About" and the agent's name, the time apart from it, and a
 * "No agent" group that never borrows the chat's name.
 */
import {act} from "react"

import type {UIMessage} from "ai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

import {withContextLine, type PageContext} from "@/features/builder/pageContext"
import {sentContextDivider} from "@/features/builder/SentContextDivider"

const AT = new Date(2026, 11, 15, 1, 41).getTime()

const sent = (id: string, context: PageContext | null, words: string): UIMessage => ({
    id,
    role: "user",
    parts: [{type: "text", text: context ? withContextLine(context, words) : words}],
    metadata: {display_content: words, createdAt: AT},
})

const agent = (name: string): PageContext => ({
    subject: {kind: "agent", id: "a1", name},
    agent: {id: "a1", name},
    has_unsaved_draft: false,
})

describe("the builder chat divider", () => {
    let root: Root
    let host: HTMLDivElement
    beforeEach(() => {
        host = document.createElement("div")
        document.body.append(host)
        root = createRoot(host)
    })
    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })
    const draw = (message: UIMessage, earlier: UIMessage[]) =>
        act(() => root.render(<>{sentContextDivider(message, earlier, null)}</>))
    const divider = () => host.querySelector<HTMLElement>("[data-testid=builder-context-divider]")

    it("names the agent after About, with the time apart from it", () => {
        draw(sent("m1", agent("Bug Triager"), "run a test"), [])
        expect(divider()?.querySelector("[data-part=name]")?.textContent).toBe("About Bug Triager")
        expect(divider()?.querySelector("b")?.textContent).toBe("Bug Triager")
        expect(divider()?.querySelector("[data-part=at]")?.textContent).not.toBe("")
        expect(divider()?.getAttribute("aria-label")).toContain("Bug Triager")
    })

    it("calls an agent that has no name yet Untitled agent, never a bare About", () => {
        draw(sent("m1", agent(""), "run a test"), [])
        expect(divider()?.querySelector("[data-part=name]")?.textContent).toBe(
            "About Untitled agent",
        )
    })

    it("calls a group sent with the chip removed No agent, with no mark", () => {
        const first = sent("m1", agent("Bug Triager"), "run a test")
        draw(sent("m2", null, "which agents did I change?"), [first])
        expect(divider()?.querySelector("[data-part=name]")?.textContent).toBe("No agent")
        expect(divider()?.querySelector("[data-slot=icon-tile]")).toBeNull()
    })
})
