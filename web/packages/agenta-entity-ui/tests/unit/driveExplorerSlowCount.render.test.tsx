/**
 * @vitest-environment jsdom
 *
 * A large drive's whole-drive count can take longer than the client timeout. Once the root listing
 * has loaded, the explorer shows the tree and the open file whether the count is pending or failed.
 */
import {act} from "react"

import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const files = [
    {path: "apps", size: 0, modified_at: "2026-11-20T10:00:00Z", is_folder: true},
    {path: "notes.md", size: 12, modified_at: "2026-11-20T10:00:00Z", is_folder: false},
]
const lazy = {rootLoading: false}

vi.mock("../../src/drive/useLazyDriveTree", () => ({
    useLazyDriveTree: () => ({
        files: lazy.rootLoading ? [] : files,
        fetchingDirs: new Set<string>(),
        loadedDirs: lazy.rootLoading ? new Set<string>() : new Set([""]),
        rootLoading: lazy.rootLoading,
        searchLoading: false,
        subscribers: null,
    }),
}))

const {DriveExplorer} = await import("../../src/drive/DriveExplorer")
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true
globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
} as unknown as typeof ResizeObserver

const mount = {id: "mount-1", slug: "default", name: "default"}
const base = {
    mount,
    files: [],
    fileCount: 0,
    totalSize: 0,
    recents: [],
    lastTouchedAt: null,
    summary: "",
    isLoading: false,
    errored: false,
    retry: () => undefined,
    resolveMount: (path: string) => ({mount, path}),
    homeAtRoot: true,
}
const countPending = {...base, isLoading: true}
const countFailed = {...base, errored: true}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
    lazy.rootLoading = false
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const renderExplorer = async (drive: object, initialPath: string) => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const store = createStore()
    store.set(queryClientAtom, client)
    await act(async () =>
        root.render(
            <QueryClientProvider client={client}>
                <Provider store={store}>
                    <DriveExplorer drive={drive as never} initialPath={initialPath} chrome />
                </Provider>
            </QueryClientProvider>,
        ),
    )
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
}

// The skeleton is the only aria-hidden body; the loaded explorer draws tree rows.
const showsSkeleton = () => Boolean(host.querySelector('[aria-hidden="true"].flex-1'))
const showsTree = () => host.querySelectorAll("[data-tree-row]").length > 0
// An open Markdown file offers its Markdown and plain-text views.
const showsOpenFile = () => Boolean(host.querySelector('[aria-label="Markdown"]'))

describe("DriveExplorer with a slow or failed count", () => {
    it.each([
        ["pending", countPending],
        ["failed", countFailed],
    ])("renders the tree and the open file when the count is %s", async (_, drive) => {
        await renderExplorer(drive, "notes.md")
        expect(showsSkeleton()).toBe(false)
        expect(showsTree()).toBe(true)
        expect(showsOpenFile()).toBe(true)
        expect(host.textContent).not.toContain("reach the file store")
        expect(host.textContent).not.toMatch(/drive is empty/i)
    })

    it("shows the skeleton while the root listing is still loading", async () => {
        lazy.rootLoading = true
        await renderExplorer(countPending, "notes.md")
        expect(showsSkeleton()).toBe(true)
        expect(showsTree()).toBe(false)
        expect(showsOpenFile()).toBe(false)
    })
})
