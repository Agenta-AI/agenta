/** Is the Files pane open? The page's toggle and every opener of a chat share one answer. */
import {act} from "react"

import {createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"

import {driveQuickLookAtomFamily} from "../../src/drive/quickLook"
import {useSessionFilesPane} from "../../src/drive/SessionFilesPane"
import {filesDrawerStagedAtomFamily} from "../../src/drive/useSessionDriveRequest"

let store: ReturnType<typeof createStore>
let root: Root
let pane: ReturnType<typeof useSessionFilesPane>

const Probe = ({sessionId}: {sessionId: string}) => {
    pane = useSessionFilesPane("page-1", sessionId)
    return null
}
const show = (sessionId: string) =>
    act(() =>
        root.render(
            <Provider store={store}>
                <Probe sessionId={sessionId} />
            </Provider>,
        ),
    )

beforeEach(() => {
    store = createStore()
    root = createRoot(document.createElement("div"))
})
afterEach(() => act(() => root.unmount()))

describe("the Files pane's open state", () => {
    it("the toggle opens and closes it", () => {
        show("s1")
        expect(pane.open).toBe(false)
        act(() => pane.toggle())
        expect(pane.open).toBe(true)
        act(() => pane.toggle())
        expect(pane.open).toBe(false)
    })

    it("a file opened from the chat opens it, and it stays open in another chat", () => {
        show("s1")
        act(() => store.set(driveQuickLookAtomFamily("s1"), {path: "notes.md"}))
        expect(pane.open).toBe(true)
        show("s2")
        expect(pane.open).toBe(true)
    })

    it("closing it drops the asked-for file and the files that wait, so it stays closed", () => {
        show("s1")
        const waiting = {file: new File(["a"], "a.txt"), relativePath: "a.txt"}
        act(() => {
            store.set(driveQuickLookAtomFamily("s1"), {path: "notes.md"})
            store.set(filesDrawerStagedAtomFamily("s1"), [waiting])
        })
        act(() => pane.close())
        expect(pane.open).toBe(false)
        expect(store.get(filesDrawerStagedAtomFamily("s1"))).toEqual([])
        show("s2")
        show("s1")
        expect(pane.open).toBe(false)
    })
})
