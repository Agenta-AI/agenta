// @vitest-environment jsdom
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {PWA_SW_SCOPE, PWA_SW_URL, PwaRegistrar} from "@/features/app/PwaRegistrar"

let container: HTMLDivElement
let root: Root
let originalServiceWorker: ServiceWorkerContainer | undefined

beforeEach(() => {
    ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    originalServiceWorker = navigator.serviceWorker
})

afterEach(() => {
    act(() => {
        root.unmount()
    })
    container.remove()
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((el) => el.remove())
    document.documentElement.classList.remove("dark")
    document.documentElement.style.removeProperty("--muted")
    Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: originalServiceWorker,
    })
})

describe("PwaRegistrar", () => {
    it("registers the /m service worker without caching update checks", () => {
        const register = vi.fn().mockResolvedValue(undefined)
        Object.defineProperty(navigator, "serviceWorker", {
            configurable: true,
            value: {register},
        })

        act(() => {
            root.render(<PwaRegistrar />)
        })

        expect(register).toHaveBeenCalledTimes(1)
        expect(register).toHaveBeenCalledWith(PWA_SW_URL, {
            scope: PWA_SW_SCOPE,
            updateViaCache: "none",
        })
    })

    it("syncs meta[name=theme-color] when the html dark class toggles", async () => {
        const meta = document.createElement("meta")
        meta.name = "theme-color"
        meta.content = "#f8f6f4"
        document.head.appendChild(meta)
        document.documentElement.style.setProperty("--muted", "#f8f6f4")

        act(() => {
            root.render(<PwaRegistrar />)
        })

        expect(meta.getAttribute("content")).toBe("#f8f6f4")

        document.documentElement.style.setProperty("--muted", "#151412")
        await act(async () => {
            document.documentElement.classList.add("dark")
            await Promise.resolve()
        })

        expect(meta.getAttribute("content")).toBe("#151412")
    })
})
