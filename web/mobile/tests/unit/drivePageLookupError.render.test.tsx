/**
 * @vitest-environment jsdom
 *
 * A drive page whose mounts lookup fails says so and offers Try again. The lookup queries throw
 * on a failed request (so the query client retries a blip); once the retries are spent the page
 * must read that error as "could not load", not as "no such drive".
 */
import {createContext} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({
    queryMounts: vi.fn(),
    querySessionMounts: vi.fn(),
    getMountFiles: vi.fn(),
}))
const route = vi.hoisted(() => ({query: {} as Record<string, string>}))

vi.mock("@agenta/sdk/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/sdk/resources")>()),
    getMountsClient: () => fern,
    getLowPriorityMountsClient: () => fern,
    getSessionsClient: () => fern,
    getLowPrioritySessionsClient: () => fern,
}))
vi.mock("next/router", () => ({useRouter: () => ({query: route.query, push: vi.fn()})}))
vi.mock("next/dynamic", () => ({default: () => () => <p>explorer</p>}))
vi.mock("@agenta/entity-ui/drive", () => ({
    DriveExplorerSkeleton: () => <p>loading</p>,
    DriveLinkContext: createContext(null),
    useCopyText: () => () => undefined,
}))
vi.mock("@/lib/context", () => ({drivesUrl: () => "/drives"}))
vi.mock("../../src/features/context/useBindProjectContext", () => ({
    useBindProjectContext: () => undefined,
}))
vi.mock("../../src/features/context/useProjectPermission", () => ({
    useProjectPermission: () => false,
}))
vi.mock("../../src/features/settings/settingsNavScope", () => ({
    useSettingsNavScope: () => null,
}))
vi.mock("../../src/features/page-layout/PageLayout", () => ({
    PageLayout: ({children}: {children: React.ReactNode}) => <main>{children}</main>,
}))
vi.mock("../../src/features/page-layout/PageBackBar", () => ({PageBackBar: () => null}))

const {DrivePageScreen} = await import("../../src/features/drives/DrivePageScreen")

// A refused request, as Fern raises it.
const refused = Object.assign(new Error("Status code: 503"), {statusCode: 503})

const renderPage = () => {
    // Retries off: the test wants the state after the client gave up, not the backoff.
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, "pr")
    return render(
        <QueryClientProvider client={client}>
            <Provider store={store}>
                <DrivePageScreen workspaceId="ws" projectId="pr" driveSlug="price-lists" />
            </Provider>
        </QueryClientProvider>,
    )
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    for (const fn of Object.values(fern)) fn.mockReset()
    route.query = {}
})
afterEach(() => cleanup())

describe("DrivePageScreen when the mounts lookup fails", () => {
    it("shows the load error with Try again for a drive looked up by slug", async () => {
        fern.queryMounts.mockRejectedValue(refused)
        renderPage()
        expect(await screen.findByText("Could not load volumes")).toBeTruthy()

        const callsBefore = fern.queryMounts.mock.calls.length
        await act(async () => fireEvent.click(screen.getByRole("button", {name: "Try again"})))
        expect(fern.queryMounts.mock.calls.length).toBeGreaterThan(callsBefore)
    })

    it("shows the load error with Try again for a session's drive", async () => {
        route.query = {session_id: "s1"}
        fern.querySessionMounts.mockRejectedValue(refused)
        renderPage()
        expect(await screen.findByText("Could not load volumes")).toBeTruthy()

        const callsBefore = fern.querySessionMounts.mock.calls.length
        await act(async () => fireEvent.click(screen.getByRole("button", {name: "Try again"})))
        expect(fern.querySessionMounts.mock.calls.length).toBeGreaterThan(callsBefore)
    })
})
