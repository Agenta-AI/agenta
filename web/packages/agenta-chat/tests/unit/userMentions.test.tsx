// @vitest-environment jsdom
import {createElement} from "react"

import {renderToStaticMarkup} from "react-dom/server"
import {describe, expect, it} from "vitest"

import {parseMentionHref, toMentionLinks} from "../../src/assets/userMentions"
import ChatMarkdown from "../../src/components/ChatMarkdown"

const SKILLS = new Set(["pdf"])

describe("the sent turn's mention chips", () => {
    it("turns @-marked file and folder spans into chip links", () => {
        expect(toMentionLinks("Read @`docs/guide.md` and @`notes/`.")).toBe(
            "Read [guide.md](#agenta-mention/file/docs%2Fguide.md) and [notes](#agenta-mention/folder/notes%2F).",
        )
    })

    it("keeps plain code spans and fenced blocks as typed", () => {
        const text = "Run `npm i` then\n```\n@`x` /skill\n```\n"
        expect(toMentionLinks(text)).toBe(text)
    })

    it("turns a /skill word into a chip, but not a path or a fraction", () => {
        expect(toMentionLinks("/pdf this, and/or /usr/bin", SKILLS)).toBe(
            "[pdf](#agenta-mention/skill/pdf) this, and/or /usr/bin",
        )
    })

    it("keeps a slash word as typed when the agent has no such skill", () => {
        expect(toMentionLinks("look in /tmp with /pdf", SKILLS)).toBe(
            "look in /tmp with [pdf](#agenta-mention/skill/pdf)",
        )
        expect(toMentionLinks("look in /tmp")).toBe("look in /tmp")
    })

    it("keeps a backtick run inside the path whole", () => {
        expect(toMentionLinks("@`` a`b.md ``")).toBe("[a`b.md](#agenta-mention/file/a%60b.md)")
    })

    it("refuses a malformed mention href", () => {
        expect(parseMentionHref("#agenta-mention/other/x")).toBeNull()
        expect(parseMentionHref("#agenta-mention/file/%E0%A4%A")).toBeNull()
        expect(parseMentionHref("https://example.com")).toBeNull()
    })

    it("names files, folders and skills in a user turn through the real markdown pipeline", () => {
        const html = renderToStaticMarkup(
            createElement(ChatMarkdown, {
                content: "Read @`docs/guide.md` and @`notes/` with /pdf, not `x`",
                baseClassName: "",
                asTyped: true,
                skills: SKILLS,
            }),
        )
        expect(html.match(/data-mention=/g)).toHaveLength(3)
        expect(html).toContain('data-mention="file"')
        expect(html).toContain(">docs/guide.md<")
        // A folder's name ends in "/"; a skill is its name.
        expect(html).toContain(">notes/<")
        expect(html).toContain(">pdf<")
        expect(html).toContain("<code")
    })

    it("keeps the tags and the line breaks a person typed", () => {
        const html = renderToStaticMarkup(
            createElement(ChatMarkdown, {
                content: 'Why is <Button> not in <div class="x">?\nUse List<String>\n\n<b>bold</b>',
                baseClassName: "",
                asTyped: true,
            }),
        )
        expect(html).toContain("&lt;Button&gt; not in &lt;div class=&quot;x&quot;&gt;?")
        expect(html).toMatch(/<br\/>\s*Use List&lt;String&gt;/)
        expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;")
    })

    it("leaves a reply's text alone when the host does not ask for chips", () => {
        const html = renderToStaticMarkup(
            createElement(ChatMarkdown, {content: "Read @`docs/guide.md`", baseClassName: ""}),
        )
        expect(html).not.toContain("mention-chip")
    })
})
