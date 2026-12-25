// @vitest-environment jsdom
/** The "+" menu of the Builder's pane: the arrow keys move between its rows, and wrap. */
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {createStore, Provider} from "jotai"
import {afterEach, expect, it, vi} from "vitest"

vi.mock("@/features/builder-page/useAgentSearch", () => ({useAgentSearch: () => ({})}))

import {PaneAddMenu} from "@/features/builder-page/PaneAddMenu"

afterEach(cleanup)

it("moves with the arrow keys, Home and End", () => {
    const noop = () => undefined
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
