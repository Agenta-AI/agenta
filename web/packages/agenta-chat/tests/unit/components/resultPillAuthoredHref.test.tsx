// @vitest-environment jsdom
/**
 * A saved change the answer names is a pill. With no agent id the pill has no "Open agent"
 * action, so its link falls back to the answer's own link, through the chat's link gate. That
 * fallback must see the href as the markdown wrote it: harden turns `//other.example/m/...` into
 * `/m/...`, which a host such as the builder page would otherwise open as its own agent.
 */
import {act, type ReactNode} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, describe, expect, it, vi} from "vitest"

// The receipt shows in place, so its actions can be read without a hover.
vi.mock("@agenta/ui/ui", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    Popover: ({children}: {children: ReactNode}) => <div>{children}</div>,
    PopoverTrigger: ({children}: {children: ReactNode}) => <div>{children}</div>,
    PopoverContent: ({children}: {children: ReactNode}) => <div>{children}</div>,
}))

const {ChangeResultRows} = await import("../../../src/components/ChangeResultRow")
const {ChatMarkdownLinkResolverProvider} = await import("../../../src/components/ChatMarkdown")
const {MentionElement, ResultMentionsProvider} =
    await import("../../../src/components/resultMentions")

;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const PATH = "/m/w/ws-1/p/project-1/agents/0190a8b2-0000-7000-8000-00000000bbbb"

/** A saved edit whose result names the agent but carries no id: the pill has no agent to open. */
const savedWithoutId = {
    type: "tool-edit_agent_config",
    toolCallId: "call-1",
    input: {
        agent: "Support triage",
        base_revision_id: "rev-4",
        operations: [
            {operation: "set", target: ["parameters", "agent", "llm", "model"], value: "x"},
        ],
    },
    approval: {id: "perm-call-1", approved: true},
    state: "output-available",
    output: {status: "committed", agent: {name: "Support triage"}, revision: {id: "rev-5"}},
}

const asked: string[] = []
const opened: string[] = []
/** A host like the builder page: it opens its own agent paths in place. */
const useHostResolver = () => ({
    renderCode: (_: string, fallback: ReactNode) => fallback,
    openLink: (href: string) => {
        asked.push(href)
        return href === PATH ? () => opened.push(href) : null
    },
})

let host: HTMLDivElement | null = null
afterEach(() => {
    host?.remove()
    host = null
    asked.length = 0
    opened.length = 0
})

const mount = async (authoredHref: string) => {
    host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => {
        root.render(
            <ChatMarkdownLinkResolverProvider value={useHostResolver}>
                <ResultMentionsProvider>
                    <ChangeResultRows parts={[savedWithoutId]} finished />
                    {/* The answer's link, as the mention plugin wraps it after harden. */}
                    <MentionElement
                        data-mention="call-1"
                        data-href={PATH}
                        data-authored-href={authoredHref}
                    >
                        Support triage
                    </MentionElement>
                </ResultMentionsProvider>
            </ChatMarkdownLinkResolverProvider>,
        )
    })
    await act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve))
    })
    return host
}

describe("an owned result pill with no agent id", () => {
    it("blocks the answer's link when the markdown named another host", async () => {
        const html = (await mount(`//other.example${PATH}`)).innerHTML
        expect(html).toContain('data-testid="change-result-pill"')
        expect(html).toContain("[blocked]")
        expect(html).not.toContain(`href="${PATH}"`)
        expect(html).not.toContain("data-authored-href")
        expect(asked).toEqual([])
        expect(opened).toEqual([])
    })

    it("keeps the answer's own agent path as the pill's link", async () => {
        const anchor = (await mount(PATH)).querySelector(`a[href="${PATH}"]`)
        expect(anchor).not.toBeNull()
        expect(asked).toContain(PATH)
        expect(
            anchor?.dispatchEvent(new MouseEvent("click", {bubbles: true, cancelable: true})),
        ).toBe(false)
        expect(opened).toEqual([PATH])
    })
})
