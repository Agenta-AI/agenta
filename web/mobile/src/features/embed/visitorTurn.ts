import type {TurnViewModel} from "@agenta/chat/model"

import {REPLY_FAILED_TEXT} from "./embedConversationModel"

// The same turn gives the same visitor's turn, so a new token draws no finished one again.
const shown = new WeakMap<TurnViewModel, TurnViewModel>()

/** The turn as a visitor may see it: the run's own error and its servers' names are internal. */
export const visitorTurn = (turn: TurnViewModel): TurnViewModel => {
    const internal = turn.status.showError || turn.items.some((item) => item.kind === "mcpNotice")
    if (!internal) return turn
    const known = shown.get(turn)
    if (known) return known
    const visible: TurnViewModel = {
        ...turn,
        items: turn.items.filter((item) => item.kind !== "mcpNotice"),
        status: {
            ...turn.status,
            errorText: turn.status.showError ? REPLY_FAILED_TEXT : turn.status.errorText,
            errorCode: null,
        },
    }
    shown.set(turn, visible)
    return visible
}
