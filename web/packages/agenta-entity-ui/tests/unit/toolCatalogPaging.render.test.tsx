/** The app and tool catalogs: a page that fails stops the paging, and only Retry asks for it again. */
import {act, createElement} from "react"

import {useToolCatalogActions, useToolCatalogIntegrations} from "@agenta/entities/gatewayTool"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {list} = vi.hoisted(() => ({list: vi.fn()}))
vi.mock("../../../agenta-entities/src/gatewayTool/api", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    fetchToolIntegrations: (_provider: string, params: unknown) => list(params),
    fetchToolActions: (_provider: string, _app: string, params: unknown) => list(params),
}))
// Reads the server at once: the stored pages are not what is tested.
vi.mock("@agenta/shared/api/persist", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/shared/api/persist")>()),
    catalogPersister: {
        persisterFn: (read: (context: unknown) => unknown, context: unknown) => read(context),
    },
}))

/** Page 1 always answers; page 2 as `second` says. */
let second: "fails" | "answers"
let catalog: ReturnType<typeof useToolCatalogIntegrations | typeof useToolCatalogActions>
let root: Root

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)))
const secondPageCalls = () => list.mock.calls.filter(([{cursor}]) => cursor === "two").length

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    second = "fails"
    list.mockReset().mockImplementation(async ({cursor}: {cursor?: string}) => {
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (cursor && second === "fails") throw new Error("400")
        const item = {key: cursor ? "b" : "a", name: "App"}
        return {integrations: [item], actions: [item], cursor: cursor ? null : "two", total: 2}
    })
})
afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
})

const open = async (useCatalog: () => typeof catalog) => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const store = createStore()
    store.set(queryClientAtom, client)
    const Probe = () => {
        catalog = useCatalog()
        return null
    }
    root = createRoot(document.createElement("div"))
    act(() =>
        root.render(
            createElement(
                QueryClientProvider,
                {client},
                createElement(Provider, {store}, createElement(Probe)),
            ),
        ),
    )
    await settle()
}

describe.each([
    ["apps", () => useToolCatalogIntegrations()],
    ["the tools of an app", () => useToolCatalogActions("gmail")],
])("the catalog of %s", (_, useCatalog) => {
    it("asks once for a page that fails, also at the list's end, then again on Retry", async () => {
        await open(useCatalog)
        for (let end = 0; end < 4; end++) {
            act(() => catalog.requestMore())
            await settle()
        }
        expect(secondPageCalls()).toBe(1)
        expect(catalog.failed).toBe(true)

        second = "answers"
        await act(async () => catalog.retry())
        await settle()
        expect(secondPageCalls()).toBe(2)
        expect(list).toHaveBeenCalledTimes(3)
        expect(catalog.failed).toBe(false)
        expect(catalog.hasNextPage).toBe(false)
    })
})
