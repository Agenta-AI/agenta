import {canonicalClientToolName} from "@agenta/shared/clientTools"
import type {ToolUIPart} from "ai"

import {toolOutputRecord} from "./changeCallState"
import {fileChanges} from "./fileChange"
import {partToolName} from "./parts"

/** The one muted figure at the right of a step: what it changed, what it found, or its time. */
export type StepFigure =
    | {kind: "lines"; added: number; removed: number}
    | {kind: "results"; count: number}
    | {kind: "time"; ms: number}

/** A call that lists or searches: only there is the length of the result what it found. */
const LISTS = /(^|_)(list|search|find|query|grep|glob)(_|$)/

/** A search says it in words, the list of sessions right above its items. With a cursor between
 * them, the count is one page only. */
const COUNTED = [/^Found (\d+) /, /^\[List of sessions\.[^\n]*\]\ncount: (\d+)\n<sessions>/]

/** How many things a list or a search returned; null when the result does not say. */
const resultCount = (part: ToolUIPart): number | null => {
    if (part.state !== "output-available") return null
    const name = canonicalClientToolName(partToolName(part)).replace(/([a-z])([A-Z])/g, "$1_$2")
    if (!LISTS.test(name.toLowerCase())) return null
    if (Array.isArray(part.output)) return part.output.length
    const record = toolOutputRecord(part.output)
    if (!record) {
        const text = typeof part.output === "string" ? part.output : ""
        const found = COUNTED.map((pattern) => pattern.exec(text)).find(Boolean)
        return found ? Number(found[1]) : null
    }
    // One page of a longer list is not the count.
    if (record.cursor || record.next) return null
    if (typeof record.count === "number") return record.count
    const lists = Object.values(record).filter((value): value is unknown[] => Array.isArray(value))
    if (Array.isArray(record.results)) return record.results.length
    return lists.length === 1 ? lists[0].length : null
}

/** `calls` are the calls one step shows; `ms` is the time they took together, when known. */
export const stepFigure = (
    calls: readonly ToolUIPart[],
    ms: number | undefined,
): StepFigure | null => {
    const changes = fileChanges(calls)
    const added = changes.reduce((sum, change) => sum + change.added, 0)
    const removed = changes.reduce((sum, change) => sum + change.removed, 0)
    if (added + removed) return {kind: "lines", added, removed}
    const count = calls.length === 1 ? resultCount(calls[0]) : null
    if (count !== null) return {kind: "results", count}
    return ms === undefined ? null : {kind: "time", ms}
}
