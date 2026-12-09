// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from "@testing-library/react"
import {afterEach, describe, expect, it, vi} from "vitest"

import {ComposerError} from "../../../../src/components/composer/ComposerError"

afterEach(cleanup)

describe("the composer's error banner", () => {
    it("announces the message and retries the send", () => {
        const onRetry = vi.fn()
        const onDismiss = vi.fn()
        render(<ComposerError message="Message wasn't sent" onRetry={onRetry} onDismiss={onDismiss} />)
        expect(screen.getByRole("alert").textContent).toContain("Message wasn't sent")
        fireEvent.click(screen.getByRole("button", {name: "Try again"}))
        expect(onRetry).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByRole("button", {name: "Dismiss"}))
        expect(onDismiss).toHaveBeenCalledTimes(1)
    })

    it("offers no retry where there is nothing to send again", () => {
        render(<ComposerError message="Microphone blocked" onDismiss={vi.fn()} />)
        expect(screen.queryByRole("button", {name: "Try again"})).toBeNull()
    })
})
