import type {TurnMessage} from "./activitySteps"
import type {RenderItem} from "./renderModel"

/** What a turn shows below its run line, in the order the agent made it. */
export type TurnBlock<Row> =
    | {kind: "message"; message: TurnMessage}
    /** The sessions the agent started between two messages, keyed by their first call. */
    | {kind: "rows"; key: string; rows: Row[]}

const callPositions = (items: readonly RenderItem[]): Map<string, number> => {
    const at = new Map<string, number>()
    items.forEach((item, position) => {
        const parts =
            item.kind === "tools" ? item.parts : item.kind === "clientTool" ? [item.part] : []
        for (const part of parts) if (part.toolCallId) at.set(part.toolCallId, position)
    })
    return at
}

/**
 * Puts each started session's row under the message the agent wrote before starting it. A row
 * with no message above it (the text before the call folded into the timeline when the run
 * ended) goes under the answer: a row under the run line would point at the timeline. A row
 * whose call is not in the turn goes at the end. Rows keep their call order.
 */
export const turnBlocks = <Row extends {key: string}>({
    items,
    messages,
    rows,
}: {
    items: readonly RenderItem[]
    messages: readonly TurnMessage[]
    /** Keyed by the call that started each one. */
    rows: readonly Row[]
}): TurnBlock<Row>[] => {
    const at = callPositions(items)
    const gaps = new Map<number, Row[]>()
    for (const row of rows) {
        const position = at.get(row.key) ?? Infinity
        const above = messages.filter((message) => message.index < position).length
        const gap = above || messages.length
        gaps.set(gap, [...(gaps.get(gap) ?? []), row])
    }
    const blocks: TurnBlock<Row>[] = []
    const addRows = (gap: number) => {
        const here = gaps.get(gap)
        if (here) blocks.push({kind: "rows", key: `rows-${here[0].key}`, rows: here})
    }
    messages.forEach((message, gap) => {
        addRows(gap)
        blocks.push({kind: "message", message})
    })
    addRows(messages.length)
    return blocks
}
