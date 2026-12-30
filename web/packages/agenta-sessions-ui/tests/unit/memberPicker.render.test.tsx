/** The keyboard path of the member picker: the first arrow, and where the focus goes after a pick. */
import {act, useState} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {MemberPicker, type SharingPerson} from "../../src/sharing"

const MEMBERS = [
    {user_id: "u1", email: "alex@example.com", name: "Alex Kim"},
    {user_id: "u2", email: "jo@example.com", name: "Jo Lee"},
]

const Transfer = ({disabled = false}: {disabled?: boolean}) => {
    const [picked, setPicked] = useState<SharingPerson[]>([])
    return (
        <MemberPicker
            mode="single"
            disabled={disabled}
            members={MEMBERS}
            search=""
            onSearch={() => undefined}
            selected={picked}
            onPick={(member) => setPicked([member])}
            onRemove={() => setPicked([])}
        />
    )
}

let root: Root
let host: HTMLDivElement
beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    Element.prototype.scrollIntoView = () => undefined
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(<Transfer />))
})
afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
})

const press = (key: string) =>
    act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles: true}))
    })
const highlighted = () => document.querySelector("[role=option][aria-selected=true]")?.textContent

describe("MemberPicker by keyboard", () => {
    it("a list that closed because the picker went off stays closed when it is on again", async () => {
        host.querySelector("input")?.focus()
        await press("ArrowDown")
        expect(highlighted()).toContain("Alex Kim")
        await act(async () => root.render(<Transfer disabled />))
        await act(async () => root.render(<Transfer />))
        expect(highlighted()).toBeUndefined()
    })

    it("opens on its first member, and keeps the focus through a pick and a removal", async () => {
        host.querySelector("input")?.focus()
        await press("ArrowDown")
        expect(highlighted()).toContain("Alex Kim")
        await press("ArrowDown")
        expect(highlighted()).toContain("Jo Lee")

        await press("Enter")
        expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove Jo Lee")

        await act(async () => (document.activeElement as HTMLElement).click())
        expect(document.activeElement).toBe(host.querySelector("input"))
    })
})
