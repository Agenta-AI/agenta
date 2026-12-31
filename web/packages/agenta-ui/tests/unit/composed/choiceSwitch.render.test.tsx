// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {ChoiceSwitch} from "../../../src/composed"

afterEach(cleanup)

const choices = [
    {value: "read", label: "Read"},
    {value: "write", label: "Write"},
]

const checked = () =>
    screen
        .getAllByRole("radio")
        .filter((radio) => radio.getAttribute("aria-checked") === "true")
        .map((radio) => radio.textContent)

it("with no value nothing is chosen, Tab reaches the first choice, and a pick is sent", () => {
    const onChange = vi.fn()
    render(<ChoiceSwitch value={null} choices={choices} onChange={onChange} ariaLabel="Access" />)
    expect(checked()).toEqual([])
    expect(screen.getAllByRole("radio").map((radio) => radio.tabIndex)).toEqual([0, -1])
    fireEvent.click(screen.getByRole("radio", {name: "Read"}))
    expect(onChange).toHaveBeenCalledExactlyOnceWith("read")
})

it("shows the choice once there is one", () => {
    const view = (value: string | null) => (
        <ChoiceSwitch value={value} choices={choices} onChange={vi.fn()} ariaLabel="Access" />
    )
    const {rerender} = render(view(null))
    rerender(view("write"))
    expect(checked()).toEqual(["Write"])
})
