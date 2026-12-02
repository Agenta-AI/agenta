import {atom, createStore} from "jotai"
import {describe, expect, it} from "vitest"

import {actorNameFamily, setUserAtoms, type WorkspaceMember} from "../../src/shared/user"

const setup = (members: WorkspaceMember[], accounts: Record<string, string>) => {
    let accountReads = 0
    const accountNames = atom(() => {
        accountReads += 1
        return new Map(Object.entries(accounts)) as ReadonlyMap<string, string>
    })
    setUserAtoms({
        membersAtom: atom(members),
        currentUserAtom: atom(null),
        serviceAccountNamesAtom: accountNames,
    })
    return {store: createStore(), reads: () => accountReads}
}

describe("actorNameFamily", () => {
    it("names a member by username, then name, then email", () => {
        const {store} = setup(
            [
                {user: {id: "u1", username: "ada"}},
                {user: {id: "u2", email: "grace@example.com"}},
            ],
            {},
        )
        expect(store.get(actorNameFamily("u1"))).toBe("ada")
        expect(store.get(actorNameFamily("u2"))).toBe("grace@example.com")
    })

    it("names a service account when the id is no member", () => {
        const {store} = setup([{user: {id: "u1", username: "ada"}}], {sa1: "ci-deploy"})
        expect(store.get(actorNameFamily("sa1"))).toBe("ci-deploy")
    })

    it("answers null for an unknown id, so the caller shows its fallback", () => {
        const {store} = setup([{user: {id: "u1", username: "ada"}}], {sa1: "ci-deploy"})
        expect(store.get(actorNameFamily("gone"))).toBeNull()
        expect(store.get(actorNameFamily(null))).toBeNull()
    })

    it("reads no service accounts while the member list has not loaded", () => {
        const {store, reads} = setup([], {sa2: "nightly-evals"})
        expect(store.get(actorNameFamily("sa2"))).toBeNull()
        expect(store.get(actorNameFamily("u7"))).toBeNull()
        expect(reads()).toBe(0)
    })

    it("does not read service accounts for a member", () => {
        const {store, reads} = setup([{user: {id: "u9", username: "linus"}}], {})
        expect(store.get(actorNameFamily("u9"))).toBe("linus")
        expect(reads()).toBe(0)
    })
})
