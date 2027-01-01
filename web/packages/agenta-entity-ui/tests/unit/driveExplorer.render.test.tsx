/**
 * @vitest-environment jsdom
 *
 * The Files explorer over a volume in memory: what a read-only person can do, what shows while the
 * whole count is slow, and writes that must not lose a file or a person's text.
 */
import {act, type ComponentType, createElement, lazy, Suspense} from "react"

import {useMountDrive} from "@agenta/entities/drive"
import {projectIdAtom} from "@agenta/shared/state"
import {type PaneLayout, PaneLayoutProvider} from "@agenta/ui/pane"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {createVolume, MOUNT} from "./driveVolume"

const toast = vi.hoisted(() => ({show: vi.fn()}))
const disk = createVolume()

vi.mock("../../../agenta-sdk/src/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../agenta-sdk/src/resources")>()),
    getMountsClient: () => disk.client,
    getLowPriorityMountsClient: () => disk.client,
}))
vi.mock("@agenta/shared/api", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/shared/api")>()),
    axios: {post: (...args: never[]) => disk.upload(...(args as never))},
}))
vi.mock("@agenta/ui/pane", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/ui/pane")>()),
    usePaneToast: () => ({show: toast.show, dismiss: () => undefined}),
}))
vi.mock("next/dynamic", () => ({
    default: (load: () => Promise<ComponentType>) => {
        const Loaded = lazy(async () => ({default: await load()}))
        return (props: object) => createElement(Suspense, null, createElement(Loaded, props))
    },
}))
// The code editor needs a layout; a text area writes the same draft.
vi.mock("../../src/drive/DriveCodeEditor", async () => {
    const {useDriveFileDraft} = await import("@agenta/entities/drive")
    return {
        DriveCodeEditor: ({file}: {file: {mount: never; path: string}}) => {
            const {value, onChange} = useDriveFileDraft(file.mount, file.path)
            return createElement("textarea", {
                "aria-label": "code",
                value: value ?? "",
                onChange: (event: {target: {value: string}}) => onChange(event.target.value),
            })
        },
    }
})

const {DriveExplorer} = await import("../../src/drive/DriveExplorer")
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const DOCKED: PaneLayout = {kind: "docked", size: "regular"}
const PHONE: PaneLayout = {kind: "phone"}

let host: HTMLDivElement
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
    // jsdom lays nothing out, and the virtual rows show only inside a sized viewport.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800)
    Element.prototype.scrollIntoView ??= () => undefined
    vi.stubGlobal("CSS", {escape: (text: string) => text.replace(/[^\w-]/g, "\\$&")})
    toast.show.mockReset()
    disk.reset({"notes.py": "a = 1", "reports/q1.md": "# Q1"})
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

const settle = (ms = 30) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)))

const Files = ({initialPath, readOnly}: {initialPath?: string; readOnly?: boolean}) => (
    <DriveExplorer
        drive={useMountDrive(MOUNT as never)}
        initialPath={initialPath}
        readOnly={readOnly}
    />
)

const open = async ({
    layout = DOCKED,
    ...props
}: {layout?: PaneLayout; initialPath?: string; readOnly?: boolean} = {}) => {
    const client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    const store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, "project-1")
    await act(async () =>
        root.render(
            <QueryClientProvider client={client}>
                <Provider store={store}>
                    <PaneLayoutProvider layout={layout}>
                        <Files {...props} />
                        <input aria-label="composer" />
                    </PaneLayoutProvider>
                </Provider>
            </QueryClientProvider>,
        ),
    )
    await settle()
}

const row = (path: string) => document.querySelector<HTMLElement>(`[data-drive-entry="${path}"]`)
const button = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("button")].find(
        (el) => el.getAttribute("aria-label") === name || el.textContent?.trim() === name,
    )
const field = (name: string) =>
    document.querySelector<HTMLInputElement>(`[aria-label="${name}"]:is(input, textarea)`)
const press = async (el: Element | null | undefined, key: string) => {
    if (!el) throw new Error(`nothing to press ${key} on`)
    await act(async () => el.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true})))
    await settle()
}
const click = async (el: HTMLElement | null | undefined) => {
    if (!el) throw new Error("nothing to click")
    await act(async () => el.click())
    await settle()
}
const type = async (el: HTMLInputElement | null, text: string) => {
    if (!el) throw new Error("no field to type in")
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto.prototype, "value")?.set?.call(el, text)
        el.dispatchEvent(new Event("input", {bubbles: true}))
    })
    await settle()
}
const menuRows = async (trigger: string) => {
    await press(button(trigger), "Enter")
    return [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent?.trim())
}
const pick = async (name: string) =>
    click(
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (el) => el.textContent?.trim() === name,
        ),
    )

describe("read only", () => {
    it("lists the files and offers no write to a folder", async () => {
        await open({readOnly: true})
        expect(row("notes.py")).toBeTruthy()
        expect(row("reports")).toBeTruthy()
        expect(button("New")).toBeUndefined()
    })

    it("leaves Rename and Delete out of an open file's menu, and keeps Download", async () => {
        await open({readOnly: true, initialPath: "notes.py"})
        const rows = await menuRows("More actions")
        expect(rows).toContain("Download")
        expect(rows).not.toContain("Rename")
        expect(rows).not.toContain("Delete")
    })

    it("is what a phone gets, also when the host allows edits", async () => {
        await open({layout: PHONE})
        expect(row("notes.py")).toBeTruthy()
        expect(button("New")).toBeUndefined()
    })
})

describe("editable", () => {
    it("offers New in a folder, and Rename and Delete for an open file", async () => {
        await open()
        expect(await menuRows("New")).toEqual(["New folder", "New file", "Upload files…"])
    })

    it("offers Rename and Delete for an open file", async () => {
        await open({initialPath: "notes.py"})
        const rows = await menuRows("More actions")
        expect(rows).toContain("Rename")
        expect(rows).toContain("Delete")
    })
})

describe("a slow or failed count of the whole volume", () => {
    it.each([
        ["pending", () => new Promise<never>(() => undefined)],
        ["failed", () => Promise.reject(new Error("timeout"))],
    ])("still shows the files when it is %s", async (_, answer) => {
        const list = disk.client.getMountFiles.getMockImplementation()!
        disk.client.getMountFiles.mockImplementation(async (request) =>
            request.depth === 1 || request.read !== undefined ? list(request) : answer(),
        )
        await open()
        disk.client.getMountFiles.mockImplementation(list)
        expect(row("notes.py")).toBeTruthy()
        expect(document.body.textContent).not.toContain("Could not load files.")
    })
})

describe("writes that must not lose a file", () => {
    it("refuses a new file with the name of a hidden one, and keeps the hidden one", async () => {
        disk.entries.set(".env", "SECRET=1")
        await open()
        expect(row(".env")).toBeNull()
        await menuRows("New")
        await pick("New file")
        await type(field("Name"), ".env")
        await press(field("Name"), "Enter")
        expect(disk.entries.get(".env")).toBe("SECRET=1")
        expect(toast.show).toHaveBeenCalledWith(
            expect.objectContaining({kind: "error", text: "This name is already used."}),
        )
    })

    it("refuses to rename a file to the name of a hidden one", async () => {
        disk.entries.set(".env", "SECRET=1")
        await open()
        await click(row("notes.py"))
        await press(row("notes.py"), "F2")
        await type(field("Name"), ".env")
        await press(field("Name"), "Enter")
        expect(disk.entries.get(".env")).toBe("SECRET=1")
        expect(disk.entries.get("notes.py")).toBe("a = 1")
    })

    it("renames a folder made here, and keeps one that got a hidden file since", async () => {
        await open()
        await menuRows("New")
        await pick("New folder")
        await type(field("Name"), "drafts")
        await press(field("Name"), "Enter")
        await press(row("drafts"), "F2")
        await type(field("Name"), "plans")
        await press(field("Name"), "Enter")
        expect([...disk.entries.keys()]).toContain("plans/")
        expect([...disk.entries.keys()]).not.toContain("drafts/")

        disk.entries.set("plans/.env", "SECRET=1")
        await press(row("plans"), "F2")
        await type(field("Name"), "old")
        await press(field("Name"), "Enter")
        expect(disk.entries.get("plans/.env")).toBe("SECRET=1")
        expect([...disk.entries.keys()]).not.toContain("old/")
    })

    it("keeps the text of an open file when its delete fails", async () => {
        await open({initialPath: "notes.py"})
        await type(field("code"), "a = 2")
        disk.fail.delete = true
        await menuRows("More actions")
        await pick("Delete")
        await click(button("Delete"))
        expect(field("code")?.value).toBe("a = 2")
        expect(disk.entries.get("notes.py")).toBe("a = 2")
    })

    it("does not write a deleted file again", async () => {
        await open({initialPath: "notes.py"})
        await type(field("code"), "a = 2")
        await menuRows("More actions")
        await pick("Delete")
        await click(button("Delete"))
        await settle(1600)
        expect(disk.entries.has("notes.py")).toBe(false)
        expect(row("reports")).toBeTruthy()
    })
})

describe("keys and focus", () => {
    it("leaves the focus where the person clicked when the name cannot be used", async () => {
        await open()
        await click(row("notes.py"))
        await press(row("notes.py"), "F2")
        await type(field("Name"), "reports")
        await act(async () => field("composer")?.focus())
        await settle()
        expect(document.activeElement).toBe(field("composer"))
        expect(document.body.textContent).toContain("This name is already used.")
        expect(disk.entries.has("notes.py")).toBe(true)
    })

    it("asks to delete only an entry that shows", async () => {
        await open()
        await click(row("notes.py"))
        await click(button("Search files"))
        await type(field("Search files"), "q1")
        expect(row("notes.py")).toBeNull()
        await press(button("New"), "Delete")
        expect(document.querySelector('[role="alertdialog"]')).toBeNull()

        await type(field("Search files"), "notes")
        await press(row("notes.py"), "Delete")
        expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("notes.py")
    })

    it("gives the focus to a file that is left after a delete", async () => {
        await open()
        await click(row("notes.py"))
        await press(row("notes.py"), "Delete")
        await click(
            [...document.querySelectorAll<HTMLElement>('[role="alertdialog"] button')].find(
                (el) => el.textContent?.trim() === "Delete",
            ),
        )
        await settle(400)
        expect(disk.entries.has("notes.py")).toBe(false)
        expect(document.activeElement).toBe(row("reports"))
    })

    it("gives the focus back to the file when its delete is cancelled", async () => {
        await open()
        await click(row("notes.py"))
        await act(async () => row("notes.py")?.focus())
        await press(row("notes.py"), "Delete")
        await press(document.activeElement, "Escape")
        await settle(300)
        expect(document.activeElement).toBe(row("notes.py"))
    })
})
