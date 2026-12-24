// @vitest-environment jsdom
import {isApprovalLostError, isRequestEndedError} from "@agenta/entities/session"
import {renderHook} from "@testing-library/react"
import {beforeEach, describe, expect, it, vi} from "vitest"

const {query, respond} = vi.hoisted(() => ({query: vi.fn(), respond: vi.fn()}))
vi.mock("@agenta/entities/session", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/entities/session")>()),
    queryInteractions: query,
    respondInteraction: respond,
}))

import {useApprovalActions} from "@/features/chat/useApprovalActions"

const row = (status: string) => ({
    id: "row-1",
    token: "gate-1",
    turn_id: "turn-1",
    kind: "user_approval",
    status,
})
const conflict = (code: string) => Object.assign(new Error(code), {statusCode: 409, body: {code}})

const answer = async () => {
    const {result} = renderHook(() => useApprovalActions({sessionId: "s", projectId: "p"}))
    return result.current.respondOne({id: "gate-1", approved: true}).then(
        () => null,
        (error: unknown) => error,
    )
}

describe("an approval answer that the server refuses", () => {
    beforeEach(() => {
        query.mockReset().mockResolvedValue([row("pending")])
        respond.mockReset()
    })

    it.each([
        ["execution_terminal", true],
        ["execution_mismatch", false],
        ["idempotency_key_reused", false],
    ])("%s ends the request: %s", async (code, ended) => {
        respond.mockRejectedValue(conflict(code))
        expect(isRequestEndedError(await answer())).toBe(ended)
    })

    it.each([
        ["an answered row", [row("responded")], true, false],
        ["no row at all", [], false, true],
        ["a failed read", null, false, false],
    ])("with nothing to answer, reads %s", async (_name, all, ended, lost) => {
        query.mockImplementation(async ({actionableOnly}) => (actionableOnly ? [] : all))
        const error = await answer()
        expect(isRequestEndedError(error)).toBe(ended)
        expect(isApprovalLostError(error)).toBe(lost)
    })
})
