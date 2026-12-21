// @vitest-environment jsdom
//
// The composer's top row and field ease to each new height: AutoHeight mirrors the content's
// measured height onto its clip box, eases to 0 when emptied, and holds while its pane is hidden.
import {act} from "react"

import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {AutoHeight} from "../../src/layout/AutoHeight"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

let notify: () => void = () => {}
let measured = 0
let hidden = false

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            constructor(cb: () => void) {
                notify = cb
            }
            observe() {}
            disconnect() {}
        },
    )
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => measured)
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
        () => (hidden ? [] : [{}]) as unknown as DOMRectList,
    )
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    hidden = false
})

const mount = (anchor?: "top" | "bottom") => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    act(() => createRoot(host).render(<AutoHeight anchor={anchor}>content</AutoHeight>))
    const clip = host.firstElementChild as HTMLElement
    const resize = (height: number) => {
        measured = height
        act(() => notify())
    }
    return {clip, resize}
}

describe("AutoHeight", () => {
    it("mounts at its natural height, then follows the content with a height transition", () => {
        const {clip, resize} = mount()
        expect(clip.style.height).toBe("")
        expect(clip.className).toContain("transition-[height]")
        resize(48)
        expect(clip.style.height).toBe("48px")
        resize(104)
        expect(clip.style.height).toBe("104px")
    })

    it("measures a box that holds its children's margins", () => {
        const {clip} = mount()
        expect((clip.firstElementChild as HTMLElement).className).toContain("flow-root")
    })

    it("eases to 0 when the content empties", () => {
        const {clip, resize} = mount()
        resize(48)
        resize(0)
        expect(clip.style.height).toBe("0px")
    })

    it("keeps its height while its pane is hidden", () => {
        const {clip, resize} = mount()
        resize(48)
        hidden = true
        resize(0)
        expect(clip.style.height).toBe("48px")
    })

    it("follows an inner animation frame by frame instead of trailing it with its own transition", () => {
        let now = 1000
        vi.spyOn(performance, "now").mockImplementation(() => now)
        const {clip, resize} = mount()
        resize(300)
        expect(clip.style.transition).toBe("")
        now += 16
        resize(280)
        expect(clip.style.transition).toBe("none")
        expect(clip.style.height).toBe("280px")
        now += 500
        resize(120)
        expect(clip.style.transition).toBe("")
    })

    it("pins its content to the bottom when anchored there, so it grows at its top edge", () => {
        expect(mount("bottom").clip.className).toContain("justify-end")
        expect(mount().clip.className).not.toContain("justify-end")
    })
})
