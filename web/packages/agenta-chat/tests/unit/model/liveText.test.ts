import {describe, expect, it} from "vitest"

import type {RenderItem} from "../../../src/model"
import {isLiveTextItem} from "../../../src/model/liveText"

const text = (index: number, value = "hi"): RenderItem => ({
    kind: "part",
    index,
    part: {type: "text", text: value},
})

// The tool group's `parts` are only read by the tool renderer, never by the text scan.
const tools = (index: number): RenderItem =>
    ({kind: "tools", index, parts: []}) as unknown as RenderItem

describe("isLiveTextItem", () => {
    it("is false for every item of a settled turn", () => {
        const turn = {isStreamingTurn: false, items: [text(0), tools(1), text(2)]}
        expect(isLiveTextItem(turn, 0)).toBe(false)
        expect(isLiveTextItem(turn, 2)).toBe(false)
    })

    it("is true only for the trailing text item of a streaming turn", () => {
        const turn = {isStreamingTurn: true, items: [text(0), tools(1), text(2)]}
        expect(isLiveTextItem(turn, 0)).toBe(false)
        expect(isLiveTextItem(turn, 1)).toBe(false)
        expect(isLiveTextItem(turn, 2)).toBe(true)
    })

    it("is false when a streaming turn has no text yet", () => {
        const turn = {isStreamingTurn: true, items: [tools(0)]}
        expect(isLiveTextItem(turn, 0)).toBe(false)
        expect(isLiveTextItem(turn, -1)).toBe(false)
    })
})
