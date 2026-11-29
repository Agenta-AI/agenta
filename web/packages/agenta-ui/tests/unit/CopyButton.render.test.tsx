// @vitest-environment jsdom
import {cleanup, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it} from "vitest"

import {CopyButton} from "../../src/components/presentational/CopyButton"

afterEach(cleanup)

describe("CopyButton label", () => {
    it("shows the default Copy text when buttonText is left out", () => {
        render(<CopyButton text="abc" icon />)
        const button = screen.getByRole("button")
        expect(button.textContent).toBe("Copy")
        expect(button.getAttribute("aria-label")).toBeNull()
    })

    it("shows no text but keeps an accessible name when buttonText is null", () => {
        render(<CopyButton text="abc" icon buttonText={null} />)
        const button = screen.getByRole("button")
        expect(button.textContent).toBe("")
        expect(button.querySelector("svg")).not.toBeNull()
        expect(button.getAttribute("aria-label")).toBe("Copy")
    })

    it("lets the caller name an icon-only button", () => {
        render(<CopyButton text="abc" icon buttonText={null} aria-label="Copy run id" />)
        expect(screen.getByRole("button", {name: "Copy run id"}).textContent).toBe("")
    })

    it("shows a custom string", () => {
        render(<CopyButton text="abc" buttonText="Copy code" />)
        expect(screen.getByRole("button").textContent).toBe("Copy code")
    })
})
