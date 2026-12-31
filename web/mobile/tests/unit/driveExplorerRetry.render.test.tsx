/**
 * @vitest-environment jsdom
 *
 * Retry on a drive whose file store failed must bring the files back. The explorer's folder
 * listings are separate queries from the drive's own counts, so a retry that reran only the counts
 * left the pane in its loading state until a page reload.
 */
import {useMountDrive, useSessionDriveSummary} from "@agenta/entities/drive"
import type {Mount} from "@agenta/entities/session"
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {act, cleanup, fireEvent, render, screen, waitFor} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const fern = vi.hoisted(() => ({
    getMountFiles: vi.fn(),
    querySessionMounts: vi.fn(),
    queryAgentMount: vi.fn(),
    queryMounts: vi.fn(),
    queryRecords: vi.fn(),
}))

vi.mock("@agenta/sdk/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/sdk/resources")>()),
    getMountsClient: () => fern,
    getLowPriorityMountsClient: () => fern,
    getSessionsClient: () => fern,
    getLowPrioritySessionsClient: () => fern,
}))

const {DriveExplorer} = await import("@agenta/entity-ui/drive")

const MOUNT = {id: "mount-1", slug: "cwd", name: "cwd"} as Mount
const refused = Object.assign(new Error("Status code: 500"), {statusCode: 500})
const listing = {count: 1, total: 1, total_capped: false, files: [{path: "notes.md", size: 12}]}

const SessionPane = () => <DriveExplorer drive={useSessionDriveSummary("session-1")} />
const DrivePage = () => <DriveExplorer drive={useMountDrive(MOUNT)} />
const AgentPane = () => <DriveExplorer drive={useSessionDriveSummary("session-1", "agent-1")} />

const renderPane = (Pane: () => React.ReactNode) => {
    // Retries off: the test wants the state after the client gave up, not the backoff.
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, "project-1")
    render(
        <QueryClientProvider client={client}>
            <Provider store={store}>
                <Pane />
            </Provider>
        </QueryClientProvider>,
    )
}

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    // jsdom lays nothing out, and the virtualized file rows only render inside a sized viewport.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800)
    for (const fn of Object.values(fern)) fn.mockReset().mockResolvedValue({count: 0, mounts: []})
    fern.queryRecords.mockResolvedValue({count: 0, records: []})
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe("DriveExplorer when the file store fails", () => {
    it.each([
        ["a session's Files pane", SessionPane],
        ["a drive's own page", DrivePage],
    ])("shows the files of %s on Retry", async (_, Pane) => {
        fern.querySessionMounts.mockResolvedValue({count: 1, mounts: [MOUNT]})
        fern.getMountFiles.mockRejectedValue(refused)
        renderPane(Pane)
        const button = await screen.findByRole("button", {name: "Retry"})

        fern.getMountFiles.mockResolvedValue(listing)
        await act(async () => fireEvent.click(button))
        await waitFor(() =>
            expect(document.querySelector('[data-drive-entry="notes.md"]')).toBeTruthy(),
        )
    })

    it("does not call a session without files empty while the agent's drive lookup fails", async () => {
        fern.queryAgentMount.mockRejectedValue(refused)
        renderPane(AgentPane)
        const button = await screen.findByRole("button", {name: "Retry"})
        expect(screen.queryByText(/No files yet/i)).toBeNull()

        fern.queryAgentMount.mockResolvedValue({count: 0, mounts: []})
        await act(async () => fireEvent.click(button))
        expect(await screen.findByText(/No files yet/i)).toBeTruthy()
    })
})
