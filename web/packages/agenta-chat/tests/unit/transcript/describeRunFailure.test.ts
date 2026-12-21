import {AGENT_NEEDS_SETUP_CODE, AGENT_NEEDS_SETUP_MESSAGE} from "@agenta/entities/workflow"
import {describe, expect, it, vi} from "vitest"

import {
    BUY_CREDITS_CODES,
    describeRunFailure,
    NOT_SENT_CODES,
    OWN_KEY_CODES,
    PLAN_LIMIT_TITLES,
    RETRYABLE_CODES,
    STARTER_CREDIT_CODES,
    SUBSCRIPTION_LOGIN_CODES,
    type RunFailureInput,
} from "../../../src/transcript/failure"

const ALL = {providers: true, buyCredits: true, plans: true, editKeys: true}
const NONE = {providers: false, buyCredits: false, plans: false, editKeys: false}
const view = (input: Partial<RunFailureInput>) =>
    describeRunFailure({text: "Something broke.", can: ALL, onRetry: vi.fn(), ...input})
const ways = (input: Partial<RunFailureInput>) =>
    view(input).recoveries.map(({target}) => target.kind)

describe("a failed run: its retry and its ways out", () => {
    it("err-generic has no retry and no way out; err-network can be sent again", () => {
        expect(view({}).onRetry).toBeUndefined()
        expect(ways({})).toEqual([])
        expect(view({transport: true}).onRetry).toBeDefined()
    })

    it.each([...RETRYABLE_CODES])("err-rate %s can run again", (code) => {
        expect(view({code}).onRetry).toBeDefined()
    })

    it.each([...NOT_SENT_CODES])("a refusal before the run cannot: %s", (code) => {
        expect(view({code}).onRetry).toBeUndefined()
    })

    it.each([...OWN_KEY_CODES])("err-model %s offers the reader's own key", (code) => {
        expect(ways({code})).toContain("providers")
    })

    it.each([...STARTER_CREDIT_CODES])("err-starter %s offers credits, then a key", (code) => {
        expect(ways({code})).toEqual(["buy-credits", "providers"])
        expect(ways({code, can: {...ALL, buyCredits: false}})).toEqual(["plans", "providers"])
    })

    it.each([...SUBSCRIPTION_LOGIN_CODES])("err-subscription %s signs in again", (code) => {
        expect(ways({code, onSignIn: vi.fn()})).toEqual(["route"])
    })

    it.each(Object.keys(PLAN_LIMIT_TITLES))("err-plans %s", (code) => {
        // A pack beats a plan where credits clear the limit and the organization can buy one.
        expect(ways({code})).toEqual([BUY_CREDITS_CODES.has(code) ? "buy-credits" : "plans"])
        expect(ways({code, can: {...ALL, buyCredits: false}})).toEqual(["plans"])
    })

    it("err-billing-off offers no way out that the page cannot open", () => {
        for (const code of [...OWN_KEY_CODES, ...STARTER_CREDIT_CODES, ...BUY_CREDITS_CODES])
            expect(ways({code, can: NONE})).toEqual([])
    })

    it("err-setup uses the banner's words or the server's exact fix, and leaves the rest to it", () => {
        const plain = view({code: AGENT_NEEDS_SETUP_CODE, text: AGENT_NEEDS_SETUP_MESSAGE})
        const exact = view({code: AGENT_NEEDS_SETUP_CODE, text: "Pick a model in Anthropic."})
        expect(exact.paragraphs).toEqual(["Pick a model in Anthropic."])
        for (const {onRetry, recoveries} of [plain, exact]) {
            expect(onRetry).toBeUndefined()
            expect(recoveries).toEqual([])
        }
    })
})
