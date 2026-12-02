import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {describe, expect, it} from "vitest"

import {
    conversionDate,
    convertedAccounts,
    ownConvertedAccount,
} from "@/features/settings/serviceIdentityNotices"

const account = (fields: Partial<ServiceAccount>): ServiceAccount => ({
    id: "sa",
    name: "ci-deploy",
    role: "developer",
    key_count: 1,
    ...fields,
})

const accounts = [
    account({id: "a", name: "ci-deploy", created_by_id: "u1", created_at: "2026-11-01T10:00:00Z"}),
    account({
        id: "b",
        name: "API keys of ada@example.com",
        description: "Made from old API keys",
        created_by_id: "u1",
        created_at: "2026-12-01T09:00:02Z",
    }),
    account({
        id: "c",
        name: "API keys of grace@example.com",
        description: "Made from old API keys",
        created_by_id: "u2",
        created_at: "2026-12-01T09:00:01Z",
    }),
]

describe("service identity notices", () => {
    it("finds the accounts the update made from old keys", () => {
        expect(convertedAccounts(accounts).map(({id}) => id)).toEqual(["b", "c"])
    })

    it("does not count an account that only borrows the name", () => {
        const lookalike = account({id: "d", name: "API keys of the billing job"})
        expect(convertedAccounts([lookalike])).toEqual([])
        expect(conversionDate([lookalike])).toBeUndefined()
    })

    it("dates the update by the first converted account", () => {
        expect(conversionDate(accounts)).toBe("2026-12-01T09:00:01Z")
        expect(conversionDate([accounts[0]])).toBeUndefined()
    })

    it("finds the reader's own converted account by creator and email", () => {
        expect(ownConvertedAccount(accounts, {id: "u1", email: "ada@example.com"})?.id).toBe("b")
        expect(ownConvertedAccount(accounts, {id: "u3", email: "linus@example.com"})).toBe(
            undefined,
        )
        expect(ownConvertedAccount(accounts, null)).toBeUndefined()
    })
})
