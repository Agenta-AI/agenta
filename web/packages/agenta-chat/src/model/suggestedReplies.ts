import type {ToolUIPart} from "ai"

import {toolOutputRecord} from "./changeCallState"
import type {RenderItem} from "./renderModel"
import {isHousekeeping, isSuggestReplies} from "./timelineRules"

/** The replies one `suggest_replies` call offers, bound to that call. */
export interface SuggestedRepliesOffer {
    readonly toolCallId: string
    readonly replies: readonly string[]
}

// A rename after the call is not new work, so it does not make the offer stale.
const lastToolPart = (items: readonly RenderItem[]): ToolUIPart | null => {
    for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i]
        if (item.kind === "clientTool") return item.part
        if (item.kind !== "tools") continue
        for (let n = item.parts.length - 1; n >= 0; n--) {
            const part = item.parts[n]
            if (isSuggestReplies(part) || !isHousekeeping(part)) return part
        }
    }
    return null
}

const isReplyList = (value: unknown): value is string[] =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((reply) => typeof reply === "string" && reply.trim().length > 0)

/** The offer when the turn's last real tool call is a successful `suggest_replies` (its output). */
export const findSuggestedReplies = (
    items: readonly RenderItem[],
): SuggestedRepliesOffer | null => {
    const part = lastToolPart(items)
    if (!part?.toolCallId || (part.state as string) !== "output-available") return null
    if (!isSuggestReplies(part)) return null
    const replies = toolOutputRecord((part as {output?: unknown}).output)?.replies
    return isReplyList(replies) ? {toolCallId: part.toolCallId, replies} : null
}

/** The words without the marks at the end. A loop: `/[.!]+$/` is slow on many marks in a row. */
const plainWords = (text: string): string => {
    const words = text.trim()
    let end = words.length
    while (end > 0 && (words[end - 1] === "." || words[end - 1] === "!")) end--
    return words.slice(0, end).toLowerCase()
}

/** The replies that do not repeat a title already on screen. */
export const repliesNotShown = (replies: readonly string[], shown: readonly string[]): string[] => {
    const titles = new Set(shown.map(plainWords))
    return replies.filter((reply) => !titles.has(plainWords(reply)))
}
