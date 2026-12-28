/**
 * The builder transcript groups sent messages by subject: a divider where the agent changes from
 * the last sent message, including to none (the chip removed), or where another item is picked
 * on a list page. A session page part alone never splits.
 */
import {pendingSendEchoMessages} from "@agenta/chat/assets"
import type {UIMessage} from "ai"
import {describe, expect, it} from "vitest"

import {withContextLine, type PageContext} from "@/features/builder/pageContext"
import {sentContextDivider as dividerFor} from "@/features/builder/SentContextDivider"

const sentContextDivider = (message: UIMessage, earlier: UIMessage[]) =>
    dividerFor(message, earlier, null)

let nextId = 0
const sent = (context: PageContext | null, words: string): UIMessage => ({
    id: `m${nextId++}`,
    role: "user",
    parts: [{type: "text", text: context ? withContextLine(context, words) : words}],
    metadata: {display_content: words},
})

const agentOnly = (id: string, name: string): PageContext => ({
    subject: {kind: "agent", id, name},
    agent: {id, name},
    has_unsaved_draft: false,
})

const withSession = (id: string, name: string): PageContext => ({
    ...agentOnly(id, name),
    page: {kind: "session", session: {id: "s1", name: "Breaking changes check"}},
})

const pickedAutomation = (id: string, name: string): PageContext => ({
    subject: {kind: "automations"},
    page: {kind: "pick", item: {kind: "automation", id, name}},
    has_unsaved_draft: false,
})

describe("sentContextDivider", () => {
    it("draws a divider when another automation is picked on the Automations page", () => {
        const first = sent(pickedAutomation("t1", "hn-morning-digest"), "what is this doing?")
        const second = sent(pickedAutomation("t2", "Monday weekly report"), "how about this")
        expect(sentContextDivider(second, [first])).not.toBeNull()
    })

    it("draws no divider when the same automation stays picked", () => {
        const first = sent(pickedAutomation("t1", "hn-morning-digest"), "what is this doing?")
        const second = sent(pickedAutomation("t1", "hn-morning-digest"), "and when?")
        expect(sentContextDivider(second, [first])).toBeNull()
    })

    it("draws a divider when the chip names another agent, with no page part", () => {
        const first = sent(withSession("a1", "Library Docs Researcher"), "improve it")
        const second = sent(agentOnly("a2", "Bug Triage Assistant"), "what is this agent for?")
        expect(sentContextDivider(second, [first])).not.toBeNull()
    })

    it("skips a child-update notice when it looks for the last sent message", () => {
        const first = sent(agentOnly("a2", "Bug Triage Assistant"), "hi")
        const notice: UIMessage = {
            ...sent(null, "the subagent finished"),
            metadata: {childUpdate: {sessionId: "child-1"}},
        }
        const second = sent(agentOnly("a2", "Bug Triage Assistant"), "and then?")
        expect(sentContextDivider(second, [first, notice])).toBeNull()
    })

    it("draws no divider when the agent-only context repeats", () => {
        const first = sent(agentOnly("a2", "Bug Triage Assistant"), "hi")
        const second = sent(agentOnly("a2", "Bug Triage Assistant"), "again")
        expect(sentContextDivider(second, [first])).toBeNull()
    })

    it("draws the first agent-only context", () => {
        expect(sentContextDivider(sent(agentOnly("a2", "Bug"), "hi"), [])).not.toBeNull()
    })

    it("keeps one group when the same agent moves to another page part", () => {
        const first = sent(withSession("a1", "Library Docs Researcher"), "improve it")
        const second = sent(agentOnly("a1", "Library Docs Researcher"), "and now?")
        expect(sentContextDivider(second, [first])).toBeNull()
    })

    it("draws a No agent divider for a message sent with the chip removed", () => {
        const first = sent(agentOnly("a2", "Bug"), "hi")
        expect(sentContextDivider(sent(null, "plain"), [first])).not.toBeNull()
    })

    it("draws nothing for a first message with no agent, or a second one", () => {
        const first = sent(null, "hello")
        expect(sentContextDivider(first, [])).toBeNull()
        expect(sentContextDivider(sent(null, "again"), [first])).toBeNull()
    })

    it("keeps the group while a message is on its way, as the saved copy will", () => {
        const first = sent(agentOnly("a2", "Bug"), "hi")
        const context = agentOnly("a2", "Bug")
        const [onItsWay] = pendingSendEchoMessages([
            {
                id: "e1",
                text: "and then?",
                executionText: withContextLine(context, "and then?"),
                coveredAtUserCount: 1,
            },
        ])
        expect(sentContextDivider(onItsWay, [first])).toBeNull()
    })

    it("compares with the last sent message, not the last one with an agent", () => {
        const first = sent(agentOnly("a2", "Bug"), "hi")
        const second = sent(null, "plain")
        expect(
            sentContextDivider(sent(agentOnly("a2", "Bug"), "back"), [first, second]),
        ).not.toBeNull()
    })
})
