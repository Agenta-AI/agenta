import {existsSync, readFileSync} from "node:fs"
import {resolve} from "node:path"

import {describe, expect, it} from "vitest"

const MOBILE_ROOT = resolve(__dirname, "../..")
const PUBLIC_DIR = resolve(MOBILE_ROOT, "public")

interface ManifestIcon {
    src: string
    sizes: string
    type: string
    purpose?: string
}

interface WebManifest {
    id: string
    name: string
    short_name: string
    start_url: string
    scope: string
    display: string
    background_color: string
    theme_color: string
    icons: ManifestIcon[]
}

/** Reads width and height from a PNG IHDR chunk (bytes 16..24). */
function readPngDimensions(filePath: string): {width: number; height: number} {
    const buf = readFileSync(filePath)
    // 8-byte PNG signature
    expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
    }
}

describe("PWA assets and manifest", () => {
    it("ships a valid standalone manifest covering /m without a trailing-slash redirect", () => {
        const manifestPath = resolve(PUBLIC_DIR, "manifest.webmanifest")
        expect(existsSync(manifestPath)).toBe(true)

        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as WebManifest
        expect(manifest.id).toBe("/m")
        expect(manifest.name).toBe("Agenta")
        expect(manifest.short_name).toBe("Agenta")
        expect(manifest.start_url).toBe("/m")
        expect(manifest.scope).toBe("/")
        expect(manifest.display).toBe("standalone")
        expect(manifest.icons.length).toBeGreaterThanOrEqual(4)

        for (const icon of manifest.icons) {
            expect(icon.src.startsWith("/m/")).toBe(true)
            const relative = icon.src.slice("/m/".length)
            const fullPath = resolve(PUBLIC_DIR, relative)
            expect(existsSync(fullPath)).toBe(true)

            const [expectedW, expectedH] = icon.sizes.split("x").map(Number)
            expect(readPngDimensions(fullPath)).toEqual({width: expectedW, height: expectedH})
        }
    })

    it("ships a 180x180 PNG apple-touch-icon for iOS home screen installs", () => {
        const iconPath = resolve(PUBLIC_DIR, "assets/apple-touch-icon.png")
        expect(existsSync(iconPath)).toBe(true)
        expect(readPngDimensions(iconPath)).toEqual({width: 180, height: 180})
    })

    it("ships a minimal network-only service worker and offline fallback", () => {
        const swPath = resolve(PUBLIC_DIR, "sw.js")
        const offlinePath = resolve(PUBLIC_DIR, "offline.html")
        expect(existsSync(swPath)).toBe(true)
        expect(existsSync(offlinePath)).toBe(true)

        const sw = readFileSync(swPath, "utf8")
        const codeOnly = sw.replace(/\/\/.*$/gm, "")
        expect(codeOnly).toContain('request.mode !== "navigate"')
        expect(codeOnly).toContain('"/m/offline.html"')
        expect(codeOnly).toContain('url.pathname === "/m"')
        expect(codeOnly).toContain("/^\\/m\\/embed(\\/|$)/")
        expect(codeOnly).not.toContain("__env.js")
        expect(codeOnly).not.toContain("/api/")
    })
})
