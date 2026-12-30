import {describe, expect, it} from "vitest"

import {
    contrastPairs,
    contrastRatio,
    resolveColor,
    statusTints,
    tint,
} from "../../src/foundation/design/contrast"

describe("design theme contrast", () => {
    it("computes known WCAG ratios", () => {
        expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1)
        expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2)
    })

    for (const mode of ["light", "dark"] as const) {
        it.each(contrastPairs)(`${mode}: %s on %s is at least %d:1`, (fg, bg, min) => {
            expect(
                contrastRatio(resolveColor(fg, mode), resolveColor(bg, mode)),
            ).toBeGreaterThanOrEqual(min)
        })
    }

    for (const mode of ["light", "dark"] as const) {
        it.each(statusTints)(
            `${mode}: $status text on its 10% tint over $ground is at least 4.5:1`,
            ({status, ground}) => {
                expect(
                    contrastRatio(resolveColor(status, mode), tint(status, ground, mode)),
                ).toBeGreaterThanOrEqual(4.5)
            },
        )
    }
})
