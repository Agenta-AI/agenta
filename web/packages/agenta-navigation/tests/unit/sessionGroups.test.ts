import {describe, expect, it} from "vitest"

import {groupSessions, limitSessions} from "../../src/sidebar/sessionGroups"
import type {SidebarSession} from "../../src/sidebar/sessionRow"

const NOW = new Date(2026, 5, 15, 12).getTime()
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString()

const session = (sessionId: string, more: Partial<SidebarSession> = {}): SidebarSession => ({
    sessionId,
    name: sessionId,
    agentId: "a",
    parentId: null,
    ownerUserId: null,
    activityAt: daysAgo(0),
    pinned: false,
    underPin: false,
    archived: false,
    automation: false,
    running: false,
    waiting: false,
    alive: false,
    ...more,
})
const shape = (groups: ReturnType<typeof groupSessions>) =>
    groups.map(({key, sessions}) => [key, sessions.map((row) => row.sessionId)])

describe("groupSessions", () => {
    it("puts pins first, then the days, newest first", () => {
        const rows = [
            session("old", {activityAt: daysAgo(5)}),
            session("yesterday", {activityAt: daysAgo(1)}),
            session("today"),
            session("pin", {pinned: true, activityAt: daysAgo(9)}),
        ]
        expect(shape(groupSessions(rows, {groupBy: "date", type: "all"}, NOW))).toEqual([
            ["pinned", ["pin"]],
            ["date:today", ["today"]],
            ["date:yesterday", ["yesterday"]],
            ["date:2026-6-10", ["old"]],
        ])
    })

    it("keeps a session on the day of the newest session it started", () => {
        const rows = [
            session("child", {parentId: "root"}),
            session("root", {activityAt: daysAgo(3)}),
        ]
        expect(shape(groupSessions(rows, {groupBy: "date", type: "all"}, NOW))).toEqual([
            ["date:today", ["child", "root"]],
        ])
    })

    it("orders the agents as the person arranged them; an agent never arranged comes last", () => {
        const rows = ["new", "a", "b"].map((agentId) => session(agentId, {agentId}))
        const groups = groupSessions(rows, {groupBy: "agent", type: "all"}, NOW, {
            compareAgents: () => 0,
            manual: (zone) => (zone === "session-groups:agent" ? ["agent:b", "agent:a"] : []),
        })
        expect(shape(groups).map(([key]) => key)).toEqual(["agent:b", "agent:a", "agent:new"])
    })
})

describe("limitSessions", () => {
    it("keeps the open session and the sessions above it", () => {
        const rows = [
            session("1"),
            session("2"),
            session("root"),
            session("open", {parentId: "root"}),
        ]
        expect(limitSessions(rows, 2, "open").map((row) => row.sessionId)).toEqual([
            "1",
            "root",
            "open",
        ])
    })
})
