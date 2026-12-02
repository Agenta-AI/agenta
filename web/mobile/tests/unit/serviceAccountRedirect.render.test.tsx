// @vitest-environment jsdom
import {act} from "react"

import {serviceAccountsQueryKey} from "@agenta/entities/serviceAccount"
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {getDefaultStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

// A real QueryClient and the real `useServiceAccounts`: only the network and the router are fakes.
const api = vi.hoisted(() => ({
    queryServiceAccounts: vi.fn(),
    listServiceAccountKeys: vi.fn(async () => ({count: 0, api_keys: []})),
    open: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getServiceAccountsClient: () => ({
        queryServiceAccounts: api.queryServiceAccounts,
        listServiceAccountKeys: api.listServiceAccountKeys,
    }),
}))

vi.mock("../../src/features/context/useProjectPermission", () => ({
    useProjectPermission: () => false,
}))

vi.mock("../../src/features/settings/serviceAccountRoute", () => ({
    useOpenServiceAccount: () => api.open,
}))

import {ServiceAccountDetailView} from "@/features/settings/ServiceAccountDetailView"

const PROJECT = "proj-1"
const account = (id: string, name: string) => ({id, name, role: "developer", key_count: 0})
const answer = (...accounts: ReturnType<typeof account>[]) => ({
    count: accounts.length,
    service_accounts: accounts,
})
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)))

describe("Service account page: leaving a missing account", () => {
    let root: Root
    let host: HTMLDivElement
    let client: QueryClient

    beforeEach(() => {
        api.queryServiceAccounts.mockReset()
        api.open.mockReset()
        client = new QueryClient({defaultOptions: {queries: {retry: false}}})
        const store = getDefaultStore()
        store.set(queryClientAtom, client)
        store.set(projectIdAtom, PROJECT)
        host = document.createElement("div")
        document.body.appendChild(host)
        root = createRoot(host)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
        client.clear()
    })

    const render = async (accountId: string) => {
        await act(async () => {
            root.render(
                <QueryClientProvider client={client}>
                    <Provider store={getDefaultStore()}>
                        <ServiceAccountDetailView projectId={PROJECT} accountId={accountId} />
                    </Provider>
                </QueryClientProvider>,
            )
        })
        await flush()
    }

    // The list is shared and stays fresh for a minute, so a cached list can lack a new account.
    const cacheList = (...accounts: ReturnType<typeof account>[]) =>
        client.setQueryData(serviceAccountsQueryKey(PROJECT), accounts)

    it("asks a cached list again once, and stays when the new answer holds the account", async () => {
        cacheList(account("sa-1", "ci-deploy"))
        api.queryServiceAccounts.mockResolvedValue(
            answer(account("sa-1", "ci-deploy"), account("sa-new", "release-bot")),
        )
        await render("sa-new")

        expect(api.queryServiceAccounts).toHaveBeenCalledTimes(1)
        expect(api.open).not.toHaveBeenCalled()
        expect(host.textContent).toContain("Keys")
    })

    it("leaves by replace only after a new answer also lacks the account", async () => {
        cacheList(account("sa-1", "ci-deploy"))
        api.queryServiceAccounts.mockResolvedValue(answer(account("sa-1", "ci-deploy")))
        await render("sa-gone")

        expect(api.queryServiceAccounts).toHaveBeenCalledTimes(1)
        expect(api.open).toHaveBeenCalledTimes(1)
        expect(api.open).toHaveBeenCalledWith("", {replace: true})
    })

    it("stays on a failed first load and shows the error", async () => {
        api.queryServiceAccounts.mockRejectedValue(new Error("500"))
        await render("sa-1")

        expect(api.open).not.toHaveBeenCalled()
        expect(host.textContent).toContain("Could not load the service accounts")
    })

    it("stays when the refetch after a cached miss fails", async () => {
        cacheList(account("sa-1", "ci-deploy"))
        api.queryServiceAccounts.mockRejectedValue(new Error("500"))
        await render("sa-new")

        expect(api.queryServiceAccounts).toHaveBeenCalledTimes(1)
        expect(api.open).not.toHaveBeenCalled()
        expect(host.textContent).toContain("Could not load the service accounts")
    })
})
