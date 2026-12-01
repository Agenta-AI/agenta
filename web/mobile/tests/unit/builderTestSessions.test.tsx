// @vitest-environment jsdom
/**
 * The builder chat's test sessions (design D8): each successful `start_session` call matches the
 * session whose `calling_session.tool_call_id` is the call's id; the card's state comes from the
 * session's `is_running` flag and the chat's child updates. The calls in the chat's first
 * messages are history, so the pane does not follow them.
 */
import type {ReactNode} from "react"

import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {act, renderHook, waitFor} from "@testing-library/react"
import type {UIMessage} from "ai"
import {createStore, Provider} from "jotai"
import {describe, expect, it, vi} from "vitest"

const server = vi.hoisted(() => ({
    sessions: [] as unknown[],
    asked: [] as unknown[],
}))
vi.mock("@agenta/entities/session", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    querySessionsFlatPage: async (params: unknown) => {
        server.asked.push(params)
        return {count: server.sessions.length, sessions: server.sessions}
    },
}))
vi.mock("@agenta/entities/workflow", async () => {
    const {atom} = await import("jotai")
    return {
        agentWorkflowsListQueryStateAtom: atom({
            data: [{id: "agent-email", slug: "email-summary", name: "Email Summary"}],
        }),
    }
})

import {
    matchTestSessions,
    testSessionFacts,
    testSessionStatus,
} from "@/features/builder-page/builderTestSessions"
import {useBuilderTestSessions} from "@/features/builder-page/useBuilderTestSessions"
import {hasTestSessionCard} from "@/features/chat/testSessionCards"

const startCall = (toolCallId: string, state = "output-available") => ({
    type: "tool-start_session",
    toolCallId,
    state,
    input: {agent: "email-summary", message: "Summarize my unread email from today"},
    output: "Started the session.",
})

const assistant = (id: string, parts: unknown[]): UIMessage =>
    ({id, role: "assistant", parts}) as UIMessage

const childUpdate = (id: string, sessionId: string, status: string): UIMessage =>
    ({
        id,
        role: "user",
        parts: [{type: "text", text: "update"}],
        metadata: {childUpdate: {sessionId, turnId: "t", status}},
    }) as UIMessage

const session = (sessionId: string, toolCallId: string | null, running = false) => ({
    project_id: "p1",
    session_id: sessionId,
    name: "Summary of unread email",
    flags: {is_running: running},
    calling_session: {
        id: "chat-1",
        turn_id: "turn-1",
        ...(toolCallId ? {tool_call_id: toolCallId} : {}),
    },
})

describe("matchTestSessions", () => {
    it("matches each approved call to its own session, and a denied call to none", () => {
        const facts = testSessionFacts([
            assistant("m1", [
                startCall("call-1"),
                startCall("call-2"),
                // Denied: the call has no result.
                startCall("call-3", "output-denied"),
            ]),
        ])
        const matched = matchTestSessions(facts, [
            session("s-2", "call-2"),
            session("s-1", "call-1"),
        ])
        expect(matched.get("call-1")?.session.session_id).toBe("s-1")
        expect(matched.get("call-2")?.session.session_id).toBe("s-2")
        expect(matched.has("call-3")).toBe(false)
    })

    it("matches no call to a session without a tool call id (made before this change)", () => {
        const facts = testSessionFacts([assistant("m1", [startCall("call-1")])])
        expect(matchTestSessions(facts, [session("s-1", null)]).size).toBe(0)
    })

    it("reads the call named with the agent tool prefix too", () => {
        const facts = testSessionFacts([
            assistant("m1", [
                {...startCall("call-1"), type: "tool-mcp.agenta-tools.start_session"},
            ]),
        ])
        expect(facts.calls).toEqual([{toolCallId: "call-1", agentRef: "email-summary"}])
    })
})

describe("testSessionStatus", () => {
    it("is running while the session runs, whatever an older update said", () => {
        expect(testSessionStatus(session("s-1", "c", true), "completed")).toBe("running")
    })

    it("takes the last child update once the session stops", () => {
        const facts = testSessionFacts([
            assistant("m1", [startCall("call-1")]),
            childUpdate("u1", "s-1", "paused"),
            childUpdate("u2", "s-1", "completed"),
        ])
        expect(facts.updates).toEqual({"s-1": "completed"})
        for (const status of ["completed", "failed", "cancelled", "paused", "lost"] as const)
            expect(testSessionStatus(session("s-1", "call-1"), status)).toBe(status)
    })

    it("still reads running when the session stopped before its update reached the chat", () => {
        expect(testSessionStatus(session("s-1", "call-1"), undefined)).toBe("running")
    })
})

describe("hasTestSessionCard", () => {
    it("is true only for a session that has a card", () => {
        const facts = testSessionFacts([assistant("m1", [startCall("call-1")])])
        const byCallId = new Map(
            [...matchTestSessions(facts, [session("s-1", "call-1")])].map(([id, test]) => [
                id,
                {...test, agent: null},
            ]),
        )
        const cards = {byCallId, onView: () => undefined}
        expect(hasTestSessionCard(cards, "s-1")).toBe(true)
        expect(hasTestSessionCard(cards, "s-other")).toBe(false)
        expect(hasTestSessionCard(null, "s-1")).toBe(false)
    })
})

describe("useBuilderTestSessions", () => {
    const wrapper = ({children}: {children: ReactNode}) => (
        <QueryClientProvider client={new QueryClient()}>
            <Provider store={createStore()}>{children}</Provider>
        </QueryClientProvider>
    )

    it("asks for the chat's sessions, names the agent, and keeps the first calls as history", async () => {
        server.sessions = [session("s-1", "call-1"), session("s-2", "call-2", true)]
        server.asked = []
        const {result} = renderHook(
            () => useBuilderTestSessions({projectId: "p1", chatId: "chat-1"}),
            {wrapper},
        )
        // The first messages hold one call: they are history.
        act(() => result.current.onMessagesChanged([assistant("m1", [startCall("call-1")])]))
        await waitFor(() => expect(result.current.byCallId.size).toBe(1))
        expect(server.asked[0]).toMatchObject({projectId: "p1", callingSessionIds: ["chat-1"]})
        expect(result.current.byCallId.get("call-1")?.agent).toEqual({
            id: "agent-email",
            name: "Email Summary",
        })
        act(() =>
            result.current.onMessagesChanged([
                assistant("m1", [startCall("call-1")]),
                assistant("m2", [startCall("call-2")]),
            ]),
        )
        await waitFor(() => expect(result.current.byCallId.get("call-2")?.status).toBe("running"))
        // The first messages' call is history; a later call is new once.
        expect(result.current.claimNew("call-1")).toBe(false)
        expect(result.current.claimNew("call-2")).toBe(true)
        expect(result.current.claimNew("call-2")).toBe(false)
    })

    it("sends no request while the chat has no start_session call", () => {
        server.asked = []
        const {result} = renderHook(
            () => useBuilderTestSessions({projectId: "p1", chatId: "chat-2"}),
            {wrapper},
        )
        act(() => result.current.onMessagesChanged([assistant("m1", [])]))
        expect(server.asked).toEqual([])
        expect(result.current.byCallId.size).toBe(0)
    })
})
