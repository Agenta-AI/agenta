// @vitest-environment jsdom
//
// The shared hover fill drops its box when no row is left (a search that matches nothing): parked on
// a filtered-out row, it kept the list scrollable past its rows and hid the empty line.
import {act} from "react"

import {cleanup, createEvent, fireEvent, render, screen} from "@testing-library/react"
import {createRoot} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {ListGroup, ListRow} from "../../src/composed"
import ModelPickerList from "../../src/patterns/select-llm-provider/ModelPickerList"
import {GlideList, MenuGlide} from "../../src/primitives/menu-glide"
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
    cleanup()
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
        expect(glide.style.transform).toBe("translate(0px, 150px)")

        await act(async () => root.render(<List rows={0} />))
        expect(glide.dataset.shown).toBe("false")
        expect(glide.style.height).toBe("0px")
        expect(glide.style.transform).toBe("none")
        await act(async () => root.unmount())
        host.remove()
    })
})

const glides = () => [...document.querySelectorAll<HTMLElement>(".ag-menu-glide")]
const filled = () => document.querySelector("[data-glide-active]")?.textContent
/** jsdom drops the `pointerType` of an event's init. */
const over = (name: string, pointerType = "mouse") => {
    const event = createEvent.pointerOver(screen.getByText(name))
    Object.defineProperty(event, "pointerType", {value: pointerType})
    fireEvent(screen.getByText(name), event)
}
/** The top of the fill, from a stub that gives each row its number times 40. */
const stubTops = () =>
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
        this: HTMLElement,
    ) {
        return Number(/Row (\d)/.exec(this.textContent ?? "")?.[1] ?? 0) * 40
    })

describe("GlideList", () => {
    const Plain = () => (
        <GlideList data-testid="list">
            <button className="ag-menu-row">Row 1</button>
            <i>gap</i>
            <button className="ag-menu-row" data-selected-row>
                Row 2
            </button>
            <button className="ag-menu-row" aria-disabled>
                Row 3
            </button>
            <a href="#more">link</a>
        </GlideList>
    )

    it("follows the pointer over a gap, and leaves a disabled row or another control alone", () => {
        render(<Plain />)
        over("Row 1")
        expect(filled()).toBe("Row 1")
        over("gap")
        expect(filled()).toBe("Row 1")
        over("Row 3")
        expect(filled()).toBeUndefined()
        over("Row 1")
        over("link")
        expect(filled()).toBeUndefined()
    })

    it("a touch gives no fill", () => {
        render(<Plain />)
        over("Row 1", "touch")
        expect(filled()).toBeUndefined()
    })

    it("fills the whole chosen row, and goes back to it", async () => {
        stubTops()
        render(<Plain />)
        const [glide] = glides()
        expect(glide?.style.transform).toBe("translate(0px, 80px)")
        expect(glide?.style.height).toBe("36px")
        await act(async () => void over("Row 1"))
        expect(glide?.style.transform).toBe("translate(0px, 40px)")
        await act(async () => void fireEvent.pointerLeave(screen.getByTestId("list")))
        expect(glide?.style.transform).toBe("translate(0px, 80px)")
    })

    it("a list in a list has its own fill", () => {
        render(
            <GlideList data-testid="outer">
                <GlideList>
                    <button className="ag-menu-row" data-selected-row>
                        Row 1
                    </button>
                </GlideList>
            </GlideList>,
        )
        expect(glides().map((each) => each.dataset.shown)).toEqual(["false", "true"])
    })

    it("rows that are on or off are not one chosen row", () => {
        render(
            <GlideList aria-multiselectable role="listbox">
                <div role="option" aria-selected className="ag-menu-row">
                    Row 1
                </div>
            </GlideList>,
        )
        expect(glides()[0]?.dataset.shown).toBe("false")
    })
})

describe("a menu with a highlight of its own", () => {
    it("goes back to the chosen row when the pointer leaves", async () => {
        stubTops()
        const Menu = ({highlighted}: {highlighted: boolean}) => (
            <div data-testid="menu">
                <MenuGlide />
                <div className="ag-menu-row" data-highlighted={highlighted ? "" : undefined}>
                    Row 1
                </div>
                <div className="ag-menu-row" aria-checked role="menuitemradio">
                    Row 2
                </div>
            </div>
        )
        const {rerender} = render(<Menu highlighted={false} />)
        const [glide] = glides()
        await act(async () => void fireEvent.pointerEnter(screen.getByTestId("menu")))
        await act(async () => rerender(<Menu highlighted />))
        // Between two rows nothing is highlighted: it waits.
        await act(async () => rerender(<Menu highlighted={false} />))
        expect(glide?.style.transform).toBe("translate(0px, 40px)")
        await act(async () => void fireEvent.pointerLeave(screen.getByTestId("menu")))
        expect(glide?.style.transform).toBe("translate(0px, 80px)")
    })
})

const pick = () => undefined
const model = (value: string) => ({value, key: value, label: value})
it("a chosen row of a ListGroup has its own fill, and the hover fill only follows the pointer", () => {
    render(
        <ListGroup aria-label="Rows">
            <ListRow title="Row 1" onPick={pick} />
            <ListRow title="Row 2" selected onPick={pick} />
        </ListGroup>,
    )
    const fills = [...document.querySelectorAll(".ag-menu-row")].map((row) =>
        row.classList.contains("bg-selected"),
    )
    expect(fills).toEqual([false, true])
    expect(glides().map((each) => each.dataset.shown)).toEqual(["false"])
})

it("ModelPickerList has one fill, on its chosen row, and its rows draw none", () => {
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
        this: HTMLElement,
    ) {
        if (!this.classList.contains("ag-menu-row")) return 0
        return this.textContent?.includes("Row 2") ? 80 : 40
    })
    render(
        <ModelPickerList
            state={{
                kind: "ready",
                groups: [{key: "g", label: "G", options: [model("Row 1"), model("Row 2")]}],
            }}
            selectedKey="Row 2"
            onChange={pick}
        />,
    )
    const all = glides()
    expect(all).toHaveLength(1)
    expect(all[0]?.style.transform).toContain("80px)")
    const rows = [...document.querySelectorAll(".ag-glide-list .ag-menu-row")]
    expect(rows).toHaveLength(2)
    for (const row of rows)
        expect(row.className).not.toMatch(/(^|\s)(hover:|aria-pressed:)?bg-(accent|selected)/)
})
