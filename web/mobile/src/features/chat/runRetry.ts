import type {TurnViewModel} from "@agenta/chat/model"

type RetryableTurn = Pick<TurnViewModel, "isLast" | "status">

/**
 * Whether this turn may replay its originating message: position only. WHICH failures deserve a
 * retry is the callout's (`RETRYABLE_CODES`), in one place for both apps; do not narrow it here.
 */
export const runRetryAction = (
    turn: RetryableTurn,
    retry?: () => void,
): (() => void) | undefined => (turn.isLast ? retry : undefined)
