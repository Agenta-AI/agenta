import {describe, expect, it} from "vitest"

import {SIGNUPS_PAUSED_MESSAGE, splitContactSalesLink} from "../../src/signupsPaused"

describe("splitContactSalesLink", () => {
    it("splits the paused message around the link", () => {
        const parts = splitContactSalesLink(SIGNUPS_PAUSED_MESSAGE)
        expect(parts).toEqual({
            before: "We're experiencing heavy traffic and have paused new signups. ",
            linkText: "Contact sales",
            after: " to get access.",
        })
        expect(`${parts?.before}${parts?.linkText}${parts?.after}`).toBe(SIGNUPS_PAUSED_MESSAGE)
    })
    it("leaves other messages alone", () => {
        expect(splitContactSalesLink("Access Denied.")).toBeNull()
        expect(splitContactSalesLink(undefined)).toBeNull()
    })
})
