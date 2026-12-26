// @vitest-environment jsdom
import {afterEach, describe, expect, it, vi} from "vitest"

import {stringStorage} from "../../src/state/stringStorage"

afterEach(() => vi.restoreAllMocks())

describe("stringStorage", () => {
    it("falls back to the initial value and ignores writes when the browser blocks storage", () => {
        vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
            throw new DOMException("blocked", "SecurityError")
        })
        expect(stringStorage.getItem("agenta:x", "start")).toBe("start")
        expect(() => stringStorage.setItem("agenta:x", "v")).not.toThrow()
        expect(() => stringStorage.removeItem("agenta:x")).not.toThrow()
    })

    it("reads back what it wrote, and null removes it", () => {
        stringStorage.setItem("agenta:y", "v")
        expect(stringStorage.getItem("agenta:y", null)).toBe("v")
        stringStorage.setItem("agenta:y", null)
        expect(stringStorage.getItem("agenta:y", "gone")).toBe("gone")
    })
})
