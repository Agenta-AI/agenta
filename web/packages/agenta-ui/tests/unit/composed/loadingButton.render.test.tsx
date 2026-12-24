// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {LoadingButton} from "../../../src/composed"

afterEach(cleanup)

it("a busy button keeps its name and its label's room, and takes no second click", () => {
    const onClick = vi.fn()
    const {rerender} = render(<LoadingButton onClick={onClick}>Connect</LoadingButton>)
    fireEvent.click(screen.getByRole("button", {name: "Connect"}))
    rerender(
        <LoadingButton loading onClick={onClick}>
            Connect
        </LoadingButton>,
    )
    const button = screen.getByRole("button", {name: "Connect"})
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
    expect(button.getAttribute("aria-busy")).toBe("true")
    expect(button.textContent).toBe("Connect")
})
