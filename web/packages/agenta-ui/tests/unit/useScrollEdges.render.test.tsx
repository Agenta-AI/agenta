// @vitest-environment jsdom
import {useRef} from "react"

import {act, cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {useScrollEdges} from "../../src/foundation/hooks/useScrollEdges"

afterEach(cleanup)

function List() {
    const ref = useRef<HTMLDivElement>(null)
    const edges = useScrollEdges(ref)
    const fade =
        edges.top && edges.bottom ? "both" : edges.top ? "top" : edges.bottom ? "bottom" : ""
    return <div ref={ref} data-testid="list" data-fade={fade} />
}

const sized = (el: HTMLElement, box: {scrollHeight: number; clientHeight: number}) => {
    Object.defineProperty(el, "scrollHeight", {configurable: true, value: box.scrollHeight})
    Object.defineProperty(el, "clientHeight", {configurable: true, value: box.clientHeight})
    Object.defineProperty(el, "offsetWidth", {configurable: true, value: 400})
    Object.defineProperty(el, "clientWidth", {configurable: true, value: 392})
}

const scrollTo = async (el: HTMLElement, top: number) => {
    await act(async () => {
        el.scrollTop = top
        fireEvent.scroll(el)
    })
}

describe("useScrollEdges", () => {
    it("sizes each fade by what it hides, so a list moved a few pixels keeps its first row", async () => {
        render(<List />)
        const list = screen.getByTestId("list")
        sized(list, {scrollHeight: 400, clientHeight: 300})

        await scrollTo(list, 8)
        expect(list.dataset.fade).toBe("both")
        expect(list.style.getPropertyValue("--ag-fade-top")).toBe("8px")
        expect(list.style.getPropertyValue("--ag-fade-bottom")).toBe("24px")

        await scrollTo(list, 90)
        expect(list.style.getPropertyValue("--ag-fade-top")).toBe("20px")
        expect(list.style.getPropertyValue("--ag-fade-bottom")).toBe("10px")
    })

    it("reports the scrollbar width, so the mask leaves the scrollbar whole", async () => {
        render(<List />)
        const list = screen.getByTestId("list")
        sized(list, {scrollHeight: 400, clientHeight: 300})
        await scrollTo(list, 0)
        expect(list.style.getPropertyValue("--ag-scrollbar")).toBe("8px")
    })
})
