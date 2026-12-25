/** The "+ Tool" panel closes when it goes off, and does not open by itself once it is on again. */
import {act, createElement} from "react"

import {createRoot} from "react-dom/client"
import {beforeAll, expect, it, vi} from "vitest"

import {ToolSelectorPopover} from "../../src/DrillInView/SchemaControls/ToolSelectorPopover"

beforeAll(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})

it("stays closed after it was off", () => {
    const host = document.body.appendChild(document.createElement("div"))
    const root = createRoot(host)
    const render = (disabled: boolean) =>
        act(() =>
            root.render(
                createElement(ToolSelectorPopover, {
                    onAddTool: () => undefined,
                    defaultOpen: true,
                    disabled,
                }),
            ),
        )
    const panel = () => document.querySelector("[data-slot=popover-content][data-state=open]")
    render(false)
    expect(panel()).toBeTruthy()
    render(true)
    render(false)
    expect(panel()).toBeNull()
    act(() => root.unmount())
})
