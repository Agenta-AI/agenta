// @vitest-environment jsdom
// The transcript window beside the real auto-scroll hook, on a scroller with faked geometry.
import {act, useMemo} from "react"

import {createRoot, type Root} from "react-dom/client"
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"

import {useTranscriptAutoScroll} from "../../../src/transcript/scroll/useTranscriptAutoScroll"
import {useTranscriptWindow} from "../../../src/transcript/scroll/useTranscriptWindow"

const ROW_PX = 100
/** What a card the reader opened adds. */
let extra = 0
/** Runs the auto-scroll's own observer, the last one made. */
let resize = () => {}
const VIEWPORT_PX = 700

// A new session per test: the window is kept per session id.
let sessionId = ""

const Transcript = ({count, live = false}: {count: number; live?: boolean}) => {
    const turns = useMemo(() => Array.from({length: count}, (_, i) => i), [count])
    const autoScroll = useTranscriptAutoScroll({content: turns, live})
    const start = useTranscriptWindow(turns.length, autoScroll.ref, sessionId)
    return (
        <div ref={autoScroll.ref} onScroll={autoScroll.onScroll} data-testid="scroller">
            <div>
                {turns.slice(start).map((turn) => (
                    <div key={turn} data-row={turn} />
                ))}
            </div>
        </div>
    )
}

describe("transcript window with auto-scroll", () => {
    let host: HTMLDivElement
    let root: Root

    const scroller = () => host.querySelector<HTMLDivElement>("[data-testid=scroller]")!
    const rows = () =>
        Array.from(host.querySelectorAll("[data-row]"), (row) => row.getAttribute("data-row"))
    const render = (count: number, live?: boolean) =>
        act(() => root.render(<Transcript count={count} live={live} />))
    const scrollTo = (top: number) =>
        act(() => {
            scroller().dispatchEvent(new Event("wheel"))
            scroller().scrollTop = top
            scroller().dispatchEvent(new Event("scroll"))
        })

    beforeEach(() => {
        sessionId = crypto.randomUUID()
        extra = 0
        ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
        vi.stubGlobal(
            "ResizeObserver",
            class {
                constructor(onResize: () => void) {
                    resize = onResize
                }
                observe = vi.fn()
                disconnect = vi.fn()
            },
        )
        vi.stubGlobal("matchMedia", () => ({
            matches: false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        }))
        vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
            this: HTMLElement,
        ) {
            return this.querySelectorAll("[data-row]").length * ROW_PX + extra
        })
        vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(VIEWPORT_PX)
        HTMLElement.prototype.scrollTo = function (this: HTMLElement, options) {
            this.scrollTop = (options as ScrollToOptions).top ?? 0
        } as typeof HTMLElement.prototype.scrollTo
        host = document.createElement("div")
        document.body.append(host)
        root = createRoot(host)
    })

    afterEach(() => {
        act(() => root.unmount())
        host.remove()
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it("opens on the last 12 turns, pinned to the latest", () => {
        render(40)
        expect(rows()).toHaveLength(12)
        expect(rows()[0]).toBe("28")
        expect(scroller().scrollTop).toBe(500)
    })

    it("renders a short session whole", () => {
        render(12)
        expect(rows()).toHaveLength(12)
        expect(rows()[0]).toBe("0")
    })

    it("lets go of the end on a slow drag up that starts inside the end's own band", () => {
        render(5, true)
        extra = 1000
        act(() => resize())
        const end = scroller().scrollTop
        for (const up of [3, 6, 9]) scrollTo(end - up)
        extra += 40
        act(() => resize())
        expect(scroller().scrollTop).toBe(end - 9)
    })

    /** A toggle in the transcript, pressed. */
    const press = (expanded: boolean) => {
        const toggle = document.createElement("button")
        toggle.setAttribute("aria-expanded", String(expanded))
        scroller().append(toggle)
        act(() => toggle.click())
        toggle.remove()
    }

    it("stays put while something opens, and follows again once it is closed", () => {
        vi.useFakeTimers()
        render(5, true)
        extra = 1000
        act(() => resize())
        const end = scroller().scrollTop
        press(false)
        // New words land before the opening has grown.
        extra += 10
        render(5, true)
        extra += 300
        act(() => resize())
        act(() => vi.advanceTimersByTime(1000))
        expect(scroller().scrollTop).toBe(end)

        press(true)
        extra -= 310
        act(() => resize())
        act(() => vi.advanceTimersByTime(1000))
        extra += 80
        act(() => resize())
        expect(scroller().scrollTop).toBe(end + 80)
        vi.useRealTimers()
    })

    it("does not scroll while something closes near the end, so the page does not bounce", () => {
        vi.useFakeTimers()
        render(5, true)
        extra = 1000
        act(() => resize())
        // The reader is a little above the end; the closing fold brings the end down to them.
        scrollTo(scroller().scrollTop - 100)
        press(true)
        const tops: number[] = []
        for (const step of [40, 40, 40, 40]) {
            extra -= step
            // The browser keeps the position inside the content.
            const end = scroller().scrollHeight - VIEWPORT_PX
            scroller().scrollTop = Math.min(scroller().scrollTop, end)
            act(() => resize())
            tops.push(scroller().scrollTop)
        }
        // The position only ever goes down with the end, never up to it and back.
        expect(tops).toEqual([...tops].sort((a, b) => b - a))
        act(() => vi.advanceTimersByTime(1000))
        expect(scroller().scrollTop).toBe(scroller().scrollHeight - VIEWPORT_PX)
        vi.useRealTimers()
    })

    it("gives a reader stuck at the very top the older turns", () => {
        render(40)
        scrollTo(0)
        const before = rows().length
        scroller().scrollTop = 0
        act(() => scroller().dispatchEvent(new WheelEvent("wheel", {deltaY: -10})) as never)
        expect(rows().length).toBeGreaterThan(before)
    })

    it("does not add turns inside the follow band", () => {
        render(40)
        scrollTo(480)
        expect(rows()).toHaveLength(12)
    })

    it("adds 12 older turns on scroll-up and keeps the distance from the bottom", () => {
        render(40)
        scrollTo(300)
        expect(rows()).toHaveLength(24)
        expect(rows()[0]).toBe("16")
        // 24 rows are 2400px; 200px from the bottom before, 200px after.
        expect(scroller().scrollTop).toBe(1500)
    })

    it("holds the first turn and the parked reader while new turns arrive", () => {
        render(40)
        scrollTo(300)
        render(41)
        render(42)
        expect(rows()[0]).toBe("16")
        expect(rows().at(-1)).toBe("41")
        expect(scroller().scrollTop).toBe(1500)
    })

    it("still follows the bottom after growth once the reader jumps back", () => {
        render(40)
        scrollTo(300)
        scrollTo(1700)
        render(41)
        expect(scroller().scrollTop).toBe(1800)
    })

    it.each([
        ["history that loads late lands at once", false, 0],
        ["a live run glides", true, 1],
    ])("%s", (_, live, glides) => {
        const smooth = vi.spyOn(HTMLElement.prototype, "scrollTo")
        render(12, live)
        render(13, live)
        expect(smooth).toHaveBeenCalledTimes(glides)
        expect(scroller().scrollTop).toBe(600)
    })

    it("finishes a glide that a layout cut short", () => {
        render(12, true)
        HTMLElement.prototype.scrollTo = () => undefined
        render(13, true)
        expect(scroller().scrollTop).toBe(500)
        act(() => void scroller().dispatchEvent(new Event("scrollend")))
        expect(scroller().scrollTop).toBe(600)
    })

    it("leaves the reader who moved up a little where they are", () => {
        render(10)
        scrollTo(230)
        render(11)
        expect(scroller().scrollTop).toBe(230)
    })

    it("does not read a layout that grows as the reader leaving", () => {
        render(10)
        extra = 120
        act(() => void scroller().dispatchEvent(new Event("scroll")))
        act(() => resize())
        expect(scroller().scrollTop).toBe(420)
    })

    it("keeps a row in place when a press opens it, and follows again with new words", () => {
        vi.useFakeTimers()
        render(10)
        press(false)
        extra = 20
        act(() => resize())
        expect(scroller().scrollTop).toBe(300)
        act(() => vi.advanceTimersByTime(1000))
        render(11)
        expect(scroller().scrollTop).toBe(420)
        vi.useRealTimers()
    })
})
