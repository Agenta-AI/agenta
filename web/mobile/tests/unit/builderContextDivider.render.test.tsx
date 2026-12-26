// @vitest-environment jsdom
/**
 * The divider as it is drawn: "About", the agent's name and the time in one line, and a
 * "No agent" group that never borrows the chat's name.
 */
import {act} from "react"

import type {UIMessage} from "ai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

import {withContextLine, type PageContext} from "@/features/builder/pageContext"
import {sentContextDivider} from "@/features/builder/SentContextDivider"

// Today: an older day shows its date.
const AT = new Date().setHours(1, 41, 0, 0)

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

    it("names the agent after About, then the time", () => {
        draw(sent("m1", agent("Bug Triager"), "run a test"), [])
        expect(divider()?.querySelector("[data-part=name]")?.textContent).toMatch(
            /^About Bug Triager · .*41/,
        )
        expect(divider()?.querySelector("b")?.textContent).toBe("Bug Triager")
        expect(divider()?.getAttribute("aria-label")).toMatch(/^About Bug Triager · /)
    })

    it("calls an agent that has no name yet Untitled agent, never a bare About", () => {
        draw(sent("m1", agent(""), "run a test"), [])
        expect(divider()?.querySelector("[data-part=name]")?.textContent).toMatch(
            /^About Untitled agent · /,
        )
    })

    it("calls a group sent with the chip removed No agent", () => {
        const first = sent("m1", agent("Bug Triager"), "run a test")
        draw(sent("m2", null, "which agents did I change?"), [first])
        expect(divider()?.querySelector("[data-part=name]")?.textContent).toMatch(/^No agent · /)
    })
})
