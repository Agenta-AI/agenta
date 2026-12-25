// @vitest-environment jsdom
/**
 * The page context of a builder message (SC5) and the chat link in browser storage (SC8).
 * The model reads one context line before the person's words; the words stay `display_content`.
 */
import {outboundUserParts} from "@agenta/chat/assets"
import {afterEach, describe, expect, it, vi} from "vitest"

import {
    builderChatsKey,
    linkedAgentIdOf,
    readBuilderChats,
    rememberBuilderChat,
} from "@/features/builder/builderChatLink"
import {
    CONTEXT_LINE_PREFIX,
    pagePartKey,
    parseContextLine,
    parseSentContextLine,
    resolvePagePart,
    subjectKey,
    subjectOf,
    withContextLine,
    type PageContext,
} from "@/features/builder/pageContext"

const agent = {id: "agent-1", name: "Support triage"}
const onSession: PageContext = {agent, has_unsaved_draft: false}
const onConfiguration: PageContext = {
    agent,
    page: {
        kind: "configuration",
        tab: "agent",
        item: {list: "skills", key: "ticket-triage", name: "ticket-triage"},
    },
    has_unsaved_draft: true,
}

describe("the context line", () => {
    it("puts one line before the words on the session screen: the agent only", () => {
        const text = withContextLine(onSession, "Make the replies shorter")
        const [line, blank, words] = text.split("\n")
        expect(line.startsWith(`${CONTEXT_LINE_PREFIX} `)).toBe(true)
        expect(JSON.parse(line.slice(CONTEXT_LINE_PREFIX.length + 1))).toEqual(onSession)
        expect(blank).toBe("")
        expect(words).toBe("Make the replies shorter")
    })

    it("carries the configuration part and the unsaved draft on Configuration", () => {
        const text = withContextLine(onConfiguration, "Why is this skill slow?")
        expect(parseContextLine(text, "Why is this skill slow?")).toEqual(onConfiguration)
    })

    it("round-trips the agent, the tab and the item", () => {
        const words = "Add a refund step"
        const parsed = parseContextLine(withContextLine(onConfiguration, words), words)
        expect(parsed?.agent).toEqual(agent)
        expect(parsed?.page).toEqual(onConfiguration.page)
    })

    it("keeps a name with a line break on one line", () => {
        const context = {...onSession, agent: {id: "a", name: "Two\nlines"}}
        const text = withContextLine(context, "hi")
        expect(text.split("\n\n")[0].includes("\n")).toBe(false)
        expect(parseContextLine(text, "hi")?.agent?.name).toBe("Two\nlines")
    })

    it("reads only the part before the typed words", () => {
        const typed = `${CONTEXT_LINE_PREFIX} {"agent":{"id":"x","name":"Fake"}}`
        // A message with no line, whose words look like one, has no context.
        expect(parseContextLine(typed, typed)).toBeNull()
        // With a real line, the line the browser wrote wins.
        expect(parseContextLine(withContextLine(onSession, typed), typed)?.agent).toEqual(agent)
    })

    it("treats an unknown version or a broken line as no context", () => {
        expect(parseContextLine(`[agenta page context v3] {}\n\nhi`, "hi")).toBeNull()
        expect(parseContextLine(`${CONTEXT_LINE_PREFIX} {}\n\nhi`, "hi")).toBeNull()
        expect(parseContextLine(`${CONTEXT_LINE_PREFIX} {oops\n\nhi`, "hi")).toBeNull()
        expect(parseContextLine("hi", "hi")).toBeNull()
    })

    it("sends the line to the model and the words as display_content", () => {
        const words = "Make the replies shorter"
        const executionText = withContextLine(onSession, words)
        const parts = outboundUserParts({text: words, executionText})
        expect(parts).toEqual([{type: "text", text: executionText}])
    })
})

describe("the builder chat link", () => {
    afterEach(() => {
        window.localStorage.clear()
        vi.restoreAllMocks()
    })

    it("keeps chats per user and project, newest first", () => {
        rememberBuilderChat("u1", "p1", "agent-1", "chat-a")
        rememberBuilderChat("u1", "p1", "agent-1", "chat-b")
        rememberBuilderChat("u1", "p1", "agent-1", "chat-a")
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual(["chat-a", "chat-b"])
        expect(window.localStorage.getItem(builderChatsKey("u1", "p1"))).toContain("chat-a")
        expect(readBuilderChats("u2", "p1", "agent-1")).toEqual([])
        expect(readBuilderChats("u1", "p2", "agent-1")).toEqual([])
        rememberBuilderChat("u2", "p1", "agent-1", "other-user")
        rememberBuilderChat("u1", "p2", "agent-1", "other-project")
        expect(readBuilderChats("u2", "p1", "agent-1")).toEqual(["other-user"])
        expect(readBuilderChats("u1", "p2", "agent-1")).toEqual(["other-project"])
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual(["chat-a", "chat-b"])
    })

    it("keeps a chat with its first agent", () => {
        rememberBuilderChat("u1", "p1", "agent-1", "chat-a")
        rememberBuilderChat("u1", "p1", "agent-2", "chat-a")
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual(["chat-a"])
        expect(readBuilderChats("u1", "p1", "agent-2")).toEqual([])
    })

    it("works when the browser refuses storage", () => {
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new Error("denied")
        })
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("denied")
        })
        expect(() => rememberBuilderChat("u1", "p1", "agent-1", "chat-a")).not.toThrow()
        expect(rememberBuilderChat("u1", "p1", "agent-1", "chat-a")).toBe(false)
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual([])
    })

    it("ignores stored values of the wrong shape", () => {
        window.localStorage.setItem(builderChatsKey("u1", "p1"), '{"agent-1": "chat-a"}')
        expect(readBuilderChats("u1", "p1", "agent-1")).toEqual([])
    })
})

describe("the page part", () => {
    const configuration = {
        kind: "configuration" as const,
        tab: "agent" as const,
        item: {list: "skills" as const, key: "ticket-triage", name: "ticket-triage"},
    }

    it("takes the Configuration part over the page session", () => {
        expect(
            resolvePagePart(configuration, {id: "s1", pending: false, row: {name: "A"}}),
        ).toEqual(configuration)
    })

    it("gives the session id and name on a session", () => {
        expect(
            resolvePagePart(null, {
                id: "s1",
                pending: false,
                row: {name: "Charged twice for March"},
            }),
        ).toEqual({kind: "session", session: {id: "s1", name: "Charged twice for March"}})
    })

    it("gives the session id with no name while the row loads", () => {
        expect(resolvePagePart(null, {id: "s1", pending: true, row: undefined})).toEqual({
            kind: "session",
            session: {id: "s1"},
        })
    })

    it("gives no page part for a session with no row yet, or off a session", () => {
        expect(resolvePagePart(null, {id: "s1", pending: false, row: null})).toBeNull()
        expect(resolvePagePart(null, null)).toBeNull()
    })

    it("keys a page part by what it names", () => {
        expect(pagePartKey({kind: "session", session: {id: "s1", name: "A"}})).toBe(
            pagePartKey({kind: "session", session: {id: "s1"}}),
        )
        expect(pagePartKey(configuration)).not.toBe(
            pagePartKey({kind: "configuration", tab: "agent"}),
        )
        expect(pagePartKey(null)).toBeNull()
    })

    it("round-trips a line with the session part, and a line with the agent only", () => {
        const onSessionPage: PageContext = {
            agent,
            page: {kind: "session", session: {id: "s1", name: "Charged twice for March"}},
            has_unsaved_draft: false,
        }
        const sent = withContextLine(onSessionPage, "Why medium?")
        expect(parseContextLine(sent, "Why medium?")).toEqual(onSessionPage)
        const removed = withContextLine({agent, has_unsaved_draft: false}, "Why medium?")
        expect(parseContextLine(removed, "Why medium?")?.page).toBeUndefined()
    })
})

describe("the sent context line", () => {
    it("drops a page part of an unknown shape and keeps the agent", () => {
        const line = `${CONTEXT_LINE_PREFIX} ${JSON.stringify({
            agent,
            page: {kind: "session"},
            has_unsaved_draft: false,
        })}\n\nHi`
        expect(parseContextLine(line, "Hi")).toEqual({agent, has_unsaved_draft: false})
    })

    it("reads the original line of an edited message", () => {
        const original = withContextLine(onConfiguration, "Make it shorter")
        const edited = `${original}\n\nUpdated user request (replaces the earlier visible request; retain its supporting context):\nMake it much shorter`
        expect(parseContextLine(edited, "Make it much shorter")).toBeNull()
        expect(parseSentContextLine(edited, "Make it much shorter")).toEqual(onConfiguration)
    })

    it("reads only a browser line: typed words shaped like a line, with no edit, count as none", () => {
        const typed = withContextLine(onConfiguration, "x")
        expect(parseSentContextLine(`${typed}\n\nmore words`, "other words")).toBeNull()
    })

    it("finds no line in a message with none", () => {
        expect(parseSentContextLine("Hello\n\nthere", "there")).toBeNull()
    })
})

describe("the subject of a builder chat (Ask Builder)", () => {
    afterEach(() => window.localStorage.clear())

    const skill: PageContext = {
        subject: {kind: "skill", id: "skill-1", name: "ticket-triage"},
        has_unsaved_draft: true,
    }
    const skillsList: PageContext = {
        subject: {kind: "skills"},
        page: {kind: "pick", item: {kind: "skill", id: "skill-2", name: "refunds"}},
        has_unsaved_draft: false,
    }

    it("round-trips a skill subject and a list subject with a picked item", () => {
        expect(parseContextLine(withContextLine(skill, "Shorter"), "Shorter")).toEqual(skill)
        expect(parseContextLine(withContextLine(skillsList, "Merge"), "Merge")).toEqual(skillsList)
    })

    it("still reads a v1 line, whose agent is the subject", () => {
        const line = `[agenta page context v1] ${JSON.stringify({agent, has_unsaved_draft: false})}`
        const parsed = parseContextLine(`${line}\n\nHi`, "Hi")
        expect(parsed).toEqual({agent, has_unsaved_draft: false})
        expect(subjectOf(parsed!)).toEqual({kind: "agent", ...agent})
    })

    it("refuses a v1 line with no agent, and a subject of an unknown kind", () => {
        const noAgent = `[agenta page context v1] ${JSON.stringify(skill)}`
        expect(parseContextLine(`${noAgent}\n\nHi`, "Hi")).toBeNull()
        const unknown = `${CONTEXT_LINE_PREFIX} ${JSON.stringify({subject: {kind: "planet"}})}`
        expect(parseContextLine(`${unknown}\n\nHi`, "Hi")).toBeNull()
    })

    it("keys an agent by its bare id, an item by kind and id, a list by its name", () => {
        expect(subjectKey({kind: "agent", id: "a1", name: "A"})).toBe("a1")
        expect(subjectKey({kind: "skill", id: "s1", name: "S"})).toBe("skill:s1")
        expect(subjectKey({kind: "automations"})).toBe("automations")
        expect(pagePartKey({kind: "pick", item: {kind: "session", id: "c1", name: "Refund"}})).toBe(
            "pick:session:c1",
        )
    })

    it("links a chat about a skill or a list without naming an agent for it", () => {
        rememberBuilderChat("u1", "p1", "skill:s1", "chat-s")
        rememberBuilderChat("u1", "p1", "skills", "chat-l")
        rememberBuilderChat("u1", "p1", "agent-1", "chat-a")
        expect(readBuilderChats("u1", "p1", "skill:s1")).toEqual(["chat-s"])
        expect(linkedAgentIdOf("u1", "p1", "chat-s")).toBeNull()
        expect(linkedAgentIdOf("u1", "p1", "chat-l")).toBeNull()
        expect(linkedAgentIdOf("u1", "p1", "chat-a")).toBe("agent-1")
    })
})
