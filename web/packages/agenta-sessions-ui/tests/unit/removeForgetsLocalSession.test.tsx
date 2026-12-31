/**
 * Deleting or archiving a session drops the copy this browser keeps of a session it created
 * (`localSessionsAtom`). The rail retires a copy once the server lists the session, so a session
 * removed before the next list refresh stayed as a row the user could not remove.
 */
import {act, createElement} from "react"

import {localSessionsAtom, registerLocalSessionAtom} from "@agenta/entities/session"
import {atom, createStore, Provider} from "jotai"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const {remote, confirm} = vi.hoisted(() => ({
    remote: {archive: vi.fn(), unarchive: vi.fn(), delete: vi.fn()},
    confirm: vi.fn(),
}))

vi.mock("@agenta/entities/session", async () => ({
    ...(await import("../../../agenta-entities/src/session/core/localSessions")),
    archiveSessionRemote: remote.archive,
    deleteSessionRemote: remote.delete,
    setSessionHeader: vi.fn(async () => true),
    unarchiveSessionRemote: remote.unarchive,
}))
vi.mock("@agenta/sessions/link", () => ({shareUrl: (path: string) => path}))
vi.mock("@agenta/sessions/state", () => ({
    pinnedSessionIdsAtom: atom<string[]>([]),
    toggleSessionPinAtom: atom(null, () => undefined),
    unpinSessionAtom: atom(null, () => undefined),
}))
vi.mock("@agenta/shared/state", () => ({projectIdAtom: atom("project-1")}))
vi.mock("@agenta/ui/app-message", () => ({
    message: {error: vi.fn(), success: vi.fn()},
    modal: {confirm},
}))
vi.mock("@agenta/ui/utils", () => ({copyToClipboard: vi.fn(async () => true)}))
vi.mock("@tanstack/react-query", () => ({
    useQueryClient: () => ({invalidateQueries: vi.fn(), setQueriesData: vi.fn()}),
}))

import {useSessionActions} from "../../src/useSessionActions"

const TARGET = {sessionId: "deleted", appId: null, name: "Chat"}

let container: HTMLDivElement
let root: Root
let store: ReturnType<typeof createStore>

beforeEach(() => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    for (const call of Object.values(remote)) call.mockResolvedValue(true)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    store = createStore()
    for (const sessionId of ["deleted", "other"])
        store.set(registerLocalSessionAtom, {sessionId, projectId: "project-1", name: sessionId})
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const readActions = (options: Parameters<typeof useSessionActions>[0] = {}) => {
    let actions: ReturnType<typeof useSessionActions> | null = null
    const Probe = () => {
        actions = useSessionActions(options)
        return null
    }
    act(() => root.render(createElement(Provider, {store}, createElement(Probe))))
    if (!actions) throw new Error("hook did not run")
    return actions as ReturnType<typeof useSessionActions>
}

const localIds = () => Object.keys(store.get(localSessionsAtom))

describe("removing a session this browser created", () => {
    it("forgets the local copy after a delete, and only that one", async () => {
        readActions().remove(TARGET)
        await act(async () => confirm.mock.calls[0][0].onOk())
        expect(localIds()).toEqual(["other"])
    })

    it("forgets the local copy after an archive", async () => {
        const {setArchived} = readActions()
        await act(() => setArchived(TARGET))
        expect(localIds()).toEqual(["other"])
    })

    it("forgets the local copy when leaving the removed chat fails", async () => {
        const onRemoved = vi.fn().mockRejectedValue(new Error("navigation failed"))
        const {setArchived} = readActions({onRemoved})
        await act(async () => {
            await expect(setArchived(TARGET)).rejects.toThrow("navigation failed")
        })
        expect(localIds()).toEqual(["other"])
    })

    it("keeps the local copy when the server refuses", async () => {
        remote.delete.mockResolvedValue(false)
        remote.archive.mockResolvedValue(false)
        const {remove, setArchived} = readActions()
        remove(TARGET)
        await act(async () => confirm.mock.calls[0][0].onOk())
        await act(() => setArchived(TARGET))
        expect(localIds()).toEqual(["deleted", "other"])
    })
})
