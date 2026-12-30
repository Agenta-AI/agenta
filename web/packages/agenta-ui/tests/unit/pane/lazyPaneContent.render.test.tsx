// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, expect, it, vi} from "vitest"

import {lazyPaneContent} from "../../../src/shell/pane"

afterEach(cleanup)

it("a chunk that fails ends in the error, and Try again loads the chunk again", async () => {
    const load = vi
        .fn<() => Promise<() => string>>()
        .mockRejectedValueOnce(new Error("ChunkLoadError"))
        .mockResolvedValueOnce(() => "content")
    const Content = lazyPaneContent({
        load,
        Loading: () => <p>loading</p>,
        useFailedTitle: () => "Could not load Configuration",
    })
    const {container} = render(<Content />)
    expect(container.textContent).toBe("loading")
    expect(await screen.findByText("Could not load Configuration")).toBeTruthy()
    expect(container.textContent).not.toContain("ChunkLoadError")
    fireEvent.click(screen.getByRole("button", {name: "Retry"}))
    expect(await screen.findByText("content")).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(2)
})
