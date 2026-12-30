import {formatShortAge} from "@agenta/i18n"
import {describe, expect, it} from "vitest"

describe("the composer's states, as the design board draws them", () => {
    it("writes a Recent row's age with no 'ago'", () => {
        const now = Date.UTC(2026, 11, 10)
        expect(formatShortAge(now - 6 * 86_400_000, now)).toBe("6d")
        expect(formatShortAge(now - 15 * 3_600_000, now)).toBe("15h")
        expect(formatShortAge(now - 5 * 60_000, now)).toBe("5m")
        expect(formatShortAge(now, now)).toBe("1m")
    })
})
