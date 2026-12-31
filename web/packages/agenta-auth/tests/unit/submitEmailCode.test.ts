import {beforeEach, describe, expect, it, vi} from "vitest"

const consumeCode = vi.fn()
const signUp = vi.fn()
const signIn = vi.fn()

vi.mock("supertokens-web-js/recipe/passwordless", () => ({
    default: {init: vi.fn(), consumeCode: (...args: unknown[]) => consumeCode(...args)},
}))
vi.mock("supertokens-web-js/recipe/emailpassword", () => ({
    default: {
        init: vi.fn(),
        signUp: (...args: unknown[]) => signUp(...args),
        signIn: (...args: unknown[]) => signIn(...args),
    },
}))

const {signInDetailed, signUpDetailed, submitEmailCodeDetailed} = await import("../../src/client")
const {SIGNUPS_PAUSED_MESSAGE} = await import("../../src/signupsPaused")

describe("submitEmailCodeDetailed", () => {
    beforeEach(() => {
        consumeCode.mockReset()
    })

    it("keeps the attempt open when the browser is offline", async () => {
        consumeCode.mockRejectedValue(new TypeError("Failed to fetch"))
        expect(await submitEmailCodeDetailed("123456")).toEqual({
            kind: "failed",
            failure: "unreachable",
        })
    })

    it("keeps the attempt open on a rate limit or a server error", async () => {
        consumeCode.mockRejectedValue(new Response(null, {status: 429}))
        expect(await submitEmailCodeDetailed("123456")).toEqual({
            kind: "failed",
            failure: "rate-limited",
        })
        consumeCode.mockRejectedValue(new Response(null, {status: 503}))
        expect(await submitEmailCodeDetailed("123456")).toEqual({
            kind: "failed",
            failure: "server",
        })
    })

    it("restarts the flow on any other thrown error", async () => {
        consumeCode.mockRejectedValue(new Response(null, {status: 400}))
        expect(await submitEmailCodeDetailed("123456")).toEqual({kind: "restart"})
    })

    it("restarts the flow when SuperTokens says the attempt is gone", async () => {
        consumeCode.mockResolvedValue({status: "RESTART_FLOW_ERROR"})
        expect(await submitEmailCodeDetailed("123456")).toEqual({kind: "restart"})
    })

    it("keeps the paused message when the sign-in is not allowed", async () => {
        consumeCode.mockResolvedValue({
            status: "SIGN_IN_UP_NOT_ALLOWED",
            reason: SIGNUPS_PAUSED_MESSAGE,
        })
        expect(await submitEmailCodeDetailed("123456")).toEqual({
            kind: "not-allowed",
            message: SIGNUPS_PAUSED_MESSAGE,
        })
    })

    it("restarts the flow on any other not-allowed reason", async () => {
        consumeCode.mockResolvedValue({status: "SIGN_IN_UP_NOT_ALLOWED", reason: "other"})
        expect(await submitEmailCodeDetailed("123456")).toEqual({kind: "restart"})
    })
})

describe("signInDetailed", () => {
    beforeEach(() => {
        signIn.mockReset()
    })

    it("keeps the paused message when the sign-in is not allowed", async () => {
        signIn.mockResolvedValue({status: "SIGN_IN_NOT_ALLOWED", reason: SIGNUPS_PAUSED_MESSAGE})
        expect(await signInDetailed("a@b.co", "Pass12345!")).toEqual({
            kind: "not-allowed",
            message: SIGNUPS_PAUSED_MESSAGE,
        })
    })

    it("shows the invitation text for any other not-allowed reason", async () => {
        signIn.mockResolvedValue({status: "SIGN_IN_NOT_ALLOWED", reason: "other"})
        expect(await signInDetailed("a@b.co", "Pass12345!")).toEqual({
            kind: "not-allowed",
            message: "You need to be invited by the organization owner to gain access.",
        })
    })
})

describe("signUpDetailed", () => {
    beforeEach(() => {
        signUp.mockReset()
    })

    it("does not report a wrong password on an existing email as a network failure", async () => {
        // The API answers this sign-up with WRONG_CREDENTIALS_ERROR and no user, and
        // supertokens-web-js throws while it reads the user.
        signUp.mockRejectedValue(
            new TypeError("Cannot use 'in' operator to search for 'loginMethods' in undefined"),
        )
        expect(await signUpDetailed("a@b.co", "wrong-password")).toEqual({
            kind: "error",
            failure: "unknown",
        })
    })
})
