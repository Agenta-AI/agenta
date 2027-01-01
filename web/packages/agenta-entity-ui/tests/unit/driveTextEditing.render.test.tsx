/** Which body an open text or .html file gets, and that an edit not saved yet is not lost to the app. */
import {act, type ComponentType, createElement, lazy, type ReactNode, Suspense} from "react"

import {projectIdAtom} from "@agenta/shared/state"
import {QueryClient, QueryClientProvider} from "@tanstack/react-query"
import {createStore, Provider} from "jotai"
import {queryClientAtom} from "jotai-tanstack-query"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {change} from "./domHelpers"
import {UnderHeader} from "./driveBodyHeader"
import {createVolume, MOUNT} from "./driveVolume"

const disk = createVolume()
/** The upload of a save: it never ends, so the edit stays unsaved. */
const upload = vi.fn((..._args: unknown[]) => new Promise(() => undefined))

vi.mock("../../../agenta-sdk/src/resources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../agenta-sdk/src/resources")>()),
    getMountsClient: () => disk.client,
    getLowPriorityMountsClient: () => disk.client,
}))
vi.mock("@agenta/shared/api", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@agenta/shared/api")>()),
    axios: {post: (...args: unknown[]) => upload(...args)},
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
                value: value ?? "",
                onChange: (event: {target: {value: string}}) => onChange(event.target.value),
            })
        },
    }
})

const {DriveTextFile} = await import("../../src/drive/DriveTextFile")
const {DriveHtmlFile} = await import("../../src/drive/htmlApp/DriveHtmlFile")
const {createGrantStore, HtmlAppEnvContext} = await import("../../src/drive/htmlApp/htmlAppEnv")

const KB = 1024

let container: HTMLDivElement
let root: Root
let client: QueryClient
let store: ReturnType<typeof createStore>

beforeEach(() => {
    upload.mockClear()
    disk.reset({"run.py": "a = 1", "apps/board/index.html": "<p>saved text</p>"})
    client = new QueryClient({defaultOptions: {queries: {retry: false}}})
    store = createStore()
    store.set(queryClientAtom, client)
    store.set(projectIdAtom, "project-1")
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})
afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
})

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)))
const show = async (body: ReactNode) => {
    await act(async () =>
        root.render(
            <QueryClientProvider client={client}>
                <Provider store={store}>
                    <UnderHeader>{body}</UnderHeader>
                </Provider>
            </QueryClientProvider>,
        ),
    )
    await settle()
}

const file = (path: string, size?: number) => ({
    mount: MOUNT as never,
    path,
    displayPath: path,
    size,
})
const editor = () => container.querySelector("textarea")
const press = async (label: string) => {
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === label)
    if (!button) throw new Error(`no ${label}`)
    await act(async () => button.click())
    await settle()
}

describe("a code file and the edit limit", () => {
    const open = (size?: number) =>
        show(<DriveTextFile file={file("run.py", size)} access="edit" onNavigate={() => {}} />)

    it("keeps its editor, with the edit, when it grows past the limit while open", async () => {
        await open(95 * KB)
        await change(editor()!, "a = 2")
        await open(97 * KB)
        expect(editor()?.value).toBe("a = 2")
        expect(container.textContent).not.toContain("Too large to edit")
    })

    it("opened above the limit, shows the text to read and says why", async () => {
        await open(97 * KB)
        expect(editor()).toBeNull()
        expect(container.textContent).toContain("a = 1")
        expect(container.textContent).toContain("Too large to edit")
    })

    it("opens text that is not UTF-8 to read only, so a save cannot damage it", async () => {
        disk.reset({"run.py": "caf\uFFFD = 1"})
        await open()
        expect(editor()).toBeNull()
        expect(container.textContent).toContain("caf")
    })

    it("goes by the first size it learns, when the listing comes after the text", async () => {
        await open(undefined)
        await open(97 * KB)
        expect(editor()).toBeNull()
        expect(container.textContent).toContain("Too large to edit")
    })
})

describe("an .html file between its app and its code", () => {
    const path = "apps/board/index.html"
    const ENV = {
        io: {fetchText: () => Promise.resolve(null), fetchDataUri: () => Promise.resolve(null)},
        grants: createGrantStore(),
        kitCss: "",
        bridgeStub: "",
        resolveTokens: () => ({}),
    }
    const openApp = () =>
        show(
            <HtmlAppEnvContext.Provider value={ENV}>
                <DriveHtmlFile file={file(path)} access="edit" onNavigate={() => {}} />
            </HtmlAppEnvContext.Provider>,
        )
    const app = () => container.querySelector("iframe")?.getAttribute("srcdoc") ?? ""

    it("View app starts from the edited text while its save still runs", async () => {
        await openApp()
        expect(app()).toContain("saved text")

        await press("View code")
        await change(editor()!, "<p>edited text</p>")
        await press("View app")

        expect(upload).toHaveBeenCalledOnce()
        expect(app()).toContain("edited text")
        expect(app()).not.toContain("saved text")
    })
})
