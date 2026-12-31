// @vitest-environment jsdom
/**
 * The shared chat renderer's anchor: a path opens the file, a web link still opens a tab (#6659),
 * a target that names a host is refused rather than followed (#6666), and a link the host shows
 * itself opens in place on a plain click. Both apps render through `ChatMarkdown`, so these are
 * asserted once, here, rather than per host.
 */
import {act, createElement, type ReactNode} from "react"

import {createRoot} from "react-dom/client"
import {renderToStaticMarkup} from "react-dom/server"
import {afterEach, describe, expect, it, vi} from "vitest"

import ChatMarkdown, {
    ChatMarkdownLinkResolverProvider,
    chatMarkdownComponents,
    type ChatMarkdownLinkResolver,
} from "../../src/components/ChatMarkdown"
import {
    MENTION_TAG,
    MentionElement,
    rehypeResultMentions,
} from "../../src/transcript/changes/resultMentions"

const resolved: string[] = []

/** Only the resolution is stubbed; the gate helpers in `@agenta/entity-ui/drive` stay real. */
const useResolver = () => ({
    renderCode: (text: string, fallback: ReactNode) => {
        resolved.push(text)
        return createElement("span", {"data-drive-path": text}, fallback)
    },
})

const renderLink = (href: string): string => {
    const Anchor = chatMarkdownComponents.a
    if (!Anchor) throw new Error("no anchor renderer")
    return renderToStaticMarkup(
        createElement(
            ChatMarkdownLinkResolverProvider,
            {value: useResolver},
            createElement(Anchor, {href, children: "report.md"} as never),
        ),
    )
}

describe("chat markdown links", () => {
    it("sends a sandbox path to the drive resolver instead of navigating to it", () => {
        const html = renderLink("/agent-files/report.md")
        expect(resolved).toContain("/agent-files/report.md")
        expect(html).not.toContain("<a")
        expect(html).toContain("report.md")
    })

    it("decodes a percent-encoded name before resolving it", () => {
        renderLink("/agent-files/my%20report.md")
        expect(resolved).toContain("/agent-files/my report.md")
    })

    it("still opens an ordinary web link in a new tab, with the opener severed", () => {
        const html = renderLink("https://example.com/report.md")
        expect(html).toContain('href="https://example.com/report.md"')
        expect(html).toContain('target="_blank"')
        expect(html).toContain('rel="noopener noreferrer"')
    })

    it("refuses a target that names a host instead of a path (#6666)", () => {
        // Every spelling of a host that can reach the anchor.
        const targets = [
            "//evil.com/x",
            "..//evil.com/x",
            "a/..//evil.com/x",
            "//EVIL.com/x",
            "%2F%2Fevil.com",
            "%2f%2fevil.com",
            "\\\\evil.com",
            "/\\evil.com",
            "  //evil.com/x",
        ]
        for (const target of targets) {
            const before = resolved.length
            const html = renderLink(target)
            expect(html, target).not.toContain("<a")
            expect(html, target).toContain("[blocked]")
            // It never reaches the drive resolver either, so no file read is attempted for it.
            expect(resolved.length, target).toBe(before)
        }
    })

    it("keeps the file link the platform prompt prescribes working", () => {
        // `resolved` accumulates across the whole file, so read only what this render added.
        const before = resolved.length
        const html = renderLink("/agent-files/report.md")
        expect(html).not.toContain("[blocked]")
        expect(resolved.slice(before)).toEqual(["/agent-files/report.md"])
    })

    it("keeps a web link whose own path has a double slash", () => {
        const html = renderLink("https://example.com//deep/report.md")
        expect(html).toContain('href="https://example.com//deep/report.md"')
        expect(html).not.toContain("[blocked]")
    })
})
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

describe("chat markdown links the host opens in place", () => {
    const AGENT_URL = "https://app.example.com/m/w/ws-1/p/project-1/agents/agent-1"
    const AGENT_PATH = "/m/w/ws-1/p/project-1/agents/agent-1"
    const opened: string[] = []
    const asked: string[] = []
    const codes: string[] = []
    /** The host claims the agent link in both spellings; every other link stays the browser's. */
    const useHostResolver = (): ChatMarkdownLinkResolver => ({
        renderCode: (text, fallback) => {
            codes.push(text)
            return fallback
        },
        openLink: (href) => {
            asked.push(href)
            return href === AGENT_URL || href === AGENT_PATH ? () => opened.push(href) : null
        },
    })

    let host: HTMLDivElement | null = null
    afterEach(() => {
        host?.remove()
        host = null
        opened.length = 0
        asked.length = 0
        codes.length = 0
    })

    const mount = (href: string): HTMLDivElement => {
        const Anchor = chatMarkdownComponents.a
        if (!Anchor) throw new Error("no anchor renderer")
        host = document.createElement("div")
        document.body.append(host)
        const root = createRoot(host)
        act(() =>
            root.render(
                createElement(
                    ChatMarkdownLinkResolverProvider,
                    {value: useHostResolver},
                    createElement(Anchor, {href, children: "My Agent"} as never),
                ),
            ),
        )
        return host
    }

    /** Dispatches a click like a browser does and reports whether the page cancelled it. */
    const click = (anchor: Element, init: MouseEventInit = {}) =>
        !anchor.dispatchEvent(
            new MouseEvent("click", {bubbles: true, cancelable: true, button: 0, ...init}),
        )

    it("opens a claimed web link in place on a plain click, and keeps it a real link", () => {
        const anchor = mount(AGENT_URL).querySelector("a")
        expect(anchor?.getAttribute("href")).toBe(AGENT_URL)
        // Still a new-tab link for the browser's own gestures (Copy link, Open in new tab).
        expect(anchor?.getAttribute("target")).toBe("_blank")
        expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer")
        expect(click(anchor as Element)).toBe(true)
        expect(opened).toEqual([AGENT_URL])
    })

    it("leaves a modified or non-primary click to the browser", () => {
        const anchor = mount(AGENT_URL).querySelector("a") as Element
        for (const init of [
            {metaKey: true},
            {ctrlKey: true},
            {shiftKey: true},
            {altKey: true},
            {button: 1},
        ]) {
            expect(click(anchor, init), JSON.stringify(init)).toBe(false)
        }
        expect(opened).toEqual([])
    })

    it("leaves a web link the host does not claim in a new tab", () => {
        const anchor = mount("https://example.com/report.md").querySelector("a") as Element
        expect(anchor.getAttribute("target")).toBe("_blank")
        expect(click(anchor)).toBe(false)
        expect(opened).toEqual([])
    })

    it("renders a claimed root-relative path as a link, not as an inert sandbox path", () => {
        const anchor = mount(AGENT_PATH).querySelector("a")
        expect(anchor?.getAttribute("href")).toBe(AGENT_PATH)
        // The drive resolver never sees a path the host opened.
        expect(codes).toEqual([])
        expect(click(anchor as Element)).toBe(true)
        expect(opened).toEqual([AGENT_PATH])
    })

    it("still sends an unclaimed path to the drive resolver", () => {
        const html = mount("/agent-files/report.md").innerHTML
        expect(html).not.toContain("<a")
        expect(codes).toEqual(["/agent-files/report.md"])
    })

    it("refuses a host-naming target before the host is asked about it (#6666)", () => {
        for (const target of [
            "//app.example.com/m/w/ws-1/p/project-1/agents/agent-1",
            "..//evil.com/x",
        ]) {
            const html = mount(target).innerHTML
            expect(html, target).not.toContain("<a")
            expect(html, target).toContain("[blocked]")
        }
        expect(asked).toEqual([])
        expect(opened).toEqual([])
    })

    it("does not open anything when the host has no opener for links", () => {
        const Anchor = chatMarkdownComponents.a
        if (!Anchor) throw new Error("no anchor renderer")
        const onlyFiles = vi.fn(() => ({renderCode: (_: string, fallback: ReactNode) => fallback}))
        const html = renderToStaticMarkup(
            createElement(
                ChatMarkdownLinkResolverProvider,
                {value: onlyFiles},
                createElement(Anchor, {href: AGENT_URL, children: "My Agent"} as never),
            ),
        )
        expect(html).toContain('target="_blank"')
    })
})

describe("chat markdown links the host opens in place, through the full renderer", () => {
    const AGENT = "0190a8b2-0000-7000-8000-00000000bbbb"
    const PATH = `/m/w/ws-1/p/project-1/agents/${AGENT}`
    const URL_ = `https://app.example.com${PATH}`
    const asked: string[] = []
    const opened: string[] = []
    const codes: string[] = []
    /** A host like the builder page: it claims its own origin and root paths, as written. */
    const useHostResolver = (): ChatMarkdownLinkResolver => ({
        renderCode: (text, fallback) => {
            codes.push(text)
            return fallback
        },
        openLink: (href) => {
            asked.push(href)
            return href === URL_ || href === PATH ? () => opened.push(href) : null
        },
    })

    let host: HTMLDivElement | null = null
    afterEach(() => {
        host?.remove()
        host = null
        asked.length = 0
        opened.length = 0
        codes.length = 0
    })

    const mount = (href: string): HTMLDivElement => {
        host = document.createElement("div")
        document.body.append(host)
        const root = createRoot(host)
        act(() =>
            root.render(
                createElement(ChatMarkdown, {
                    content: `See [Agent](${href}).`,
                    baseClassName: "",
                    useLinkResolver: useHostResolver,
                }),
            ),
        )
        return host
    }
    const plainClick = (anchor: Element) =>
        !anchor.dispatchEvent(new MouseEvent("click", {bubbles: true, cancelable: true, button: 0}))

    it("blocks a link that names another host, although harden strips the host", () => {
        const html = mount(`//other.example${PATH}`).innerHTML
        expect(html).not.toContain("<a")
        expect(html).toContain("[blocked]")
        expect(asked).toEqual([])
        expect(codes).toEqual([])
    })

    it("asks the host about a document-relative link as written, so it is not claimed", () => {
        const html = mount(`.${PATH}`).innerHTML
        expect(asked).toEqual([`.${PATH}`])
        expect(opened).toEqual([])
        expect(html).not.toContain("<a")
        // It stays a path for the drive resolver, as before.
        expect(codes).toEqual([PATH])
    })

    it("claims a root-relative agent link and opens it in place", () => {
        const anchor = mount(PATH).querySelector("a")
        expect(anchor?.getAttribute("href")).toBe(PATH)
        expect(anchor?.hasAttribute("data-authored-href")).toBe(false)
        expect(plainClick(anchor as Element)).toBe(true)
        expect(opened).toEqual([PATH])
        expect(codes).toEqual([])
    })

    it("claims an absolute agent link of the host's origin and opens it in place", () => {
        const anchor = mount(URL_).querySelector("a")
        expect(anchor?.getAttribute("href")).toBe(URL_)
        expect(anchor?.getAttribute("target")).toBe("_blank")
        expect(plainClick(anchor as Element)).toBe(true)
        expect(opened).toEqual([URL_])
    })
})

describe("a result mention keeps the href the markdown wrote", () => {
    const PATH = "/m/w/ws-1/p/project-1/agents/0190a8b2-0000-7000-8000-00000000bbbb"

    it("carries the authored href onto the mention wrapper", () => {
        const tree = {
            type: "root",
            children: [
                {
                    type: "element",
                    tagName: "a",
                    properties: {href: PATH, dataAuthoredHref: `//other.example${PATH}`},
                    children: [{type: "text", value: "Support bot"}],
                },
            ],
        }
        rehypeResultMentions({mentions: [{id: "m1", text: "Support bot"}]})(tree as never)
        expect(tree.children[0]).toMatchObject({
            tagName: MENTION_TAG,
            properties: {dataHref: PATH, dataAuthoredHref: `//other.example${PATH}`},
        })
    })

    it("blocks a mention that is not the pill when its authored href names another host", () => {
        const html = renderToStaticMarkup(
            createElement(MentionElement, {
                "data-mention": "m1",
                "data-href": PATH,
                "data-authored-href": `//other.example${PATH}`,
                children: "Support bot",
            }),
        )
        expect(html).not.toContain("<a")
        expect(html).toContain("[blocked]")
        expect(html).not.toContain("data-authored-href")
    })
})
