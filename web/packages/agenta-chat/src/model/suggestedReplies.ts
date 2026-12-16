import type {ToolUIPart} from "ai"

import {isHousekeeping, isSuggestReplies} from "./activitySteps"
import {toolOutputRecord} from "./changeCallState"
import type {RenderItem} from "./renderModel"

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
