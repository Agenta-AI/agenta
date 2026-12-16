import type {TurnViewModel} from "@agenta/chat/model"

import {REPLY_FAILED_TEXT} from "./embedConversationModel"

/** The turn as a visitor may see it: the run's own error and its servers' names are internal. */
export const visitorTurn = (turn: TurnViewModel): TurnViewModel => {
    const internal = turn.status.showError || turn.items.some((item) => item.kind === "mcpNotice")
    if (!internal) return turn
    return {
        ...turn,
        items: turn.items.filter((item) => item.kind !== "mcpNotice"),
        status: {
            ...turn.status,
            errorText: turn.status.showError ? REPLY_FAILED_TEXT : turn.status.errorText,
            errorCode: null,
        },
    }
}
