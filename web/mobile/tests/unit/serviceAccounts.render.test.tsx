// @vitest-environment jsdom
import {act} from "react"

import type {ServiceAccount} from "@agenta/entities/serviceAccount"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fixture = vi.hoisted(() => ({
    canEdit: true,
    accounts: [] as ServiceAccount[],
    keys: [] as {key: string; id: string; prefix: string}[],
    fresh: true,
    stale: false,
    open: vi.fn(),
    retry: vi.fn(),
    setRole: vi.fn(),
    remove: vi.fn(),
    revoke: vi.fn(),
}))

vi.mock("../../src/features/context/useProjectPermission", () => ({
    useProjectPermission: (_projectId: string, action: string) =>
        action === "edit_service_accounts" && fixture.canEdit,
}))

vi.mock("../../src/features/settings/serviceAccountRoute", () => ({
    useOpenServiceAccount: () => fixture.open,
}))

vi.mock("../../src/features/settings/useOfferedRoles", () => ({
    useOfferedRoles: () => ({
        roles: ["admin", "developer", "viewer"],
        loading: false,
        failed: false,
        retry: vi.fn(),
    }),
}))

vi.mock("@agenta/settings", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useServiceAccounts: () => ({
        accounts: fixture.accounts,
        loading: false,
        failed: false,
        fresh: fixture.fresh,
        stale: fixture.stale,
        retry: fixture.retry,
        create: vi.fn(),
        setRole: fixture.setRole,
        remove: fixture.remove,
    }),
    useServiceAccountKeys: () => ({
        keys: fixture.keys,
        listing: false,
        failed: false,
        retry: vi.fn(),
        creating: false,
        deleting: false,
        create: vi.fn(),
        remove: fixture.revoke,
    }),
}))

import {ServiceAccountDetailView} from "@/features/settings/ServiceAccountDetailView"
import {ServiceAccountsListView} from "@/features/settings/ServiceAccountsListView"

const ciDeploy: ServiceAccount = {
    id: "sa-1",
    name: "ci-deploy",
    description: "Deploys agents from GitHub Actions",
    role: "developer",
    key_count: 2,
    created_at: "2026-11-12T10:00:00Z",
}

const texts = (selector: string) =>
    [...document.querySelectorAll(selector)].map((node) => node.textContent?.trim())

describe("Service accounts", () => {
    let root: Root
    let host: HTMLDivElement

    beforeEach(() => {
        fixture.canEdit = true
        fixture.accounts = [ciDeploy]
        fixture.keys = [{key: "k1", id: "k1", prefix: "sA9cL3fW"}]
        fixture.fresh = true
        fixture.stale = false
        for (const fn of [fixture.open, fixture.retry, fixture.remove, fixture.revoke]) {
            fn.mockReset()
        }
        host = document.createElement("div")
        document.body.appendChild(host)
        root = createRoot(host)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })

    const render = (node: React.ReactNode) =>
        act(() => {
            root.render(node)
        })

    describe("list", () => {
        it("offers create and a row menu to a reader with edit_service_accounts", () => {
            render(<ServiceAccountsListView projectId="proj-1" />)
            expect(texts("button")).toContain("Create service account")
            expect(document.querySelector('[aria-label="Service account actions"]')).not.toBeNull()
        })

        it("is read only without edit_service_accounts, and a row still opens the account", () => {
            fixture.canEdit = false
            render(<ServiceAccountsListView projectId="proj-1" />)
            expect(texts("button")).not.toContain("Create service account")
            expect(document.querySelector('[aria-label="Service account actions"]')).toBeNull()

            const row = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(
                (node) => node.textContent?.includes("ci-deploy"),
            )
            act(() => row!.click())
            expect(fixture.open).toHaveBeenCalledWith("sa-1")
        })
    })

    describe("account page", () => {
        it("gives a reader with edit_service_accounts the role picker, revoke and delete", () => {
            render(<ServiceAccountDetailView projectId="proj-1" accountId="sa-1" />)
            expect(document.querySelector('[aria-label="Role"]')).not.toBeNull()
            expect(document.querySelector('[aria-label="Key actions"]')).not.toBeNull()
            expect(texts("button")).toContain("Delete service account")
            expect(texts("button")).toContain("Create key")
        })

        it("is read only without edit_service_accounts", () => {
            fixture.canEdit = false
            render(<ServiceAccountDetailView projectId="proj-1" accountId="sa-1" />)
            expect(document.body.textContent).toContain("Developer")
            expect(document.querySelector('[aria-label="Role"]')).toBeNull()
            expect(document.querySelector('[aria-label="Key actions"]')).toBeNull()
            expect(texts("button")).not.toContain("Delete service account")
            expect(texts("button")).not.toContain("Create key")
        })

        const openDelete = () => {
            const deleteButton = [...document.querySelectorAll("button")].find(
                (node) => node.textContent?.trim() === "Delete service account",
            )
            act(() => deleteButton!.click())
            return document.querySelector('[role="alertdialog"]')?.textContent ?? ""
        }

        it("says how many keys stop working when the account is deleted", () => {
            render(<ServiceAccountDetailView projectId="proj-1" accountId="sa-1" />)
            expect(openDelete()).toContain("Delete ci-deploy? Its 2 keys stop working immediately.")
        })

        it("asks a plain question when the account has no keys", () => {
            fixture.accounts = [{...ciDeploy, key_count: 0}]
            render(<ServiceAccountDetailView projectId="proj-1" accountId="sa-1" />)
            const text = openDelete()
            expect(text).toContain("Delete ci-deploy?")
            expect(text).not.toContain("stop working immediately")
        })

        it("asks a cached list again before it leaves a missing account", () => {
            fixture.accounts = []
            fixture.fresh = false
            fixture.stale = true
            render(<ServiceAccountDetailView projectId="proj-1" accountId="sa-new" />)
            expect(fixture.retry).toHaveBeenCalledTimes(1)
            expect(fixture.open).not.toHaveBeenCalled()
        })

        it("replaces the page with the list when a fresh list lacks the account", () => {
            fixture.accounts = []
            render(<ServiceAccountDetailView projectId="proj-1" accountId="sa-gone" />)
            expect(fixture.open).toHaveBeenCalledWith("", {replace: true})
        })
    })
})
