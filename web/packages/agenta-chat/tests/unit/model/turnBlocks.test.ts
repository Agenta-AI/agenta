import type {ToolUIPart} from "ai"
import {describe, expect, it} from "vitest"

import type {TurnMessage} from "../../../src/model/activitySteps"
import type {RenderItem} from "../../../src/model/renderModel"
import {turnBlocks} from "../../../src/model/turnBlocks"

const text = (index: number): RenderItem => ({
    kind: "part",
    index,
    part: {type: "text", text: `text ${index}`} as never,
})
const call = (index: number, id: string): RenderItem => ({
    kind: "tools",
    index,
    parts: [{type: "tool-start_session", toolCallId: id, state: "output-available"} as ToolUIPart],
})
const message = (items: RenderItem[], at: number): TurnMessage => ({
    index: at,
    part: (items[at] as {part: TurnMessage["part"]}).part,
    role: "answer",
})
const row = (key: string) => ({key})
const shape = (blocks: ReturnType<typeof turnBlocks<{key: string}>>) =>
    blocks.map((block) =>
        block.kind === "message"
            ? `text ${block.message.index}`
            : `rows ${block.rows.map((r) => r.key).join("+")}`,
    )

describe("turnBlocks: the rows of started sessions sit where the agent started them", () => {
    it("puts rows with no text above them under the answer, not under the run line", () => {
        const items = [call(0, "a"), call(1, "b"), text(2), text(3)]
        const messages = [message(items, 2), message(items, 3)]
        const blocks = turnBlocks({items, messages, rows: [row("a"), row("b")]})
        expect(shape(blocks)).toEqual(["text 2", "text 3", "rows a+b"])
    })

    it("puts the rows after the text that started them", () => {
        const items = [text(0), call(1, "a")]
        const blocks = turnBlocks({items, messages: [message(items, 0)], rows: [row("a")]})
        expect(shape(blocks)).toEqual(["text 0", "rows a"])
    })

    it("splits the rows when the agent wrote between two starts", () => {
        const items = [text(0), call(1, "a"), text(2), call(3, "b"), text(4)]
        const messages = [message(items, 0), message(items, 2), message(items, 4)]
        const blocks = turnBlocks({items, messages, rows: [row("a"), row("b")]})
        expect(shape(blocks)).toEqual(["text 0", "rows a", "text 2", "rows b", "text 4"])
    })

    it("puts a row whose call it cannot find at the end", () => {
        const items = [text(0), call(1, "a"), text(2)]
        const blocks = turnBlocks({items, messages: [message(items, 2)], rows: [row("x")]})
        expect(shape(blocks)).toEqual(["text 2", "rows x"])
    })

    it("shows the rows alone when the turn wrote nothing", () => {
        const items = [call(0, "a")]
        expect(shape(turnBlocks({items, messages: [], rows: [row("a")]}))).toEqual(["rows a"])
    })

    it("has only the messages when no session started", () => {
        const items = [text(0)]
        expect(shape(turnBlocks({items, messages: [message(items, 0)], rows: []}))).toEqual([
            "text 0",
        ])
    })
})
