// @vitest-environment jsdom
// The composer's one chip, in its states: fixed, with a list, removable (tile or trailing × on touch).
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ComposerChip} from "../../../../src/components/composer/ComposerChip"

afterEach(cleanup)

const mark = <span data-testid="mark" />

describe("the composer chip", () => {
    it("is fixed with no menu: the name is text, not a button", () => {
        render(<ComposerChip mark={mark} name="HN Morning Briefer" />)
        expect(screen.getByText("HN Morning Briefer").closest("button")).toBeNull()
        expect(screen.queryAllByRole("button")).toHaveLength(0)
        expect(screen.getByTestId("mark")).toBeTruthy()
    })

    it("opens its list from the name, with a caret, when it has a menu", () => {
        const onClick = vi.fn()
        render(
            <ComposerChip
                mark={mark}
                name="Design Audit Greeter"
                menu={{
                    label: "Agent: Design Audit Greeter. Change the agent",
                    expanded: false,
                    onClick,
                }}
            />,
        )
        const trigger = screen.getByRole("button", {
            name: "Agent: Design Audit Greeter. Change the agent",
        })
        expect(trigger.getAttribute("aria-expanded")).toBe("false")
        expect(trigger.querySelector(".ag-caret")).not.toBeNull()
        fireEvent.click(trigger)
        expect(onClick).toHaveBeenCalled()
    })

    it("removes from the tile on desktop and from a trailing × on touch", () => {
        const onRemove = vi.fn()
        const {rerender} = render(
            <ComposerChip
                mark={mark}
                name="Skills"
                remove={{label: "Remove from context", onRemove}}
            />,
        )
        const tile = screen.getByRole("button", {name: "Remove from context"})
        expect(tile.contains(screen.getByTestId("mark"))).toBe(true)
        fireEvent.click(tile)
        rerender(
            <ComposerChip
                mark={mark}
                name="Skills"
                touch
                remove={{label: "Remove from context", onRemove}}
            />,
        )
        const x = screen.getByRole("button", {name: "Remove from context"})
        expect(x.contains(screen.getByTestId("mark"))).toBe(false)
        fireEvent.click(x)
        expect(onRemove).toHaveBeenCalledTimes(2)
    })
})
