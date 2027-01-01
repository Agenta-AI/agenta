import {describe, expect, it} from "vitest"

import {
    classifyTurnstileError,
    newSecurityCheckRun,
    recordSecurityCheckError,
    SECURITY_CHECK_MAX_ERRORS,
    SECURITY_CHECK_RETRY_WINDOW_MS,
} from "../../src/turnstileFailure"

describe("classifyTurnstileError", () => {
    it.each([
        ["600010", "rejected", true],
        [300030, "rejected", true],
        ["200500", "notLoaded", true],
        ["110600", "timeout", true],
        ["110620", "timeout", true],
        ["110601", "timeout", true],
        ["200100", "clock", false],
        ["110200", "unavailable", false],
        ["400070", "unavailable", false],
    ])("reads %s as %s", (code, kind, retryable) => {
        expect(classifyTurnstileError(code)).toEqual({kind, code: String(code), retryable})
    })

    it("keeps no code that is not a number", () => {
        expect(classifyTurnstileError(undefined)).toEqual({
            kind: "rejected",
            code: null,
            retryable: true,
        })
        expect(classifyTurnstileError("<b>600010</b>").code).toBeNull()
        expect(classifyTurnstileError({code: 1}).code).toBeNull()
    })
})

describe("recordSecurityCheckError", () => {
    it("lets the widget try again until the errors are used up", () => {
        const run = newSecurityCheckRun()
        for (let count = 1; count < SECURITY_CHECK_MAX_ERRORS; count += 1) {
            expect(recordSecurityCheckError(run, "600010", count * 12_000)).toBeNull()
        }
        expect(recordSecurityCheckError(run, "300030", 36_000)).toEqual({
            kind: "rejected",
            code: "300030",
        })
    })

    it("fails at once when a new try cannot pass", () => {
        expect(recordSecurityCheckError(newSecurityCheckRun(), "200100", 0)).toEqual({
            kind: "clock",
            code: "200100",
        })
    })

    it("fails on an error that comes after the time for the tries", () => {
        const run = newSecurityCheckRun()
        expect(recordSecurityCheckError(run, "300030", 1_000)).toBeNull()
        expect(
            recordSecurityCheckError(run, "300030", 1_000 + SECURITY_CHECK_RETRY_WINDOW_MS),
        ).toEqual({kind: "rejected", code: "300030"})
    })
})
