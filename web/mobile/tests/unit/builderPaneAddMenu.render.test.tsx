// @vitest-environment jsdom
/** The "+" menu of the Builder's pane: its keys, and the name of its agent list. */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("@/features/builder-page/useAgentSearch", () => ({
    useAgentSearch: () => ({
        title: "Which agent?",
        heading: "Which agent?",
        placeholder: "Search agents",
        list: {kind: "ready", groups: []},
    }),
}))

import {PaneAddMenu} from "@/features/builder-page/PaneAddMenu"

vi.stubGlobal(
    "ResizeObserver",
    class {
        observe() {}
        unobserve() {}
        disconnect() {}
    },
)
Element.prototype.scrollIntoView = () => undefined

afterEach(cleanup)

const noop = () => undefined

it("names its agent list Agents", () => {
    render(
        <Provider store={createStore()}>
            <PaneAddMenu
                close={noop}
                onOpenAgent={noop}
                onOpenFiles={noop}
                onOpenSettings={noop}
                onOpenConfiguration={noop}
            />
        </Provider>,
    )
    fireEvent.click(screen.getByRole("menuitem", {name: "Agents"}))
    expect(screen.getByText("Agents", {selector: "p"})).toBeTruthy()
    expect(screen.queryByText("Which agent?")).toBeNull()
})

it("moves with the arrow keys, Home and End", () => {
    render(
        <Provider store={createStore()}>
            <PaneAddMenu
                close={noop}
                onOpenAgent={noop}
                onOpenFiles={noop}
                onOpenSettings={noop}
                onOpenConfiguration={noop}
            />
        </Provider>,
    )
    const rows = screen.getAllByRole("menuitem")
    rows[0].focus()
    const press = (key: string) => {
        fireEvent.keyDown(document.activeElement!, {key})
        return rows.indexOf(document.activeElement as HTMLElement)
    }
    expect([press("ArrowDown"), press("End"), press("ArrowDown"), press("ArrowUp")]).toEqual([
        1, 3, 0, 3,
    ])
    expect(press("Home")).toBe(0)
})
