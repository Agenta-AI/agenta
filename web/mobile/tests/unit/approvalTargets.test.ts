import {describe, expect, it} from "vitest"

import {selectApprovalRows} from "../../src/features/chat/approvalTargets"

const row = (overrides: Record<string, unknown> = {}) => ({
    id: "int-1",
    session_id: "sess-1",
    token: "appr-1",
    kind: "user_approval",
    status: "pending",
    ...overrides,
})

describe("selectApprovalRows", () => {
    it("matches gates by the transcript approval id (the row token)", () => {
        const rows = [row(), row({id: "int-2", token: "appr-2"}), row({id: "int-3", token: "x"})]
        expect(selectApprovalRows(rows, ["appr-1", "appr-2"]).map((r) => r.id)).toEqual([
            "int-1",
            "int-2",
        ])
    })

    it("drops other kinds and rows with no id", () => {
        const rows = [row({kind: "client_tool"}), row({id: null})]
        expect(selectApprovalRows(rows, ["appr-1"])).toEqual([])
    })
})
