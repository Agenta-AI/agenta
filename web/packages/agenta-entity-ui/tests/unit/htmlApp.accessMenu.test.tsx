/**
 * The ⋯ "File access…" setting: it shows the stored level, offers the full choice (Edit only where
 * edits are allowed), and a save is stored, which is what reaches a running app.
 */

import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"

import {createGrantStore, type GrantStore} from "../../src/drive/htmlApp/htmlAppEnv"
import {useAppAccess, type AppAccessState} from "../../src/drive/htmlApp/useAppAccess"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

const render = (grants: GrantStore, {canEditMounts = true, needsWrite = false} = {}) => {
    const latest: {access?: AppAccessState} = {}
    const Harness = () => {
        const {dialog, ...access} = useAppAccess({
            mountId: "m1",
            dir: "apps/board",
            folder: "board",
            appName: "Board",
            grants,
            canEditMounts,
            needsWrite,
        })
        latest.access = access
        return <>{dialog}</>
    }
    act(() => root.render(<Harness />))
    return latest
}

const radios = () => [...document.querySelectorAll<HTMLElement>("[role=alertdialog] [role=radio]")]
const levels = () => radios().map((el) => el.textContent)
const chosen = () =>
    radios().find((el) => el.getAttribute("aria-checked") === "true")?.textContent ?? null

const pick = (label: string) => {
    const radio = radios().find((el) => el.textContent === label)
    expect(radio).toBeTruthy()
    act(() => radio?.click())
}

const button = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")].find(
        (b) => b.textContent === label,
    )
const press = (label: string) => {
    expect(button(label)).toBeTruthy()
    act(() => button(label)?.click())
}

describe("File access setting", () => {
    it("reads the stored level and follows changes", () => {
        const grants = createGrantStore()
        const latest = render(grants)
        expect(latest.access?.level).toBeNull()
        act(() => grants.set("m1", "apps/board", {level: "read-write", writeRefused: false}))
        expect(latest.access?.level).toBe("read-write")
    })

    it("downgrades to read and remembers it as a refused write", () => {
        const grants = createGrantStore()
        grants.set("m1", "apps/board", {level: "read-write", writeRefused: false})
        const latest = render(grants)
        act(() => latest.access?.openSetting())
        expect(levels()).toEqual(["No access", "Read", "Edit"])
        expect(chosen()).toBe("Edit")
        pick("Read")
        press("Save")
        expect(grants.get("m1", "apps/board")).toEqual({level: "read", writeRefused: true})
        expect(latest.access?.level).toBe("read")
    })

    it("revokes to no access, which the header then says", () => {
        const grants = createGrantStore()
        grants.set("m1", "apps/board", {level: "read", writeRefused: false})
        const latest = render(grants)
        expect(latest.access?.hint).toBeNull()
        act(() => latest.access?.openSetting())
        pick("No access")
        press("Save")
        expect(grants.get("m1", "apps/board")?.level).toBe("none")
        expect(latest.access?.hint).toBe("no-access")
    })

    it("Cancel stores nothing, and the setting opens again at the stored level", () => {
        const grants = createGrantStore()
        grants.set("m1", "apps/board", {level: "read", writeRefused: false})
        const latest = render(grants)
        act(() => latest.access?.openSetting())
        pick("Edit")
        press("Cancel")
        expect(grants.get("m1", "apps/board")).toEqual({level: "read", writeRefused: false})
        act(() => latest.access?.openSetting())
        expect(chosen()).toBe("Read")
    })

    it("chooses nothing for an app that never asked, so Save waits for a choice", () => {
        const grants = createGrantStore()
        const latest = render(grants)
        act(() => latest.access?.openSetting())
        expect(chosen()).toBeNull()
        expect(button("Save")?.disabled).toBe(true)
        pick("Read")
        expect(button("Save")?.disabled).toBe(false)
    })

    it("offers only No access and Read where edits are off", () => {
        const latest = render(createGrantStore(), {canEditMounts: false})
        act(() => latest.access?.openSetting())
        expect(levels()).toEqual(["No access", "Read"])
    })

    it("hints at read only just for an app that needs to write and could be allowed to", () => {
        const grants = createGrantStore()
        grants.set("m1", "apps/board", {level: "read", writeRefused: true})
        expect(render(grants, {needsWrite: true}).access?.hint).toBe("read-only")
        expect(render(grants, {needsWrite: false}).access?.hint).toBeNull()
        expect(render(grants, {needsWrite: true, canEditMounts: false}).access?.hint).toBeNull()
    })
})
