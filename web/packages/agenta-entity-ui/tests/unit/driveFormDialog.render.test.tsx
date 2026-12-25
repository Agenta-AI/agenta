// @vitest-environment jsdom
/**
 * Create drive: the slug follows the name and the create sends it; a taken slug opens the slug
 * field. Edit drive: the slug shows but does not change, and the save sends name and description.
 */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

const writes = vi.hoisted(() => ({createMount: vi.fn(), editMount: vi.fn()}))

vi.mock("@agenta/entities/drive", () => writes)

vi.mock("jotai", async (importOriginal) => ({
    ...(await importOriginal<typeof import("jotai")>()),
    useAtomValue: () => "p1",
}))

import {DriveFormDialog, type DriveFormDialogProps} from "../../src/drive/DriveFormDialog"

import {byText, change, click} from "./domHelpers"

class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
}
globalThis.ResizeObserver ??= StubResizeObserver as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

const show = async (props: Partial<DriveFormDialogProps> = {}) => {
    await act(async () => {
        root.render(createElement(DriveFormDialog, {onClosed: () => undefined, ...props}))
    })
}

const nameInput = () => document.querySelector("input") as HTMLInputElement
const heading = () => document.querySelector("h2")?.textContent

beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    writes.createMount.mockReset()
    writes.editMount.mockReset()
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
})

afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

describe("DriveFormDialog", () => {
    it("creates a drive with the slug derived from the name", async () => {
        writes.createMount.mockResolvedValue({id: "m1", slug: "price-lists"})
        await show()
        expect(heading()).toBe("Create volume")
        await change(nameInput(), "Price lists")
        expect(byText("price-lists")).toBeTruthy()
        await click(byText("Create volume", "button"))
        expect(writes.createMount).toHaveBeenCalledWith({
            projectId: "p1",
            slug: "price-lists",
            name: "Price lists",
            description: null,
        })
    })

    it("opens the slug field with an error when the slug is taken", async () => {
        writes.createMount.mockRejectedValue(Object.assign(new Error("taken"), {statusCode: 409}))
        await show()
        await change(nameInput(), "Price lists")
        await click(byText("Create volume", "button"))
        expect(document.body.textContent).toContain("Another volume uses this slug.")
        const inputs = [...document.querySelectorAll("input")].map((input) => input.value)
        expect(inputs).toContain("price-lists")
    })

    it("keeps what was typed when the save fails, and Retry sends it again", async () => {
        writes.createMount.mockRejectedValueOnce(new Error("offline"))
        writes.createMount.mockResolvedValue({id: "m1", slug: "price-lists"})
        const onSaved = vi.fn()
        await show({onSaved})
        await change(nameInput(), "Price lists")
        await click(byText("Create volume", "button"))
        expect(nameInput().value).toBe("Price lists")
        // In the dialog: a toast is behind the modal layer, where a press closes the dialog.
        const banner = document.querySelector('[role="dialog"] [role="alert"]')
        expect(banner?.textContent).toContain("Could not save your changes.")
        await click(banner?.querySelector("button"))
        expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
        expect(writes.createMount).toHaveBeenCalledTimes(2)
        expect(onSaved).toHaveBeenCalledTimes(1)
    })

    it("opens the slug field when the name gives no slug", async () => {
        await show()
        await change(nameInput(), "研究資料")
        expect(document.querySelectorAll("input")).toHaveLength(2)
        expect(byText("Create volume", "button")?.hasAttribute("disabled")).toBe(true)
        const slugInput = document.querySelectorAll("input")[1] as HTMLInputElement
        await change(slugInput, "r")
        await change(slugInput, "research")
        expect(document.querySelectorAll("input")).toHaveLength(2)
        expect(slugInput.value).toBe("research")
        expect(byText("Create volume", "button")?.hasAttribute("disabled")).toBe(false)
    })

    it("keeps a space typed in the slug as a hyphen", async () => {
        await show()
        await change(nameInput(), "Price lists")
        await click(byText("Edit", "button"))
        const slugInput = document.querySelectorAll("input")[1] as HTMLInputElement
        await change(slugInput, "price ")
        expect(slugInput.value).toBe("price-")
        await change(slugInput, "price-archive")
        expect(slugInput.value).toBe("price-archive")
    })

    it("edits the name and the description and keeps the slug", async () => {
        writes.editMount.mockResolvedValue({id: "m1", slug: "price-lists", name: "Prices"})
        await show({
            mount: {id: "m1", slug: "price-lists", name: "Price lists", description: "2026"},
        })
        expect(heading()).toBe("Edit volume")
        // The slug is locked: it shows, with no Edit link next to it.
        expect(byText("price-lists")).toBeTruthy()
        expect(byText("Edit", "button")).toBeUndefined()
        // Save is off until a change, and off again when the change is undone.
        const saveOff = () => byText("Save", "button")?.hasAttribute("disabled")
        expect(saveOff()).toBe(true)
        await change(nameInput(), "Prices")
        expect(saveOff()).toBe(false)
        await change(nameInput(), "Price lists")
        expect(saveOff()).toBe(true)
        await change(nameInput(), "Prices")
        expect(byText("price-lists")).toBeTruthy()
        await click(byText("Save", "button"))
        expect(writes.editMount).toHaveBeenCalledWith({
            projectId: "p1",
            mountId: "m1",
            name: "Prices",
            description: "2026",
        })
    })
})
