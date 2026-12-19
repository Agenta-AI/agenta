import {afterEach, describe, expect, it, vi} from "vitest"

import {getServerSideProps} from "@/pages/embed/[embedId]"

const run = async (allowedOrigins: string[]) => {
    vi.stubEnv("AGENTA_API_URL", "https://api.example.test")
    vi.stubEnv("AGENTA_WEB_URL", "https://cloud.example.test")
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({allowed_origins: allowedOrigins}))),
    )
    const headers: Record<string, string> = {}
    const res = {setHeader: (name: string, value: string) => (headers[name] = value)}
    await getServerSideProps({params: {embedId: "pub-1"}, res} as never)
    return headers
}

describe("the embed page response", () => {
    afterEach(() => {
        vi.unstubAllEnvs()
        vi.unstubAllGlobals()
    })

    it("sends the frame-ancestors header for the listed sites", async () => {
        const headers = await run(["https://tool.example.com"])
        expect(headers["Content-Security-Policy"]).toBe(
            "frame-ancestors https://tool.example.com https://cloud.example.test",
        )
    })

    it("lets only the Agenta preview frame an embed with no listed site", async () => {
        for (const origins of [[], ["*"]]) {
            const headers = await run(origins)
            expect(headers["Content-Security-Policy"]).toBe(
                "frame-ancestors https://cloud.example.test",
            )
        }
    })
})
