import {expect, it, vi} from "vitest"

import {openToolAuthPopup} from "../../src/gatewayTool/utils/openToolAuthPopup"

it("warns that the sign-in goes on in this tab when the browser blocks its window", () => {
    vi.spyOn(window, "open").mockReturnValue(null)
    const toast = {show: vi.fn(), dismiss: vi.fn(), isShown: vi.fn()}
    // A hash keeps jsdom on the page.
    expect(openToolAuthPopup("#sign-in", vi.fn(), toast)).toBeNull()
    expect(toast.show).toHaveBeenCalledWith({
        kind: "warning",
        text: "Popup blocked. Opening sign-in in this tab.",
    })
    expect(window.location.hash).toBe("#sign-in")
})
