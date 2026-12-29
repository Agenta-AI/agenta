// @vitest-environment jsdom
//
// The shared hover fill drops its box when no row is left (a search that matches nothing): parked on
// a filtered-out row, it kept the list scrollable past its rows and hid the empty line.
import {act} from "react"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {MenuGlide} from "../../src/primitives/menu-glide"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(150)
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(36)
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
})

const List = ({rows}: {rows: number}) => (
    <div role="listbox">
        <MenuGlide />
        {Array.from({length: rows}, (_, i) => (
            <div
                key={i}
                className="ag-menu-row"
                data-glide-active={i === rows - 1 ? "" : undefined}
            >
                Row {i}
            </div>
        ))}
    </div>
)

describe("the menu hover fill", () => {
    it("rests on the active row, then drops its box when every row is gone", async () => {
        const host = document.createElement("div")
        document.body.appendChild(host)
        const root = createRoot(host)
        await act(async () => root.render(<List rows={5} />))
        const glide = host.querySelector<HTMLElement>(".ag-menu-glide")
        if (!glide) throw new Error("no fill")
        expect(glide.dataset.shown).toBe("true")
        expect(glide.style.height).toBe("36px")
        expect(glide.style.transform).toBe("translateY(150px)")

        await act(async () => root.render(<List rows={0} />))
        expect(glide.dataset.shown).toBe("false")
        expect(glide.style.height).toBe("0px")
        expect(glide.style.transform).toBe("translateY(0px)")
    })
})
