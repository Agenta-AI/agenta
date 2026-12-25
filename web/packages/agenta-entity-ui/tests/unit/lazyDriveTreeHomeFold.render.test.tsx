/**
 * @vitest-environment jsdom
 *
 * The Files pane folds the home drive in under `agent-files/`. A session folder whose listing does
 * not name `agent-files` (no turn linked it yet) must not prune the fold when its root listing lands
 * after the home drive's: the fold showed, then vanished, depending on which request came back first.
 */
import {act} from "react"

import {createStore, Provider, type PrimitiveAtom} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

type Listing = {data?: object[] | null; isFetching: boolean}
// One settable listing per mount id: the test decides which request "comes back" first.
const listings = vi.hoisted(() => new Map<string, unknown>())

vi.mock("@agenta/entities/session", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@agenta/entities/session")>()
    const {atom: makeAtom} = await import("jotai")
    const listingAtom = (mountId: string) => {
        if (!listings.has(mountId))
            listings.set(mountId, makeAtom<Listing>({data: undefined, isFetching: true}))
        return listings.get(mountId) as PrimitiveAtom<Listing>
    }
    // Search stays off, so the full-tree query is never read; one stable atom keeps renders still.
    const noTree = makeAtom({data: undefined, isFetching: false})
    return {
        ...actual,
        mountDirQueryFamily: ({mountId}: {mountId: string}) => listingAtom(mountId),
        mountFilesQueryFamily: () => noTree,
    }
})

const {useLazyDriveTree} = await import("../../src/drive/useLazyDriveTree")
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const cwd = {id: "m-cwd", slug: "cwd"}
const home = {id: "m-home", slug: "home"}
const drive = {
    mount: cwd,
    otherDrives: [],
    driveEntries: [{slug: "home", access: "read-write" as const}],
    resolveMount: (path: string) =>
        path === "agent-files" || path.startsWith("agent-files/")
            ? {mount: home, path: path.slice("agent-files".length).replace(/^\//, "")}
            : {mount: cwd, path},
}

const ACTIVE = [""]
let shown: string[] = []
const Probe = () => {
    const tree = useLazyDriveTree(drive as never, ACTIVE, false, false)
    shown = tree.files.map((f) => f.path)
    return <>{tree.subscribers}</>
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
    listings.clear()
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

describe("useLazyDriveTree agent-files fold", () => {
    it("keeps agent-files when the session root lands after the home root", async () => {
        const store = createStore()
        await act(async () =>
            root.render(
                <Provider store={store}>
                    <Probe />
                </Provider>,
            ),
        )
        const land = async (mountId: string, data: object[]) =>
            act(async () => {
                store.set(listings.get(mountId) as PrimitiveAtom<Listing>, {
                    data,
                    isFetching: false,
                })
            })

        await land("m-home", [{path: "memories", is_folder: true, item_count: 1}])
        expect(shown).toContain("agent-files/memories")

        // The session folder has no `agent-files` link yet.
        await land("m-cwd", [
            {path: "AGENTS.md", is_folder: false},
            {path: "drives", is_folder: true},
        ])
        expect(shown).toContain("AGENTS.md")
        expect(shown).toContain("agent-files/memories")
    })
})
