// @vitest-environment jsdom
import {act} from "react"

import {CaretRightIcon, IconContext} from "@phosphor-icons/react"
import {createRoot, type Root} from "react-dom/client"
import {afterEach, describe, expect, it} from "vitest"

import {ICON_DEFAULTS} from "@/features/app/iconDefaults"
;(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT =
    true

let root: Root | undefined

const renderSvg = (icon: React.ReactNode) => {
    const host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
        root?.render(<IconContext.Provider value={ICON_DEFAULTS}>{icon}</IconContext.Provider>)
    })
    const svg = host.querySelector("svg")
    if (!svg) throw new Error("no svg")
    return svg
}

afterEach(() => {
    act(() => root?.unmount())
    root = undefined
    document.body.innerHTML = ""
})

describe("app icon context", () => {
    it("an icon with no size prop draws at 1em", () => {
        const svg = renderSvg(<CaretRightIcon aria-hidden />)
        expect(svg.getAttribute("width")).toBe("1em")
        expect(svg.getAttribute("height")).toBe("1em")
        expect(svg.getAttribute("fill")).toBe("currentColor")
        expect(svg.hasAttribute("data-icon-stroke")).toBe(true)
    })

    it("an icon with a size prop keeps that size", () => {
        const svg = renderSvg(<CaretRightIcon size={12} aria-hidden />)
        expect(svg.getAttribute("width")).toBe("12")
        expect(svg.getAttribute("height")).toBe("12")
    })
})
