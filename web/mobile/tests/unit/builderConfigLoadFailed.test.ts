/**
 * The builder's Configuration tab shows its load error only while no revision is loaded. A failed
 * background refetch must not unmount the editor and the edits open in it.
 */
import {describe, expect, it} from "vitest"

import {builderConfigLoadFailed} from "@/features/builder-page/BuilderConfigurationTabContent"

describe("builderConfigLoadFailed", () => {
    it("keeps the loaded revision on screen when a refetch fails", () => {
        expect(builderConfigLoadFailed({data: "rev-1", isError: true, isPending: false})).toBe(
            false,
        )
    })

    it("fails when nothing loaded: an error, or a builder with no revision", () => {
        expect(builderConfigLoadFailed({data: undefined, isError: true, isPending: false})).toBe(
            true,
        )
        expect(builderConfigLoadFailed({data: null, isError: false, isPending: false})).toBe(true)
    })

    it("waits while the first load is in flight", () => {
        expect(builderConfigLoadFailed({data: undefined, isError: false, isPending: true})).toBe(
            false,
        )
    })
})
