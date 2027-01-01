/** The Comment button of an open file: where it shows, and how the comment mode starts and ends. */
import {act, type ComponentType, createElement, lazy, Suspense} from "react"

import {useMountDrive} from "@agenta/entities/drive"
import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {createVolume, MOUNT} from "./driveVolume"

const disk = createVolume()

vi.mock("../../../agenta-sdk/src/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../agenta-sdk/src/resources")>()),
    getMountsClient: () => disk.client,
    getLowPriorityMountsClient: () => disk.client,
}))
vi.mock("next/dynamic", () => ({
    default: (load: () => Promise<ComponentType>) => {
        const Loaded = lazy(async () => ({default: await load()}))
        return (props: object) => createElement(Suspense, null, createElement(Loaded, props))
    },
}))

const {DriveExplorer} = await import("../../src/drive/DriveExplorer")
const {DriveSessionProvider} = await import("../../src/drive/driveSessionContext")
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

// jsdom has no object URLs.
URL.createObjectURL ??= () => "blob:test"
URL.revokeObjectURL ??= () => undefined

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    disk.reset({
        "q3.csv": "Region,Q1\nNorth,120",
        "notes.csv": "Name\nAda",
        "board.html": "<html><body>Board</body></html>",
        "photo.pdf": "%PDF",
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
})

const Files = ({path}: {path: string}) => (
    <DriveExplorer drive={useMountDrive(MOUNT as never)} initialPath={path} />
)

const open = async (path: string, {sessionId = "s1"}: {sessionId?: string | null} = {}) => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, "project-1")
    const render = async (at: string) => {
        const files = <Files path={at} />
        await act(async () =>
            root.render(
                <QueryClientProvider client={client}>
                    <Provider store={store}>
                        {sessionId !== null ? (
                            <DriveSessionProvider sessionId={sessionId}>
                                {files}
                            </DriveSessionProvider>
                        ) : (
                            files
                        )}
                    </Provider>
                </QueryClientProvider>,
            ),
        )
        await act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
    }
    await render(path)
    return render
}

const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label="Comment"]')
const pressed = () => toggle()?.getAttribute("aria-pressed")

describe("Comment button", () => {
    it.each(["q3.csv", "board.html"])("shows for %s in a conversation", async (path) => {
        await open(path)
        expect(pressed()).toBe("false")
    })

    // The Drives of an agent page give an empty id.
    it.each([
        ["q3.csv", null],
        ["q3.csv", ""],
        ["board.html", null],
    ])("hides for %s outside a conversation (id: %s)", async (path, sessionId) => {
        await open(path, {sessionId})
        expect(container.querySelector('button[aria-label="More actions"]')).not.toBeNull()
        expect(toggle()).toBeNull()
    })

    it("hides for a PDF", async () => {
        await open("photo.pdf")
        expect(container.querySelector('embed[title="photo.pdf"]')).not.toBeNull()
        expect(toggle()).toBeNull()
    })

    it("turns on by click and off by Escape, and the file stays open", async () => {
        await open("q3.csv")
        act(() => toggle()?.click())
        expect(pressed()).toBe("true")
        act(() => {
            toggle()?.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}))
        })
        expect(pressed()).toBe("false")
        expect(container.textContent).toContain("North")
    })

    it("turns off when another file opens", async () => {
        const render = await open("q3.csv")
        act(() => toggle()?.click())
        expect(pressed()).toBe("true")
        await render("notes.csv")
        expect(container.textContent).toContain("Ada")
        expect(pressed()).toBe("false")
    })
})
