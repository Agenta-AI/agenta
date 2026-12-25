/** @vitest-environment jsdom */
// The traces Columns panel keeps the old column tree's actions: expand, collapse, show all,
// hide all, and reset layout.
import {act, useState} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const {TracesColumnsPanel} = await import("../../src/table/TracesColumnsPanel")
const {DEFAULT_TRACES_VIEW, setTracesColumnsHidden, tracesHiddenKeys, tracesWithResetLayout} =
    await import("../../src/table/tracesView")

const SLUGS = ["tone", "brevity"]
let view = DEFAULT_TRACES_VIEW
let closed = 0

const Harness = () => {
    const [current, setCurrent] = useState(DEFAULT_TRACES_VIEW)
    view = current
    return (
        <TracesColumnsPanel
            evaluatorSlugs={SLUGS}
            hidden={tracesHiddenKeys(current, SLUGS)}
            onHide={(keys, hide) =>
                setCurrent((value) => setTracesColumnsHidden(value, SLUGS, keys, hide))
            }
            onResetLayout={() => setCurrent(tracesWithResetLayout)}
            onClose={() => (closed += 1)}
        />
    )
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
    view = DEFAULT_TRACES_VIEW
    closed = 0
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root.render(<Harness />))
})
afterEach(() => {
    act(() => root.unmount())
    host.remove()
})

const button = (name: string) => {
    const found = [...host.querySelectorAll("button")].find(
        (node) => node.textContent?.trim() === name,
    )
    if (!found) throw new Error(`no button ${name}`)
    return found
}
const click = (node: HTMLElement) => act(() => node.click())
const rowLabels = () =>
    [...host.querySelectorAll("label span[title]")].map((node) => node.getAttribute("title"))

describe("TracesColumnsPanel", () => {
    it("collapses and expands every section", () => {
        expect(rowLabels()).toContain("Inputs")
        expect(rowLabels()).toContain("tone")
        click(button("Collapse all"))
        expect(rowLabels()).toEqual([])
        click(button("Expand all"))
        expect(rowLabels()).toContain("Inputs")
        expect(rowLabels()).toContain("tone")
    })

    it("collapses one section from its head", () => {
        click(button("TraceName is always shown"))
        expect(rowLabels()).not.toContain("Inputs")
        expect(rowLabels()).toContain("tone")
    })

    it("hides and shows every column, own evaluator columns included", () => {
        click(button("Hide all"))
        const all = tracesHiddenKeys(view, SLUGS)
        expect(all.has("inputs")).toBe(true)
        expect(all.has("evaluators")).toBe(true)
        expect(all.has("evaluator:tone")).toBe(true)
        click(button("Show all"))
        expect(tracesHiddenKeys(view, SLUGS).size).toBe(0)
    })

    it("resets the layout to the default columns and widths, and keeps the density", () => {
        click(button("Show all"))
        click(button("Reset layout"))
        expect(view.hide).toEqual([])
        expect(view.show).toEqual([])
        expect(view.widths).toEqual({})
        expect(view.density).toBe(DEFAULT_TRACES_VIEW.density)
        expect([...tracesHiddenKeys(view, SLUGS)]).toEqual([
            "key",
            "span_type",
            "usage",
            "evaluator:tone",
            "evaluator:brevity",
        ])
    })

    it("closes the gear popover", () => {
        click(button("Close"))
        expect(closed).toBe(1)
    })
})
