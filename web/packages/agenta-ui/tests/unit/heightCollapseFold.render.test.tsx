// @vitest-environment jsdom
/** The transcript's folds: a close starts on the click, with no wait for a fade first. */
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

import {HeightCollapse} from "../../src/primitives/height-collapse"

describe("HeightCollapse fold", () => {
    let root: Root
    let host: HTMLDivElement
    beforeEach(() => {
        host = document.createElement("div")
        document.body.append(host)
        root = createRoot(host)
    })
    afterEach(() => {
        act(() => root.unmount())
        host.remove()
    })

    const box = (open: boolean, motion: {fold?: boolean; dock?: boolean}) => {
        act(() =>
            root.render(
                <HeightCollapse open={open} {...motion}>
                    <p>steps</p>
                </HeightCollapse>,
            ),
        )
        return (host.firstElementChild as HTMLElement).style
    }

    it("closes the height and the fade together, on ease-in-out", () => {
        box(true, {fold: true})
        const closing = box(false, {fold: true})
        expect(closing.transitionDelay).toBe("")
        expect(closing.transitionProperty).toBe("height, opacity")
        expect(closing.transitionTimingFunction).toContain("--ease-in-out")
    })

    it("opens on ease-out, like the dock", () => {
        box(false, {fold: true})
        expect(box(true, {fold: true}).transitionTimingFunction).toContain("--ease-out")
    })

    it("leaves the dock's motion as it is: the content fades out before the height goes", () => {
        box(true, {dock: true})
        expect(box(false, {dock: true}).transitionDelay).toContain("--duration-fast")
    })
})
