import {renderHook} from "@testing-library/react"
import {describe, expect, it} from "vitest"

import {useApprovalDockKey} from "../../../src/dock"
import type {PendingApproval} from "../../../src/model/approvals"

const gate = (approvalId: string): PendingApproval => ({approvalId, toolName: "bash", input: {}})

describe("useApprovalDockKey", () => {
    it("keeps the key while the batch keeps a gate, and changes it for a new batch", () => {
        const {result, rerender} = renderHook(({gates}) => useApprovalDockKey(gates), {
            initialProps: {gates: [gate("a"), gate("b"), gate("c")]},
        })
        const first = result.current
        rerender({gates: [gate("b"), gate("c")]})
        expect(result.current).toBe(first)
        rerender({gates: [gate("c"), gate("d")]})
        expect(result.current).toBe(first)
        rerender({gates: [gate("x")]})
        expect(result.current).not.toBe(first)
    })
})
