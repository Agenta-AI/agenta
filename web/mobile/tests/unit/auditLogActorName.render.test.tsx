// @vitest-environment jsdom
import {act} from "react"

import {UserAuthorLabel} from "@agenta/entities/shared/user"
import {getDefaultStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const names = vi.hoisted(() => ({reads: 0}))

// The service-account names the app binds, without the network: counts each read.
vi.mock("@agenta/entities/serviceAccount", async (importOriginal) => {
    const {atom: makeAtom} = await import("jotai")
    return {
        ...(await importOriginal<object>()),
        serviceAccountNamesAtom: makeAtom(() => {
            names.reads += 1
            return new Map([["sa-1", "ci-deploy"]]) as ReadonlyMap<string, string>
        }),
    }
})

const bind = vi.hoisted(() => ({calls: 0}))
vi.mock("../../src/features/members/useBindWorkspaceMembers", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("../../src/features/members/useBindWorkspaceMembers")>()
    return {
        ...actual,
        useBindWorkspaceMembers: () => {
            bind.calls += 1
        },
    }
})
vi.mock("@agenta/entities/profile", () => ({useProfile: () => ({user: null})}))
vi.mock("../../src/features/settings/useSettingsOrg", () => ({
    useSettingsOrg: () => ({org: {data: undefined}}),
}))
vi.mock("@agenta/settings-ui", () => ({
    AuditLogPage: () => null,
    useEntitlements: () => ({hasAudit: true, isLoading: false}),
}))

import {workspaceMembersListAtom} from "@/features/members/workspaceMembersListAtom"
import {AuditLogTab} from "@/features/settings/AuditLogTab"

describe("Audit log actor names", () => {
    let root: Root
    let host: HTMLDivElement

    beforeEach(() => {
        names.reads = 0
        bind.calls = 0
        getDefaultStore().set(workspaceMembersListAtom, [])
        host = document.createElement("div")
        document.body.appendChild(host)
        root = createRoot(host)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })

    it("binds the members on a direct visit to the audit log", () => {
        act(() => root.render(<AuditLogTab workspaceId="ws-1" projectId="proj-1" />))
        expect(bind.calls).toBeGreaterThan(0)
    })

    it("names a service-account actor once the members have loaded, and not before", () => {
        const render = () =>
            act(() =>
                root.render(
                    <Provider store={getDefaultStore()}>
                        <UserAuthorLabel userId="sa-1" fallback="sa-1…" />
                    </Provider>,
                ),
            )
        render()
        expect(host.textContent).toBe("sa-1…")
        expect(names.reads).toBe(0)

        act(() =>
            getDefaultStore().set(workspaceMembersListAtom, [
                {user: {id: "u-1", username: "Ada Moreno"}} as never,
            ]),
        )
        render()
        expect(host.textContent).toBe("ci-deploy")
        expect(names.reads).toBeGreaterThan(0)
    })
})
