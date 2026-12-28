import {describe, expect, it} from "vitest"

import {quoteCsvCell} from "../../src/utils/csv"

describe("quoteCsvCell", () => {
    it.each(["=", "+", "-", "@", "\t", "\r", "  =", "\n+", " -", "\u00a0@", " \t", " \r"])(
        "quotes text starting with %j once",
        (prefix) => {
            const text = prefix + "1"
            expect(quoteCsvCell(text)).toBe("'" + text)
            expect(quoteCsvCell("'" + text)).toBe("'" + text)
        },
    )

    it.each(["", "a=b", "plain", "  plain"])("preserves %j", (text) => {
        expect(quoteCsvCell(text)).toBe(text)
    })
})
