import {createT} from "@agenta/i18n"
import chatMobileLiveCatalog from "@agenta/i18n/catalogs/chat.mobileLive"

const tNow = createT(chatMobileLiveCatalog)

export interface RewindPrompt {
    title: string
    body: string
}

/**
 * What Run again (on a reply) or Edit message asks before it removes anything; null when it loses
 * nothing. Run again on an older reply always asks, because the later messages go. Both say what
 * running again cannot undo: `tools` are the readable names of the actions that already ran.
 */
export const rewindPrompt = ({
    isUser,
    removed,
    tools,
}: {
    isUser: boolean
    removed: number
    tools: readonly string[]
}): RewindPrompt | null => {
    const notUndone = tools.length
        ? tNow("chat.mobileLive.notUndone", {tools: tools.join(", ")})
        : ""
    if (isUser) {
        if (!notUndone) return null
        return {
            title: tNow("chat.mobileLive.runAgainMessage"),
            body: `${tNow("chat.mobileLive.repliesRemoved")} ${notUndone}`,
        }
    }
    if (removed === 0 && !notUndone) return null
    const lost = removed > 0 ? tNow("chat.mobileLive.removedAfter", {count: removed}) : ""
    return {
        title: tNow("chat.mobileLive.runAgainReply"),
        body: [lost, notUndone].filter(Boolean).join(" "),
    }
}
