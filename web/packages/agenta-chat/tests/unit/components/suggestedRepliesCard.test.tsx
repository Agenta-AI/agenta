import {act} from "react"

import {createRoot} from "react-dom/client"
import {describe, expect, it, vi} from "vitest"

import {SuggestedRepliesCard} from "../../../src/components/SuggestedRepliesCard"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

const mount = (onReply = vi.fn(), onDismiss = vi.fn()) => {
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
        root.render(
            <SuggestedRepliesCard
                replies={["Open the daily agent", "Stop here"]}
                onReply={onReply}
                onDismiss={onDismiss}
            />,
        ),
    )
    const buttons = [...host.querySelectorAll("button")]
    return {host, buttons, onReply, onDismiss, unmount: () => act(() => root.unmount())}
}

describe("SuggestedRepliesCard", () => {
    it("sends the tapped reply exactly as shown", () => {
        const {buttons, onReply, onDismiss, unmount} = mount()
        act(() => buttons.find((b) => b.textContent === "Stop here")?.click())
        expect(onReply).toHaveBeenCalledExactlyOnceWith("Stop here")
        expect(onDismiss).not.toHaveBeenCalled()
        unmount()
    })

    it("dismisses without sending", () => {
        const {buttons, onReply, onDismiss, unmount} = mount()
        act(() =>
            buttons
                .find((b) => b.getAttribute("aria-label") === "Dismiss suggested replies")
                ?.click(),
        )
        expect(onDismiss).toHaveBeenCalledOnce()
        expect(onReply).not.toHaveBeenCalled()
        unmount()
    })

    it("names the group and shows each reply plus dismiss", () => {
        const {host, buttons, unmount} = mount()
        expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(
            "Suggested replies",
        )
        expect(buttons).toHaveLength(3)
        unmount()
    })
})
