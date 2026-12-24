// @vitest-environment jsdom
import {act} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it} from "vitest"
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

import {HeightCollapse} from "../../src/primitives/height-collapse"

describe("HeightCollapse lazy", () => {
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

    it("builds the body on the first open and keeps it after it closes", () => {
        let builds = 0
        const body = () => {
            builds += 1
            return <p>diff</p>
        }
        const draw = (open: boolean) =>
            act(() =>
                root.render(
                    <HeightCollapse open={open} lazy>
                        {body}
                    </HeightCollapse>,
                ),
            )
        draw(false)
        draw(false)
        expect(builds).toBe(0)
        expect(host.textContent).toBe("")
        draw(true)
        expect(host.textContent).toBe("diff")
        draw(false)
        expect(host.textContent).toBe("diff")
    })

    it("builds the body at once when it is not lazy", () => {
        act(() => root.render(<HeightCollapse open={false}>{() => <p>diff</p>}</HeightCollapse>))
        expect(host.textContent).toBe("diff")
    })
})
