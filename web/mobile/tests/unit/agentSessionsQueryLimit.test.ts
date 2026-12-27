/**
 * The agent sidebar reads its pins in one request whose page size is the pin count. The sessions
 * query answers 422 above `windowing.limit` 200, so past 200 pins the Pinned group failed to load
 * instead of showing the pins it could.
 */
import {describe, expect, it} from "vitest"

import {
    agentSessionsPinSplit,
    agentSessionsQuery,
} from "../../src/features/agent-sidebar/agentSessionsQuery"

/** The page size is the last slot of the list key, before the `first-page` marker. */
const limitOf = (queryKey: readonly unknown[]) => queryKey[queryKey.length - 2]

const ids = (count: number) =>
    Array.from({length: count}, (_, index) => `p${String(index).padStart(3, "0")}`)

describe("the agent sidebar's page size", () => {
    it("asks for one row per pin while that fits the server's page cap", () => {
        const {pinned} = agentSessionsPinSplit({}, ids(12))
        const query = agentSessionsQuery("project-1", "agent-1", 12, pinned!)
        expect(limitOf(query.queryKey)).toBe(12)
    })

    it("never asks for more than 200 rows, however many sessions are pinned", () => {
        const {pinned} = agentSessionsPinSplit({}, ids(350))
        expect(pinned!.sessionIds).toHaveLength(350)
        const query = agentSessionsQuery(
            "project-1",
            "agent-1",
            pinned!.sessionIds!.length,
            pinned!,
        )
        expect(limitOf(query.queryKey)).toBe(200)
    })
})
