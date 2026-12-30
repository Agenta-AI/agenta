// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {DockMoreMenu} from "../../src/patterns/dock"

afterEach(cleanup)

describe("DockMoreMenu as a phone sheet", () => {
    it("turns a toggle row on with one tap and closes", () => {
        const onSelect = vi.fn()
        const onOpenChange = vi.fn()
        render(
            <DockMoreMenu
                open
                onOpenChange={onOpenChange}
                sheet
                title="Slack"
                name="Slack"
                items={[
                    {
                        label: "Always allow",
                        description: "Asks before each use.",
                        toggle: true,
                        checked: false,
                        onSelect,
                    },
                ]}
                trigger={<button type="button">More</button>}
            />,
        )
        fireEvent.click(screen.getByRole("switch", {name: /Always allow/}))
        expect(onSelect).toHaveBeenCalledTimes(1)
        expect(onOpenChange).toHaveBeenCalledWith(false)
    })
})
