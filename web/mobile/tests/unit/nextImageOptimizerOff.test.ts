import {describe, expect, it} from "vitest"

import nextConfig from "../../next.config"

describe("next image optimizer", () => {
    it("is off, so the /m/_next/image route answers 404", () => {
        expect(nextConfig.images?.unoptimized).toBe(true)
    })
})
