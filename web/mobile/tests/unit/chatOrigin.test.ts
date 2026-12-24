import type {SessionStream} from "@agenta/entities/session"
import {describe, expect, it} from "vitest"

import type {CallingSession} from "@/features/agent-layout/useCallingSession"
import {chatOriginOf} from "@/features/chat/chatOrigin"

const stream = (fields: Partial<SessionStream>) => fields as SessionStream
const none: CallingSession = {kind: "none"}
const started = stream({origin: "calling_session", calling_session: {id: "parent", agent_id: "a1"}})

describe("what started a chat", () => {
    it("names the agent of the chat that started it, and links to that chat", () => {
        const calling: CallingSession = {
            kind: "session",
            id: "parent",
            name: "Dev.to article",
            agentId: "a1",
            agent: "Tech Writer",
        }
        expect(chatOriginOf(started, calling)).toEqual({
            kind: "session",
            id: "parent",
            agentId: "a1",
            agent: "Tech Writer",
        })
    })

    it("keeps the agent of a deleted chat, and says a chat the reader cannot see is hidden", () => {
        expect(chatOriginOf(started, {kind: "gone", agentId: "a1", agent: "Tech Writer"})).toEqual({
            kind: "gone",
            agentId: "a1",
            agent: "Tech Writer",
        })
        expect(chatOriginOf(started, {kind: "hidden"})).toEqual({kind: "hidden"})
    })

    it("shows nothing while the starting chat loads", () => {
        expect(chatOriginOf(started, {kind: "loading"})).toBeNull()
    })

    it("links an automation's chat to the automation, and names the API with no link", () => {
        expect(
            chatOriginOf(stream({origin: "trigger", trigger: {id: "t1", kind: "schedule"}}), none),
        ).toEqual({kind: "automation", id: "t1"})
        expect(chatOriginOf(stream({origin: "api"}), none)).toEqual({kind: "api"})
    })

    it("has no line for a chat someone opened by hand or from a channel", () => {
        expect(chatOriginOf(stream({origin: "manual"}), none)).toBeNull()
        expect(chatOriginOf(stream({origin: "channel"}), none)).toBeNull()
        expect(chatOriginOf(null, none)).toBeNull()
    })
})
