// @vitest-environment jsdom
import {act, renderHook} from "@testing-library/react"
import {describe, expect, it, vi} from "vitest"

import {
    nextDockFoot,
    useDockFoot,
    type DockFootEvent,
    type DockFootPlace,
} from "../../../src/dock/foot"

describe("nextDockFoot", () => {
    it.each<[DockFootPlace, DockFootEvent, DockFootPlace]>([
        ["both", {type: "waits", typing: false}, "dock"],
        ["both", {type: "waits", typing: true}, "reply"],
        ["reply", {type: "waits", typing: true}, "reply"],
        // The composer is hidden: what it holds does not bring it back.
        ["dock", {type: "waits", typing: true}, "dock"],
        ["dock", {type: "reply"}, "reply"],
        ["reply", {type: "show"}, "dock"],
        ["both", {type: "show"}, "both"],
        ["both", {type: "reply"}, "both"],
        ["dock", {type: "none"}, "both"],
        ["reply", {type: "none"}, "both"],
    ])("%s, %o: %s", (place, event, next) => {
        expect(nextDockFoot(place, event)).toBe(next)
    })
})

describe("useDockFoot", () => {
    const setup = (first: {enabled: boolean; typing: boolean}) => {
        const focusComposer = vi.fn()
        const view = renderHook(
            ({enabled, typing}) => useDockFoot({enabled, isTyping: () => typing, focusComposer}),
            {initialProps: first},
        )
        return {...view, focusComposer}
    }
    const slack = {key: "slack", raised: false}

    it("leaves a wide window alone", () => {
        const {result} = setup({enabled: false, typing: false})
        act(() => result.current.onWaiting(slack))
        expect(result.current.place).toBe("both")
    })

    it("always gives the composer back when nothing waits", () => {
        const {result} = setup({enabled: true, typing: false})
        act(() => result.current.onWaiting(slack))
        expect(result.current.place).toBe("dock")
        act(() => result.current.onWaiting(null))
        expect(result.current.place).toBe("both")
    })

    it("does not take the composer from a person who types, unless they raised the request", () => {
        const {result} = setup({enabled: true, typing: true})
        act(() => result.current.onWaiting(slack))
        expect(result.current.place).toBe("reply")
        act(() => result.current.onWaiting({key: "slack", raised: true}))
        expect(result.current.place).toBe("dock")
    })

    it("focuses the composer on Reply, and shows both after the window gets wide", () => {
        const {result, rerender, focusComposer} = setup({enabled: true, typing: false})
        act(() => result.current.onWaiting(slack))
        act(() => result.current.reply())
        expect(result.current.place).toBe("reply")
        expect(focusComposer).toHaveBeenCalled()
        rerender({enabled: false, typing: false})
        expect(result.current.place).toBe("both")
    })
})
