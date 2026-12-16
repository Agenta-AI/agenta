import {runKey} from "../state/expandState"

interface RunTurn {
    isUser: boolean
    message: {id: string; metadata?: unknown}
}

/** The user message that opened the run of the turn at `index` (one past the end: the next run). */
const openingUserTurn = (turns: readonly RunTurn[], index: number): RunTurn | undefined => {
    for (let i = Math.min(index, turns.length) - 1; i >= 0; i--)
        if (turns[i].isUser) return turns[i]
    return undefined
}

/** The run key for the turn at `index`: the user message that started it. */
export const runIdFor = (turns: readonly RunTurn[], index: number): string | undefined => {
    const opener = openingUserTurn(turns, index)
    return opener ? runKey(opener.message.id) : undefined
}

/** When the server saved the user message that started the turn at `index`, if it is saved. */
export const runStartedAtFor = (turns: readonly RunTurn[], index: number): number | undefined => {
    const metadata = openingUserTurn(turns, index)?.message.metadata
    if (typeof metadata !== "object" || metadata === null || !("createdAt" in metadata))
        return undefined
    return typeof metadata.createdAt === "number" ? metadata.createdAt : undefined
}
